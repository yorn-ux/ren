require('dotenv').config();

// One place for calls to the language model. Returns the reply message object.
async function callGroq(messages, options = {}) {
  const { tools, toolChoice, reasoningEffort, maxTokens = 1500, model = 'openai/gpt-oss-120b' } = options;
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is missing from your .env file');

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      messages,
      tools,
      tool_choice: toolChoice,
      reasoning_effort: reasoningEffort,
      max_tokens: maxTokens,
      temperature: 0.4,
    }),
  });

  const data = await response.json();
  if (data.error) throw new Error(`Groq API error: ${data.error.message}`);
  if (!data.choices || !data.choices[0]) throw new Error('Groq API returned no choices');
  return data.choices[0].message;
}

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

module.exports = { callGroq, transcribe, speech };
