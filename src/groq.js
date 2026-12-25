
const { MODEL } = require("./config");

async function chat(messages, options = {}) {
  const key = process.env.GROQ_API_KEY;

  if (!key) {
    throw new Error("API key missing. Check your .env file.");
  }

  const response = await fetch(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      signal: AbortSignal.timeout(40000),
      headers: {
        "Authorization": `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || MODEL,
        messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 5000
      })
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.error?.message ||
      `Groq API error ${response.status}`;

    throw new Error(message);
  }

  return data.choices?.[0]?.message?.content || "";
}

module.exports = { chat };
