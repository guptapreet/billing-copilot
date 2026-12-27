// Reads and checks all server settings once, at start. A wrong setting stops the server with a clear message
// instead of failing later on a user's request. Messages name the setting and never print its value.
import { randomBytes } from "node:crypto";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.string().optional(),
  PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  HOST: z.string().optional(),
  SESSION_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
  // Name of a header that YOUR HOST always overwrites with the visitor's IP, e.g. "cf-connecting-ip". See clientIp() in http.ts.
  CLIENT_IP_HEADER: z.string().regex(/^[a-z0-9-]+$/i, "must be a header name").optional(),
  DAILY_MODEL_CALLS: z.coerce.number().int().min(1).default(200),
});

export interface Config {
  production: boolean;
  port: number;
  host: string;
  sessionSecret: string;
  clientIpHeader?: string;
  dailyModelCalls: number;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) throw new Error(`Bad settings: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const e = parsed.data;
  const production = e.NODE_ENV === "production";
  const missing = [...(production ? ["SESSION_SECRET"] : []), "GEMINI_API_KEY", "DATABASE_URL"].filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(", ")}`);

  return {
    production,
    port: e.PORT,
    // On a laptop only this machine can connect. A host forwards traffic from outside, so there we listen on every interface.
    host: e.HOST ?? (production ? "0.0.0.0" : "127.0.0.1"),
    // A random secret is fine on a laptop: a restart just signs you out.
    sessionSecret: e.SESSION_SECRET ?? randomBytes(32).toString("hex"),
    clientIpHeader: e.CLIENT_IP_HEADER?.toLowerCase(),
    dailyModelCalls: e.DAILY_MODEL_CALLS,
  };
}
