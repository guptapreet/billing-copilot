// The web app: routes, sign-in, limits, errors and request logs. No framework: Node's http module is enough.
//   GET  /, /app.js, /format.js, /styles.css, /icon.svg   the chat page
//   GET  /healthz       the process is up (no database call)
//   GET  /readyz        the database is reachable and set up
//   GET  /api/me        who is signed in, and the companies to pick from
//   POST /api/login     { tenantId } -> signed session cookie (demo sign-in)
//   POST /api/logout
//   POST /api/ask       { question } -> answer. The tenant comes ONLY from the signed cookie.
// Everything it needs is passed in, so tests can run it with a fake model and a fake database.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import type { AskContext, AskResult } from "./agent.js";
import type { Config } from "./config.js";
import { clientIp, HttpError, readJson, sendJson, setSecurityHeaders } from "./http.js";
import { ModelError } from "./llm.js";
import { describeError, type Log } from "./log.js";
import { RateLimiter } from "./rateLimit.js";
import { clearedCookie, readSession, sessionCookie, type Session } from "./session.js";
import type { Store } from "./store.js";

export interface AppDeps {
  config: Pick<Config, "production" | "sessionSecret" | "clientIpHeader" | "dailyModelCalls">;
  store: Store;
  ask: (question: string, ctx: AskContext) => Promise<AskResult>;
  log: Log;
  today: Date;
  /** Longest time one question may take, retries included. */
  askTimeoutMs?: number;
}

const loginBody = z.object({ tenantId: z.int("Unknown company") });
const askBody = z.object({
  question: z.string("Question must be 1-500 characters").trim().min(1, "Question must be 1-500 characters").max(500, "Question must be 1-500 characters"),
});

const MINUTE = 60_000;
export const LIMITS = { apiPerIpPerMinute: 60, asksPerSessionPerMinute: 5, asksPerIpPerMinute: 10, asksPerIpPerDay: 30 };

// A fixed list of files, so no request path ever reaches the file system.
const staticFile = (name: string, type: string) => ({ type, body: readFileSync(new URL(`../public/${name}`, import.meta.url)) });
const STATIC: Record<string, { type: string; body: Buffer }> = {
  "/": staticFile("index.html", "text/html; charset=utf-8"),
  "/app.js": staticFile("app.js", "text/javascript; charset=utf-8"),
  "/format.js": staticFile("format.js", "text/javascript; charset=utf-8"),
  "/styles.css": staticFile("styles.css", "text/css; charset=utf-8"),
  "/icon.svg": staticFile("icon.svg", "image/svg+xml"),
};

/** Turns any failure into what the user should see. Details go to the log only. */
function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof ModelError) {
    if (err.kind === "daily_quota") return dailyLimit();
    if (err.kind === "busy") return new HttpError(503, "model_busy", "The AI model is busy right now. Please try again in a minute.", 60);
    if (err.kind === "timeout") return askTimeout();
    return new HttpError(503, "model_unavailable", "The AI model isn't available right now. Please try again later.");
  }
  return new HttpError(500, "server_error", "Something went wrong on the server. Please try again.");
}
const dailyLimit = () => new HttpError(503, "daily_limit", "This free demo has used its AI quota for today. Please come back tomorrow.");
const askTimeout = () => new HttpError(504, "model_timeout", "The answer took too long. Please try again, or ask a narrower question.");

export function createApp({ config, store, ask, log, today, askTimeoutMs = 25_000 }: AppDeps): Server {
  const apiPerIp = new RateLimiter(LIMITS.apiPerIpPerMinute, MINUTE);
  const asksPerSession = new RateLimiter(LIMITS.asksPerSessionPerMinute, MINUTE);
  const asksPerIp = new RateLimiter(LIMITS.asksPerIpPerMinute, MINUTE);
  const asksPerIpDaily = new RateLimiter(LIMITS.asksPerIpPerDay, 24 * 60 * MINUTE);

  const enforce = (limiter: RateLimiter, key: string, message: string) => {
    const wait = limiter.hit(key);
    if (wait > 0) throw new HttpError(429, "rate_limited", message, wait);
  };

  type Handler = (req: IncomingMessage, res: ServerResponse, ctx: { ip: string; session: Session | null; fields: Record<string, unknown> }) => Promise<void>;

  const routes: Record<string, Handler> = {
    // The host calls this every few seconds. It must not touch the database, or Neon's free compute could never sleep.
    "GET /healthz": async (_req, res) => sendJson(res, 200, { ok: true }),

    "GET /readyz": async (_req, res, { ip }) => {
      enforce(apiPerIp, ip, "Too many requests. Please wait a minute.");
      const problems = await store.problems();
      sendJson(res, problems.length ? 503 : 200, { ok: problems.length === 0, problems });
    },

    "GET /api/me": async (_req, res, { session }) => {
      const tenants = await store.tenants();
      const tenant = tenants.find((t) => t.id === session?.tenantId) ?? null;
      sendJson(res, 200, { tenant, tenants, today: today.toISOString().slice(0, 10) });
    },

    "POST /api/login": async (req, res) => {
      // Demo only: a real app would check a password or SSO here before issuing the cookie.
      const { tenantId } = await readJson(req, loginBody);
      if (!(await store.tenants()).some((t) => t.id === tenantId)) throw new HttpError(400, "bad_input", "Unknown company");
      sendJson(res, 200, { ok: true }, { "set-cookie": sessionCookie(tenantId, config.sessionSecret, config.production) });
    },

    "POST /api/logout": async (_req, res) => sendJson(res, 200, { ok: true }, { "set-cookie": clearedCookie(config.production) }),

    "POST /api/ask": async (req, res, { ip, session, fields }) => {
      if (!session) throw new HttpError(401, "signed_out", "Please sign in again.");
      const { question } = await readJson(req, askBody); // any tenantId in the body is simply ignored
      const tenant = (await store.tenants()).find((t) => t.id === session.tenantId);
      if (!tenant) throw new HttpError(401, "signed_out", "Please sign in again.");

      // The session limit keeps one tab polite. A visitor can sign in again for a new session, so IP limits back it up.
      enforce(asksPerSession, session.id, "That's a lot of questions at once. Please wait a moment.");
      enforce(asksPerIp, ip, "That's a lot of questions at once. Please wait a moment.");
      enforce(asksPerIpDaily, ip, "You've reached today's question limit for this demo. Please come back tomorrow.");

      // One signal stops the whole question: when time runs out, or when the visitor leaves (no point spending quota).
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(askTimeout()), askTimeoutMs);
      const onClose = () => stop.abort(new HttpError(499, "client_left", "The visitor left"));
      res.on("close", onClose);

      let modelCalls = 0; // counted here, so failed questions log their calls too
      const beforeCall = async () => {
        if (!(await store.takeModelCall(config.dailyModelCalls))) throw dailyLimit();
        fields.modelCalls = ++modelCalls;
      };
      const started = Date.now();
      try {
        const { answer, citations, trace, usage, invalidCitations } = await ask(question, {
          tenantId: tenant.id,
          tenantName: tenant.name,
          today,
          call: { signal: stop.signal, beforeCall },
        });
        Object.assign(fields, { tools: trace.map((t) => t.tool), tokens: usage.inputTokens + usage.outputTokens, removedCitations: invalidCitations.length });
        sendJson(res, 200, { answer, citations, trace, usage, ms: Date.now() - started });
      } catch (err) {
        throw stop.signal.aborted ? stop.signal.reason : err;
      } finally {
        clearTimeout(timer);
        res.off("close", onClose);
      }
    },
  };

  const server = createServer(async (req, res) => {
    const started = Date.now();
    const requestId = randomUUID(); // also shown to the user, so a reported problem can be found in the logs
    const path = (req.url ?? "/").split("?")[0];
    const method = req.method === "HEAD" ? "GET" : req.method;
    const route = `${method} ${path}`;
    const file = method === "GET" ? STATIC[path] : undefined;
    const handler = Object.hasOwn(routes, route) ? routes[route] : undefined;
    const fields: Record<string, unknown> = {};

    res.setHeader("x-request-id", requestId);
    setSecurityHeaders(res, config.production);
    res.on("close", () => {
      if (route === "GET /healthz") return; // every few seconds: only noise
      // Unknown paths are not logged as typed, because people paste private things into URLs.
      log("info", "request", { requestId, route: file || handler ? route : "unknown", status: res.writableFinished ? res.statusCode : "client_left", ms: Date.now() - started, ...fields });
    });

    try {
      if (file) {
        res.writeHead(200, { "content-type": file.type, "cache-control": "no-cache" });
        res.end(file.body);
        return;
      }
      if (!handler) throw new HttpError(404, "not_found", "Not found");
      const ip = clientIp(req, config.clientIpHeader);
      if (path.startsWith("/api/")) enforce(apiPerIp, ip, "Too many requests. Please wait a minute.");
      const session = readSession(req.headers.cookie, config.sessionSecret);
      if (session) fields.tenantId = session.tenantId;
      await handler(req, res, { ip, session, fields });
    } catch (err) {
      const shown = toHttpError(err);
      fields.errorCode = shown.code;
      if (!(err instanceof HttpError)) log("error", "request_failed", { requestId, ...describeError(err) });
      if (res.headersSent || res.destroyed) return void res.destroy();
      const headers: Record<string, string> = {};
      if (shown.retryAfterSeconds) headers["retry-after"] = String(shown.retryAfterSeconds);
      if (!req.complete) headers.connection = "close"; // part of the body was never read, so this connection can't be reused
      sendJson(res, shown.status, { error: shown.message, code: shown.code, requestId }, headers);
    }
  });

  // A client that sends its request very slowly would otherwise hold a connection for minutes.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  return server;
}
