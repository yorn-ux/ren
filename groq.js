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

module.exports = { callGroq };
