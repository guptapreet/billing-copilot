// Small web server for the copilot. No framework: Node's http module is enough for 4 routes.
//   GET  /            the chat page
//   POST /api/login   demo sign-in: pick a tenant -> signed session cookie
//   POST /api/logout
//   POST /api/ask     { question } -> answer. The tenant comes ONLY from the signed cookie.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ask } from "./agent.js";
import { pool } from "./db.js";
import { SEED_TODAY } from "./seedDate.js";

const PORT = Number(process.env.PORT ?? 3001);
// Signs session cookies so a user can't edit "tenant=1" into "tenant=2". A new random secret per start is fine for a demo.
const SECRET = process.env.SESSION_SECRET ?? randomBytes(32).toString("hex");
const PAGE = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

const sign = (value: string) => createHmac("sha256", SECRET).update(value).digest("base64url");

function readSession(req: IncomingMessage): number | null {
  const raw = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  if (!raw) return null;
  const [tenant, sig] = raw.split(".");
  const expected = Buffer.from(sign(tenant));
  const given = Buffer.from(sig ?? "");
  // Constant-time compare, so the signature can't be guessed byte by byte from response timing.
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return Number(tenant);
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new Error("body too large");
  }
  return body ? JSON.parse(body) : {};
}

async function tenantName(id: number): Promise<string | null> {
  return (await pool.query("SELECT name FROM tenants WHERE id = $1", [id])).rows[0]?.name ?? null;
}

createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(PAGE);
    }

    if (req.method === "GET" && req.url === "/api/me") {
      const tenantId = readSession(req);
      const tenants = (await pool.query("SELECT id, name FROM tenants ORDER BY id")).rows.map((r) => ({ id: Number(r.id), name: r.name }));
      return send(res, 200, { tenant: tenantId ? { id: tenantId, name: await tenantName(tenantId) } : null, tenants, today: SEED_TODAY.toISOString().slice(0, 10) });
    }

    if (req.method === "POST" && req.url === "/api/login") {
      // Demo only: a real app would check a password or SSO here before issuing the cookie.
      const { tenantId } = await readJson(req);
      if (!Number.isInteger(tenantId) || !(await tenantName(tenantId))) return send(res, 400, { error: "unknown tenant" });
      const cookie = `sid=${tenantId}.${sign(String(tenantId))}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`;
      return send(res, 200, { ok: true }, { "set-cookie": cookie });
    }

    if (req.method === "POST" && req.url === "/api/logout") {
      return send(res, 200, { ok: true }, { "set-cookie": "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
    }

    if (req.method === "POST" && req.url === "/api/ask") {
      const tenantId = readSession(req);
      if (!tenantId) return send(res, 401, { error: "Please sign in" });
      const { question } = await readJson(req); // any tenantId in the body is simply ignored
      if (typeof question !== "string" || !question.trim() || question.length > 500) return send(res, 400, { error: "Question must be 1-500 characters" });

      const name = (await tenantName(tenantId))!;
      const started = Date.now();
      try {
        const result = await ask(question.trim(), { tenantId, tenantName: name, today: SEED_TODAY });
        return send(res, 200, { ...result, ms: Date.now() - started });
      } catch (err: any) {
        if (err?.status === 429) return send(res, 429, { error: "The free Gemini quota is busy. Wait a minute and try again." });
        throw err;
      }
    }

    send(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: "Something went wrong on the server" });
  }
}).listen(PORT, () => console.log(`Billing Copilot running at http://localhost:${PORT}`));
