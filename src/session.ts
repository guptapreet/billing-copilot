// The session is a signed cookie: "tenantId.sessionId.expiresAt.signature". Nothing is stored on the server.
// It is readable but not editable: changing the tenant or the expiry breaks the signature.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export interface Session {
  tenantId: number;
  /** Random per sign-in. Used as the key for per-session rate limits. */
  id: string;
}

const MAX_AGE_SECONDS = 8 * 60 * 60;

const sign = (value: string, secret: string) => createHmac("sha256", secret).update(value).digest("base64url");

// HttpOnly: page scripts can't read it. SameSite=Strict: other sites can't make requests with it.
// Secure: only sent over HTTPS. Left off on a laptop, where the server is plain http.
const attributes = (maxAge: number, secure: boolean) => `HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

export function sessionCookie(tenantId: number, secret: string, secure: boolean, now = Date.now()): string {
  const value = `${tenantId}.${randomUUID()}.${now + MAX_AGE_SECONDS * 1000}`;
  return `sid=${value}.${sign(value, secret)}; ${attributes(MAX_AGE_SECONDS, secure)}`;
}

export const clearedCookie = (secure: boolean) => `sid=; ${attributes(0, secure)}`;

export function readSession(cookieHeader: string | undefined, secret: string, now = Date.now()): Session | null {
  const raw = /(?:^|;\s*)sid=([^;]+)/.exec(cookieHeader ?? "")?.[1] ?? "";
  const cut = raw.lastIndexOf(".");
  if (cut < 0) return null;
  const value = raw.slice(0, cut);
  const expected = Buffer.from(sign(value, secret));
  const given = Buffer.from(raw.slice(cut + 1));
  // Constant-time compare, so the signature can't be guessed byte by byte from response timing.
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  // The signature is ours, so the three parts have the shape we wrote.
  const [tenantId, id, expiresAt] = value.split(".");
  return Number(expiresAt) > now ? { tenantId: Number(tenantId), id } : null;
}
