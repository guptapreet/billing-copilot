// Small pure parts: settings, sessions, rate limiter, and how the page reads an answer.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { label, parseAnswer, parseInline } from "../public/format.js";
import { loadConfig } from "../src/config.js";
import { RateLimiter } from "../src/rateLimit.js";
import { readSession, sessionCookie } from "../src/session.js";

describe("settings", () => {
  const env = { GEMINI_API_KEY: "k", DATABASE_URL: "postgres://x", SESSION_SECRET: "s".repeat(32) };
  test("a laptop listens locally, production listens for outside traffic", () => {
    assert.equal(loadConfig(env).host, "127.0.0.1");
    assert.equal(loadConfig({ ...env, NODE_ENV: "production" }).host, "0.0.0.0");
  });
  test("production refuses to start without a session secret", () => {
    assert.throws(() => loadConfig({ ...env, NODE_ENV: "production", SESSION_SECRET: undefined }), /SESSION_SECRET/);
  });
  test("a bad setting is named, but its value is not printed", () => {
    assert.throws(() => loadConfig({ ...env, SESSION_SECRET: "short-one" }), (e: Error) => /SESSION_SECRET/.test(e.message) && !/short-one/.test(e.message));
    assert.throws(() => loadConfig({ ...env, DAILY_MODEL_CALLS: "0" }), /DAILY_MODEL_CALLS/);
  });
});

describe("session cookie", () => {
  const cookie = sessionCookie(3, "secret", true, 1_000).split(";")[0];
  test("reads back the tenant, also next to other cookies", () => {
    assert.equal(readSession(`a=b; ${cookie}`, "secret", 2_000)?.tenantId, 3);
  });
  test("refuses another secret, a changed expiry and an expired session", () => {
    assert.equal(readSession(cookie, "other", 2_000), null);
    const [tenant, id, expires, sig] = cookie.split(".");
    assert.equal(readSession([tenant, id, Number(expires) + 1, sig].join("."), "secret", 2_000), null);
    assert.equal(readSession(cookie, "secret", 1_000 + 8 * 3600 * 1000), null);
  });
  test("each sign-in is its own session", () => {
    assert.notEqual(readSession(cookie, "secret", 2_000)?.id, readSession(sessionCookie(3, "secret", true, 1_000), "secret", 2_000)?.id);
  });
});

test("rate limiter: blocks past the limit, per key, and opens again in the next window", () => {
  let now = 0;
  const limiter = new RateLimiter(2, 10_000, () => now);
  assert.deepEqual([limiter.hit("a"), limiter.hit("a")], [0, 0]);
  now = 4_000;
  assert.equal(limiter.hit("a"), 6);
  assert.equal(limiter.hit("b"), 0);
  now = 10_000;
  assert.equal(limiter.hit("a"), 0);
});

describe("reading an answer", () => {
  test("paragraphs, headings and lists", () => {
    assert.deepEqual(parseAnswer("### Past due\n\n- **Dev**: `upi_timeout`\n* two\nDone"), [
      { type: "h3", parts: [{ text: "Past due" }] },
      { type: "ul", items: [[{ bold: "Dev" }, { text: ": " }, { code: "upi_timeout" }], [{ text: "two" }]] },
      { type: "p", parts: [{ text: "Done" }] },
    ]);
  });
  test("citations are split out; ordinary brackets and HTML stay text", () => {
    assert.deepEqual(parseInline("Yes [refunds#limits]. <b>[note]</b>"), [{ text: "Yes" }, { cite: "refunds#limits" }, { text: ". <b>[note]</b>" }]);
  });
  test("labels", () => assert.equal(label("lastFailedAt"), "Last failed at"));
});
