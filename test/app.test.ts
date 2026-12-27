// The web app over real HTTP, with a fake database and (mostly) a fake agent. No quota, no network, no Neon.
import assert from "node:assert/strict";
import { connect, type AddressInfo } from "node:net";
import { afterEach, describe, test } from "node:test";
import type { AskContext, AskResult } from "../src/agent.js";
import { createApp, LIMITS, type AppDeps } from "../src/app.js";
import { ModelError } from "../src/llm.js";
import type { Store } from "../src/store.js";

const SECRET = "test-secret-that-is-long-enough-1234";
const ANSWER: AskResult = { answer: "Dev Bose failed twice.", citations: [], invalidCitations: ["x#y"], trace: [{ tool: "getFailedPayments", input: {}, ok: true, result: { customers: [] } }], usage: { inputTokens: 100, outputTokens: 20, modelCalls: 2 } };

const running: { close(): void }[] = [];
afterEach(() => running.splice(0).forEach((a) => a.close()));

async function startApp(over: { ask?: AppDeps["ask"]; store?: Partial<Store>; production?: boolean; clientIpHeader?: string; askTimeoutMs?: number } = {}) {
  const logs: any[] = [];
  const store: Store = {
    tenants: async () => [{ id: 1, name: "FitClub" }, { id: 2, name: "Brightpath" }],
    problems: async () => [],
    takeModelCall: async () => true,
    ...over.store,
  };
  const server = createApp({
    config: { production: over.production ?? false, sessionSecret: SECRET, clientIpHeader: over.clientIpHeader, dailyModelCalls: 10 },
    store,
    ask: over.ask ?? (async () => ANSWER),
    log: (level, event, fields) => void logs.push({ level, event, ...fields }),
    today: new Date("2026-12-13T00:00:00Z"),
    askTimeoutMs: over.askTimeoutMs,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  running.push({ close: () => { server.closeAllConnections(); server.close(); } });
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const signIn = async (tenantId = 1) => (await post("/api/login", { tenantId })).headers.get("set-cookie")!.split(";")[0];
  /** Waits for a log line, because it is written just after the reply is sent. */
  const logged = async (match: (l: any) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const line = logs.find(match);
      if (line) return line;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no such log line in ${JSON.stringify(logs)}`);
  };
  return { base, port, post, signIn, logs, logged };
}

describe("tenant comes only from the signed cookie", () => {
  test("a tenantId in the body is ignored", async () => {
    let seen: AskContext | undefined;
    const app = await startApp({ ask: async (_q, ctx) => { seen = ctx; return ANSWER; } });
    const res = await app.post("/api/ask", { question: "hi", tenantId: 2 }, { cookie: await app.signIn(1) });
    assert.equal(res.status, 200);
    assert.equal(seen?.tenantId, 1);
  });
  test("no cookie, an edited tenant and an unknown tenant are all refused", async () => {
    const app = await startApp({ ask: async () => assert.fail("must not reach the model") });
    const cookie = await app.signIn(1);
    for (const c of ["", cookie.replace("sid=1.", "sid=2."), "sid=1", "sid=1.abc"]) {
      assert.equal((await app.post("/api/ask", { question: "hi" }, { cookie: c })).status, 401, c);
    }
    assert.equal((await app.post("/api/login", { tenantId: 99 })).status, 400);
  });
});

describe("bad input gets a clean 4xx with a request id", () => {
  const cases: [string, unknown, Record<string, string>, number, string][] = [
    ["empty question", { question: "   " }, {}, 400, "bad_input"],
    ["too long", { question: "x".repeat(501) }, {}, 400, "bad_input"],
    ["not a string", { question: 5 }, {}, 400, "bad_input"],
    ["body is null", "null", {}, 400, "bad_input"],
    ["broken JSON", "{oops", {}, 400, "bad_json"],
    ["huge body", { question: "x".repeat(20_000) }, {}, 413, "too_large"],
    ["a plain form post", "question=hi", { "content-type": "text/plain" }, 415, "not_json"],
  ];
  for (const [name, body, headers, status, code] of cases) {
    test(name, async () => {
      const app = await startApp({ ask: async () => assert.fail("must not reach the model") });
      const res = await app.post("/api/ask", body, { cookie: await app.signIn(), ...headers });
      const data = await res.json();
      assert.equal(res.status, status);
      assert.equal(data.code, code);
      assert.equal(data.requestId, res.headers.get("x-request-id"));
    });
  }
  test("500 characters in Hindi fit the body limit", async () => {
    const app = await startApp();
    assert.equal((await app.post("/api/ask", { question: "क".repeat(500) }, { cookie: await app.signIn() })).status, 200);
  });
  test("unknown paths are 404, including tricky ones", async () => {
    const app = await startApp();
    for (const path of ["/nope", "/../.env", "/.env", "/constructor", "/api/ask"]) assert.equal((await fetch(app.base + path)).status, 404, path);
  });
});

describe("limits", () => {
  test("one session: 429 with Retry-After after the per-minute limit", async () => {
    const app = await startApp();
    const cookie = await app.signIn();
    for (let i = 0; i < LIMITS.asksPerSessionPerMinute; i++) assert.equal((await app.post("/api/ask", { question: "hi" }, { cookie })).status, 200);
    const res = await app.post("/api/ask", { question: "hi" }, { cookie });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
  });
  test("signing in again does not get around the IP limit", async () => {
    const app = await startApp();
    const statuses: number[] = [];
    for (let i = 0; i <= LIMITS.asksPerIpPerMinute; i++) statuses.push((await app.post("/api/ask", { question: "hi" }, { cookie: await app.signIn() })).status);
    assert.equal(statuses.at(-1), 429);
    assert.ok(statuses.slice(0, -1).every((s) => s === 200));
  });
  test("a fake X-Forwarded-For does not make a new visitor; the header the host sets does", async () => {
    const statusAfterLimit = async (clientIpHeader: string | undefined, header: string) => {
      const app = await startApp({ clientIpHeader });
      let status = 0;
      for (let i = 0; i <= LIMITS.apiPerIpPerMinute; i++) status = (await fetch(app.base + "/api/me", { headers: { [header]: `203.0.113.${i}` } })).status;
      return status;
    };
    assert.equal(await statusAfterLimit(undefined, "x-forwarded-for"), 429);
    assert.equal(await statusAfterLimit("cf-connecting-ip", "x-forwarded-for"), 429);
    assert.equal(await statusAfterLimit("cf-connecting-ip", "cf-connecting-ip"), 200);
  });
  test("daily cap: the model call is refused with a friendly message", async () => {
    const app = await startApp({ store: { takeModelCall: async () => false }, ask: async (_q, ctx) => { await ctx.call!.beforeCall!(); return assert.fail("cap ignored"); } });
    const res = await app.post("/api/ask", { question: "hi" }, { cookie: await app.signIn() });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /quota for today/);
  });
});

describe("failures", () => {
  const cases: [ModelError["kind"], number, string][] = [["busy", 503, "model_busy"], ["daily_quota", 503, "daily_limit"], ["timeout", 504, "model_timeout"], ["rejected", 503, "model_unavailable"]];
  for (const [kind, status, code] of cases) {
    test(`model ${kind} -> ${status} ${code}, without provider details`, async () => {
      const app = await startApp({ ask: async () => { throw new ModelError(kind, "secret provider text"); } });
      const res = await app.post("/api/ask", { question: "hi" }, { cookie: await app.signIn() });
      const body = await res.text();
      assert.equal(res.status, status);
      assert.equal(JSON.parse(body).code, code);
      assert.doesNotMatch(body, /secret provider/);
    });
  }
  test("an unexpected error is a plain 500; neither the reply nor the log quotes it", async () => {
    const app = await startApp({ ask: async () => { throw new Error('invalid input: "dev@example.com"'); } });
    const res = await app.post("/api/ask", { question: "hi" }, { cookie: await app.signIn() });
    const body = await res.text();
    assert.equal(res.status, 500);
    const line = await app.logged((l) => l.event === "request_failed");
    assert.equal(line.requestId, res.headers.get("x-request-id"));
    assert.doesNotMatch(body + JSON.stringify(app.logs), /dev@example/);
  });

  const untilStopped: AppDeps["ask"] = (_q, ctx) => new Promise((_r, reject) => ctx.call!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
  test("a question that takes too long is stopped with 504", async () => {
    const app = await startApp({ ask: untilStopped, askTimeoutMs: 50 });
    assert.equal((await app.post("/api/ask", { question: "hi" }, { cookie: await app.signIn() })).status, 504);
  });
  test("when the visitor leaves, the question is stopped", async () => {
    let stopped = false;
    const app = await startApp({ ask: (q, ctx) => untilStopped(q, ctx).catch((err) => { stopped = true; throw err; }) });
    const cookie = await app.signIn();
    const leave = new AbortController();
    const gone = fetch(app.base + "/api/ask", { method: "POST", headers: { "content-type": "application/json", cookie }, body: '{"question":"hi"}', signal: leave.signal });
    setTimeout(() => leave.abort(), 100);
    await assert.rejects(gone);
    assert.equal((await app.logged((l) => l.route === "POST /api/ask")).status, "client_left");
    assert.ok(stopped);
  });
});

describe("cookies, headers, logs, health", () => {
  test("production cookie is Secure and HSTS is on; on a laptop both are off", async () => {
    for (const production of [true, false]) {
      const res = await (await startApp({ production })).post("/api/login", { tenantId: 1 });
      const cookie = res.headers.get("set-cookie")!;
      assert.match(cookie, /HttpOnly; SameSite=Strict/);
      assert.equal(/; Secure/.test(cookie), production);
      assert.equal(res.headers.has("strict-transport-security"), production);
    }
  });
  test("the page has a strict CSP and no inline script or style that it would block", async () => {
    const app = await startApp();
    const res = await fetch(app.base + "/");
    assert.match(res.headers.get("content-security-policy")!, /script-src 'self'/);
    assert.doesNotMatch(res.headers.get("content-security-policy")!, /unsafe/);
    assert.doesNotMatch(await res.text(), /<style|<script(?![^>]*src=)|\son\w+=|\sstyle=/i);
    for (const f of ["/app.js", "/format.js", "/styles.css", "/icon.svg"]) assert.equal((await fetch(app.base + f)).status, 200);
  });
  test("a question is logged with counts, but not its text, answer or cookie", async () => {
    const app = await startApp();
    const cookie = await app.signIn();
    await app.post("/api/ask", { question: "what about zebra@example.com" }, { cookie });
    const line = await app.logged((l) => l.route === "POST /api/ask");
    assert.deepEqual([line.status, line.tenantId, line.tools, line.tokens, line.removedCitations], [200, 1, ["getFailedPayments"], 120, 1]);
    assert.doesNotMatch(JSON.stringify(app.logs), /zebra|Dev Bose|sid=/);
  });
  test("healthz works while the database is down; readyz says what is missing", async () => {
    const down = await startApp({ store: { problems: async () => { throw new Error("db down"); } } });
    assert.equal((await fetch(down.base + "/healthz")).status, 200);
    assert.equal((await fetch(down.base + "/readyz")).status, 500);
    const unready = await startApp({ store: { problems: async () => ["run db:migrate"] } });
    const res = await fetch(unready.base + "/readyz");
    assert.equal(res.status, 503);
    assert.deepEqual((await res.json()).problems, ["run db:migrate"]);
  });
  test("a malformed request does not stop the server", async () => {
    const app = await startApp();
    await new Promise<void>((done) => { const s = connect(app.port, "127.0.0.1", () => s.end("GARBAGE\r\n\r\n")); s.on("close", () => done()); s.on("error", () => {}); s.resume(); });
    assert.equal((await fetch(app.base + "/healthz")).status, 200);
  });
});
