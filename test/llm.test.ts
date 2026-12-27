// The Gemini adapter: retries, the daily cap hook, timeouts and error kinds. Talks to a fake Gemini, never the real one.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ModelError, startGeminiChat, type CallOptions } from "../src/llm.js";
import { failure, hang, startFakeGemini, text } from "./fakeGemini.js";

let gemini: Awaited<ReturnType<typeof startFakeGemini>>;
before(async () => { gemini = await startFakeGemini(); });
after(() => gemini.stop());

const send = (call: CallOptions = {}) => startGeminiChat({ system: "s", tools: [], call: { retryBaseMs: 1, ...call } }).send("hi");
const kind = (k: string) => (err: unknown) => err instanceof ModelError && err.kind === k;

describe("model calls", () => {
  test("a busy model is retried, and every attempt is counted", async () => {
    gemini.reply(failure(503), failure(429), text("hello"));
    let counted = 0;
    const turn = await send({ beforeCall: async () => void counted++ });
    assert.equal(turn.text, "hello");
    assert.deepEqual(turn.usage, { inputTokens: 10, outputTokens: 5 });
    assert.equal(counted, 3);
    assert.equal(gemini.requests.length, 3);
  });
  test("gives up after 3 retries", async () => {
    gemini.reply(failure(503));
    await assert.rejects(send(), kind("busy"));
    assert.equal(gemini.requests.length, 4);
  });
  test("a used-up daily quota is not retried", async () => {
    gemini.reply(failure(429, "Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier"));
    await assert.rejects(send(), kind("daily_quota"));
    assert.equal(gemini.requests.length, 1);
  });
  test("a rejected request, e.g. a bad key, is not retried", async () => {
    gemini.reply(failure(403));
    await assert.rejects(send(), kind("rejected"));
    assert.equal(gemini.requests.length, 1);
  });
  test("when the cap hook refuses, nothing is sent", async () => {
    gemini.reply(text("hello"));
    await assert.rejects(send({ beforeCall: async () => { throw new Error("cap reached"); } }), /cap reached/);
    assert.equal(gemini.requests.length, 0);
  });
  test("the stop signal ends a hanging call without a retry", async () => {
    gemini.reply(hang);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("out of time")), 50);
    await assert.rejects(send({ signal: stop.signal }), /out of time/);
    assert.equal(gemini.requests.length, 1);
  });
});
