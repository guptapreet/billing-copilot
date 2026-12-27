// The only file that knows which LLM provider we use. The agent, tools and evals talk to the
// small `Chat` interface below, so switching to Claude or Groq means writing one new adapter.
import "dotenv/config"; // first, so a GEMINI_MODEL in .env is loaded before it is read below
import { setTimeout as sleep } from "node:timers/promises";
import { ApiError, GoogleGenAI, type Content, type FunctionDeclaration } from "@google/genai";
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

/** Options for every model call made while answering one question. */
export interface CallOptions {
  /** Stops the call and any retry, e.g. when the visitor leaves. */
  signal?: AbortSignal;
  /** Runs before each attempt, retries included. The server counts the daily cap here; throwing stops the call. */
  beforeCall?: () => Promise<void>;
  /** Tests make this small so they don't wait for real retries. */
  retryBaseMs?: number;
}

/** What went wrong with the model, without provider details, so app.ts doesn't need to know about Gemini. */
export class ModelError extends Error {
  constructor(readonly kind: "busy" | "daily_quota" | "timeout" | "rejected", message: string, readonly status?: number) {
    super(message);
    this.name = "ModelError";
  }
}

// ---------------- Gemini adapter ----------------

const ATTEMPT_TIMEOUT_MS = 15_000; // one call normally takes a few seconds
const MAX_RETRIES = 3;

function gemini(): GoogleGenAI {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is missing. Add it to 01-billing-copilot/.env");
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { timeout: ATTEMPT_TIMEOUT_MS } });
}

function toModelError(err: unknown): ModelError {
  if (err instanceof ApiError) {
    // Google names the exhausted quota in the error, e.g. "GenerateRequestsPerDay...". Waiting seconds won't fix that one.
    if (err.status === 429 && /PerDay/i.test(err.message)) return new ModelError("daily_quota", err.message, 429);
    return new ModelError([429, 500, 502, 503, 504].includes(err.status) ? "busy" : "rejected", err.message, err.status);
  }
  const e = err as Error;
  if (e?.name === "AbortError" || e?.name === "TimeoutError") return new ModelError("timeout", "No reply from the model in time");
  if (e instanceof TypeError && e.message === "fetch failed") return new ModelError("busy", "Could not reach the model"); // network problem
  throw err; // a bug in our code, not a model problem
}

/**
 * Runs one model call. Being busy (429, 5xx) or slow usually passes in seconds, so retry 3 times: about 2, 4 and 8 s apart.
 * The SDK's own retries stay off (its default), so every attempt goes through beforeCall and is counted.
 */
async function withBackoff<T>(call: () => Promise<T>, { signal, beforeCall, retryBaseMs = 1000 }: CallOptions = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    await beforeCall?.();
    try {
      return await call();
    } catch (err) {
      signal?.throwIfAborted(); // stopped on purpose: not a model problem, so no retry
      const problem = toModelError(err);
      if ((problem.kind !== "busy" && problem.kind !== "timeout") || attempt > MAX_RETRIES) throw problem;
    }
    // The random part keeps parallel requests from all retrying at the same moment.
    await sleep(retryBaseMs * (2 ** attempt + Math.random()), undefined, { signal });
  }
}

export const EMBEDDING_MODEL = "gemini-embedding-2";

/** One 768-number vector per text. Must match vector(768) in db/migrations/001_doc_chunks.sql. */
export async function embedTexts(texts: string[], kind: "query" | "document", options: CallOptions = {}): Promise<number[][]> {
  const ai = gemini();
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += 50) {
    const batch = texts.slice(i, i + 50);
    const res = await withBackoff(() =>
      ai.models.embedContent({
        model: EMBEDDING_MODEL,
        // One Content per text: this model merges a plain list of strings into a single vector.
        // It has no task-type setting either; the prefix is how it tells a question from a document.
        contents: batch.map((text) => ({ parts: [{ text: kind === "query" ? `task: question answering | query: ${text}` : text }] })),
        config: { outputDimensionality: 768, abortSignal: options.signal },
      }),
      options,
    );
    const got = (res.embeddings ?? []).map((e) => e.values ?? []);
    if (got.length !== batch.length || got.some((v) => v.length !== 768)) throw new Error(`expected ${batch.length} vectors of 768 numbers, got ${got.length}`);
    vectors.push(...got);
  }
  return vectors;
}

export const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite"; // 2 s per question on the free tier; gemini-3.5-flash took ~4 min

export function startGeminiChat(opts: { system: string; tools: ToolSpec[]; call?: CallOptions }): Chat {
  const ai = gemini();

  const functionDeclarations: FunctionDeclaration[] = opts.tools.map((t) => ({
    name: t.name,
    description: t.description,
    // The same zod schema that validates input on the server also tells the model what to send.
    parametersJsonSchema: z.toJSONSchema(t.input, { io: "input" }),
  }));

  // Gemini keeps no server-side state, so we resend the whole history each turn.
  const history: Content[] = [];

  async function generate(): Promise<Turn> {
    const res = await withBackoff(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: history,
        config: { systemInstruction: opts.system, tools: [{ functionDeclarations }], temperature: 0, abortSignal: opts.call?.signal },
      }),
      opts.call,
    );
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
