// The only file that knows which LLM provider we use. The agent, tools and evals talk to the
// small `Chat` interface below, so switching to Claude or Groq means writing one new adapter.
import { GoogleGenAI, type Content, type FunctionDeclaration } from "@google/genai";
import { z } from "zod";

export interface ToolSpec {
  name: string;
  description: string;
  input: z.ZodType;
}
export interface ToolCall {
  id?: string;
  name: string;
  args: unknown;
}
export interface ToolOutput {
  call: ToolCall;
  ok: boolean;
  payload: unknown; // tool data, or an error message
}
export interface Turn {
  text: string;
  toolCalls: ToolCall[];
  usage: { inputTokens: number; outputTokens: number };
}
export interface Chat {
  send(userText: string): Promise<Turn>;
  sendToolOutputs(outputs: ToolOutput[]): Promise<Turn>;
}

// ---------------- Gemini adapter ----------------

export const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite"; // 2 s per question on the free tier; gemini-3.5-flash took ~4 min

export function startGeminiChat(opts: { system: string; tools: ToolSpec[] }): Chat {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is missing. Add it to 01-billing-copilot/.env");
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const functionDeclarations: FunctionDeclaration[] = opts.tools.map((t) => ({
    name: t.name,
    description: t.description,
    // The same zod schema that validates input on the server also tells the model what to send.
    parametersJsonSchema: z.toJSONSchema(t.input, { io: "input" }),
  }));

  // Gemini keeps no server-side state, so we resend the whole history each turn.
  const history: Content[] = [];

  async function generate(): Promise<Turn> {
    const res = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: history,
      config: { systemInstruction: opts.system, tools: [{ functionDeclarations }], temperature: 0 },
    });
    // Keep the model's message exactly as returned (it can carry hidden "thought signatures" Gemini needs back).
    const content = res.candidates?.[0]?.content;
    if (content) history.push(content);
    return {
      // Join text parts ourselves (res.text warns when a reply also contains tool calls).
      text: (content?.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join(""),
      toolCalls: (res.functionCalls ?? []).map((fc) => ({ id: fc.id, name: fc.name ?? "", args: fc.args ?? {} })),
      usage: {
        inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0),
      },
    };
  }

  return {
    async send(userText) {
      history.push({ role: "user", parts: [{ text: userText }] });
      return generate();
    },
    async sendToolOutputs(outputs) {
      // All results of one turn go back together, in one message.
      history.push({
        role: "user",
        parts: outputs.map((o) => ({
          functionResponse: {
            id: o.call.id,
            name: o.call.name,
            response: o.ok ? { output: o.payload } : { error: o.payload },
          },
        })),
      });
      return generate();
    },
  };
}
