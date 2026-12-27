// A tiny stand-in for Google's API. The real SDK and our real llm.ts talk to it over HTTP, so tests cover them
// without using any quota. Each test queues the replies it wants; the last one repeats.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Reply = { status?: number; body?: unknown; hang?: boolean };

export const text = (t: string): Reply => ({ body: { candidates: [{ content: { role: "model", parts: [{ text: t }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } } });
export const callTool = (name: string, args: unknown): Reply => ({ body: { candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args } }] } }] } });
export const failure = (status: number, message = "try later"): Reply => ({ status, body: { error: { code: status, message } } });
export const hang: Reply = { hang: true };

export async function startFakeGemini() {
  let replies: Reply[] = [];
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const reply = replies.length > 1 ? replies.shift()! : replies[0];
    if (reply.hang) return; // never answers
    res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; // read by the SDK
  process.env.GEMINI_API_KEY = "fake-key-for-tests";
  return {
    requests,
    reply(...next: Reply[]) {
      replies = next;
      requests.length = 0;
    },
    stop() {
      server.closeAllConnections();
      server.close();
    },
  };
}
