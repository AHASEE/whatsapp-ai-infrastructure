
const { GoogleGenAI } = require("@google/genai");

async function chat(messages, options = {}) {
  const key = process.env.GEMINI_API_KEY;

  if (!key) {
    throw new Error("GEMINI_API_KEY missing. Check your .env file.");
  }

  const ai = new GoogleGenAI({ apiKey: key });

  const systemInstruction = messages
    .filter(message => message.role === "system")
    .map(message => message.content)
    .join("\n\n");

  const contents = messages
    .filter(message => message.role !== "system")
    .map(message => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }]
    }));

  const response = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
    contents,
    config: {
      systemInstruction,
      temperature: options.temperature ?? 0.2,
      maxOutputTokens: options.maxTokens ?? 5000
    }
  });

  return response.text || "";
}

module.exports = { chat };
