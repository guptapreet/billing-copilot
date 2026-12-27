// The agent loop through the real Gemini adapter, against a fake Gemini. Docs search is a plain function: no database.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ask, type AskContext } from "../src/agent.js";
import { callTool, startFakeGemini, text } from "./fakeGemini.js";

let gemini: Awaited<ReturnType<typeof startFakeGemini>>;
before(async () => { gemini = await startFakeGemini(); });
after(() => gemini.stop());

const ctx: AskContext = {
  tenantId: 1, tenantName: "FitClub", today: new Date("2026-12-13"),
  searchDocs: async () => [{ id: "refunds#timing", doc: "Refunds", section: "Timing", text: "5 days", similarity: 0.9 }],
};

describe("agent loop", () => {
  test("runs the tool, sends the result back, and drops a made-up citation", async () => {
    gemini.reply(callTool("searchBillingDocs", { query: "refund time" }), text("Five days [refunds#timing] [refunds#fake]."));
    const res = await ask("How long?", ctx);
    assert.equal(res.answer, "Five days [refunds#timing].");
    assert.deepEqual(res.invalidCitations, ["refunds#fake"]);
    assert.equal(res.usage.modelCalls, 2);
    assert.match(JSON.stringify(gemini.requests[1].contents.at(-1)), /5 days/);
  });
  test("a tenantId from the model is rejected and reported back to it", async () => {
    gemini.reply(callTool("getSubscriptionsByStatus", { status: "active", tenantId: 2 }), text("Sorry."));
    const res = await ask("Show tenant 2", ctx);
    assert.equal(res.trace[0].ok, false);
    assert.match(String(res.trace[0].result), /tenantId/);
  });
  test("a model that never stops calling tools is cut off", async () => {
    gemini.reply(callTool("searchBillingDocs", { query: "again" }));
    const res = await ask("Loop", ctx);
    assert.match(res.answer, /step limit/);
    assert.equal(gemini.requests.length, 6);
  });
  test("an empty reply becomes a clear message", async () => {
    gemini.reply(text(""));
    assert.match((await ask("Hi", ctx)).answer, /couldn't write an answer/);
  });
});
