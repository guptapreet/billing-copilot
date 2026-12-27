// Small helpers around Node's http module: errors, JSON bodies, security headers, visitor IP.
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { z } from "zod";

/** An error we chose to show the user. Anything else becomes a plain 500 that reveals nothing. */
export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterSeconds?: number) {
    super(message);
  }
}

const MAX_BODY_BYTES = 8_000; // a 500-character question fits easily, in any language

/** Reads a JSON body and checks it against a schema. Every failure is a clean 4xx. */
export async function readJson<T>(req: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
  // A form on another site can't send this content type without a CORS check, which we never allow.
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "not_json", "Send the request body as application/json");

  const chunks: Buffer[] = [];
  let size = 0;
  // destroyOnReturn: false keeps the connection open when we stop early, so the 413 reply can still be sent.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "too_large", "The request is too large");
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8")); // joined first: a character can be split across two chunks
  } catch {
    throw new HttpError(400, "bad_json", "The request body is not valid JSON");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, "bad_input", parsed.error.issues[0].message);
  return parsed.data;
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export function setSecurityHeaders(res: ServerResponse, production: boolean) {
  // Only our own script and stylesheet may run, so even if model output became HTML, a script in it would not.
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  if (production) res.setHeader("strict-transport-security", "max-age=31536000"); // browsers remember to use HTTPS
}

/**
 * The visitor's IP, for rate limits. Behind a host's proxy the socket address is the proxy, so the real one comes in a
 * header. Only a header the host overwrites can be trusted: visitors can send any X-Forwarded-For they like.
 * Without one we use the socket address. Behind a proxy everyone then shares one limit: too strict, but never open.
 */
export function clientIp(req: IncomingMessage, trustedHeader?: string): string {
  const value = trustedHeader ? req.headers[trustedHeader] : undefined;
  return typeof value === "string" && isIP(value) ? value : (req.socket.remoteAddress ?? "unknown");
}
