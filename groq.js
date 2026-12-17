require('dotenv').config();

// One place for calls to the language model. Groq first. If Groq fails (rate
// limit, outage, bad key) and a GEMINI_API_KEY is set, Gemini answers instead.
// Returns the reply message object.
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const COOLDOWN_MS = 2 * 60 * 1000; // after a Groq failure, go straight to Gemini for a while
let groqDownUntil = 0;
let lastProvider = null;

async function chatRequest(url, key, label, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  const failure = Array.isArray(data) ? data[0]?.error : data.error;
  if (failure) throw new Error(`${label} API error: ${failure.message || JSON.stringify(failure)}`);
  if (!response.ok) throw new Error(`${label} API error: HTTP ${response.status}`);
  if (!data.choices || !data.choices[0]) throw new Error(`${label} API returned no choices`);
  return data.choices[0].message;
}

// Gemini takes plain OpenAI-style messages; drop any extra fields Groq added.
// Gemini 3 models want a "thought signature" on every earlier tool call. Calls
// made by Groq have none, so in that case the tool steps are passed as text.
const hasSignature = c => !!c.extra_content?.google?.thought_signature;
function forGemini(messages) {
  const calls = messages.flatMap(m => m.tool_calls || []);
  const flatten = calls.some(c => !hasSignature(c));
  return messages.map(m => {
    if (flatten && m.role === 'assistant' && m.tool_calls) {
      const names = m.tool_calls.map(c => c.function?.name).join(', ');
      return { role: 'assistant', content: `${m.content || ''} (looking up: ${names})`.trim() };
    }
    if (flatten && m.role === 'tool') return { role: 'user', content: `Result of that lookup: ${m.content}` };
    const out = { role: m.role, content: m.content ?? '' };
    if (m.tool_calls) out.tool_calls = m.tool_calls;
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    if (m.name) out.name = m.name;
    return out;
  });
}

// Google retires models. Try the one in .env first, then these, until one works.
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
let geminiModel = null;

async function callGroq(messages, options = {}) {
  const { tools, toolChoice, reasoningEffort, maxTokens = 1500, model = 'openai/gpt-oss-120b', fallback = true } = options;
  const canFallback = fallback && !!process.env.GEMINI_API_KEY;
  let groqError = null;

  if (!process.env.GROQ_API_KEY) {
    groqError = new Error('GROQ_API_KEY is missing from your .env file');
  } else if (!(canFallback && Date.now() < groqDownUntil)) {
    try {
      const reply = await chatRequest('https://api.groq.com/openai/v1/chat/completions', process.env.GROQ_API_KEY, 'Groq', {
        model, messages, tools, tool_choice: toolChoice, reasoning_effort: reasoningEffort, max_tokens: maxTokens, temperature: 0.4,
      });
      if (lastProvider === 'gemini') console.log('Groq is back. Using Groq again.');
      lastProvider = 'groq';
      return reply;
    } catch (e) {
      groqError = e;
    }
  }

  if (!canFallback) throw groqError;

  if (groqError) {
    groqDownUntil = Date.now() + COOLDOWN_MS;
    console.error(`Groq failed (${groqError.message}). Switching to Gemini.`);
  }
  const models = [...new Set([process.env.GEMINI_MODEL, geminiModel, ...GEMINI_MODELS].filter(Boolean))];
  let geminiError = null;
  for (const model of models) {
    try {
      const reply = await chatRequest(GEMINI_URL, process.env.GEMINI_API_KEY, 'Gemini', {
        model, messages: forGemini(messages), tools, tool_choice: toolChoice, max_tokens: maxTokens, temperature: 0.4,
      });
      geminiModel = model;
      if (lastProvider !== 'gemini') console.log(`Ren is now answering with Gemini (${model}).`);
      lastProvider = 'gemini';
      return reply;
    } catch (e) {
      geminiError = e;
      // A bad key or a busy service will not improve with another model.
      if (!/no longer available|not found|404|not supported|deprecated/i.test(e.message)) break;
      console.error(`Gemini model ${model} is not usable (${e.message.slice(0, 120)}). Trying the next one.`);
    }
  }
  throw new Error(`${groqError ? groqError.message + '; ' : ''}${geminiError.message}`);
}

const aiStatus = () => ({ provider: lastProvider, fallbackReady: !!process.env.GEMINI_API_KEY });

// Speech to text.
async function transcribe(audio, mimeType) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is missing from your .env file');

  const extension = /mp4/.test(mimeType) ? 'mp4' : /ogg/.test(mimeType) ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([audio], { type: mimeType }), `speech.${extension}`);
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'en');

  const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form,
  });

  const data = await response.json();
  if (data.error) throw new Error(`Groq API error: ${data.error.message}`);
  return String(data.text || '').trim();
}

// Text to speech. Returns a WAV file; the input limit is 200 characters.
async function speech(text, voice) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is missing from your .env file');

  const response = await fetch('https://api.groq.com/openai/v1/audio/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: JSON.stringify({ model: 'canopylabs/orpheus-v1-english', voice, input: text, response_format: 'wav' }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(`Groq voice error: ${data.error?.message || response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

module.exports = { callGroq, aiStatus, transcribe, speech };
