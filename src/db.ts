import "dotenv/config";
import pg from "pg";
import { describeError, log } from "./log.js";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing. Add it to 01-billing-copilot/.env");
}

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  connectionTimeoutMillis: 10_000, // long enough for Neon to wake up after it has gone to sleep
  query_timeout: 10_000, // client-side, because Neon's pooled connections don't accept statement_timeout at connect
});

// Neon closes idle connections. pg reports that as an 'error' event, and without a listener Node would crash.
// The pool has already dropped the connection and opens a new one when needed.
pool.on("error", (err) => log("error", "db_idle_connection_lost", describeError(err)));
