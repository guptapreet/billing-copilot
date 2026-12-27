// Applies db/migrations/*.sql in name order. Every file must be additive and safe to run twice
// (IF NOT EXISTS), so we don't need a table that tracks what already ran. Existing tables are never dropped.
import { readdirSync, readFileSync } from "node:fs";
import { pool } from "../src/db.js";

const dir = new URL("../db/migrations/", import.meta.url);
try {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await pool.query(readFileSync(new URL(file, dir), "utf8")); // several statements in one query run as one transaction
    console.log(`applied ${file}`);
  }
} finally {
  await pool.end();
}
