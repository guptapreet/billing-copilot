// Prints the Gemini models this API key can call (useful when Google renames or retires models).
import "dotenv/config";
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
for await (const m of await ai.models.list()) {
  const kind = ["generateContent", "embedContent"].filter((a) => m.supportedActions?.includes(a));
  if (kind.length) console.log(`${m.name}  (${kind.join(", ")})`);
}
