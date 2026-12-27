// The server's own database queries. Billing data is only read through the tools.
import { pool } from "./db.js";

export interface Tenant {
  id: number;
  name: string;
}
export interface Store {
  tenants(): Promise<Tenant[]>;
  /** What is missing before questions can work. An empty list means ready. */
  problems(): Promise<string[]>;
  /** Counts one model call for today. Returns false once the daily cap is reached. */
  takeModelCall(cap: number): Promise<boolean>;
}

export const store: Store = {
  async tenants() {
    const { rows } = await pool.query("SELECT id, name FROM tenants ORDER BY id");
    return rows.map((r) => ({ id: Number(r.id), name: r.name }));
  },

  async problems() {
    const { rows } = await pool.query("SELECT to_regclass('tenants') AS tenants, to_regclass('doc_chunks') AS docs, to_regclass('model_usage') AS usage");
    const problems: string[] = [];
    if (!rows[0].tenants) problems.push("billing tables missing: run db:reset on an empty database");
    if (!rows[0].docs || !rows[0].usage) problems.push("migrations missing: run db:migrate");
    else if (!(await pool.query("SELECT 1 FROM doc_chunks LIMIT 1")).rowCount) problems.push("docs not indexed: run docs:index");
    return problems;
  },

  async takeModelCall(cap) {
    // One statement, so two requests at the same moment can't both take the last call.
    // Google resets daily quotas at midnight Pacific time, so our day is the Pacific day.
    const { rowCount } = await pool.query(
      `INSERT INTO model_usage (day, calls) VALUES ((now() AT TIME ZONE 'America/Los_Angeles')::date, 1)
       ON CONFLICT (day) DO UPDATE SET calls = model_usage.calls + 1 WHERE model_usage.calls < $1`,
      [cap],
    );
    return rowCount === 1;
  },
};
