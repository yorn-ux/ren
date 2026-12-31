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
async function groqSpeech(text, voice) {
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

// Second voice, used when Groq's small daily allowance runs out. Each Groq name has a Gemini stand-in.
const GEMINI_VOICE = { daniel: 'Charon', troy: 'Orus', austin: 'Puck', hannah: 'Kore' };

// Gemini normally answers with a WAV file; bare 16-bit 24kHz sound gets a WAV header so the browser can play it.
function asWav(audio) {
  if (audio.subarray(0, 4).toString() === 'RIFF') return audio;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + audio.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(audio.length, 40);
  return Buffer.concat([h, audio]);
}

async function geminiSpeech(text, voice) {
  const model = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts';
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: GEMINI_VOICE[voice] || 'Charon' } } },
    }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Gemini voice error: ${data.error?.message || response.status}`);
  const audio = data.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData.data;
  if (!audio) throw new Error('Gemini voice error: no audio in the reply');
  return asWav(Buffer.from(audio, 'base64'));
}

// Groq first. If it refuses, leave it alone for 10 minutes and use Gemini. If both fail, the browser's voice takes over.
let groqVoiceOffUntil = 0;
async function speech(text, voice) {
  if (!process.env.GEMINI_API_KEY) return groqSpeech(text, voice);
  if (Date.now() >= groqVoiceOffUntil) {
    try { return await groqSpeech(text, voice); }
    catch (err) {
      groqVoiceOffUntil = Date.now() + 10 * 60000;
      console.warn(`${err.message.slice(0, 160)} - using the Gemini voice.`);
    }
  }
  return geminiSpeech(text, voice);
}

module.exports = { callGroq, aiStatus, transcribe, speech };
