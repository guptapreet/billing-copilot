// Integration tests against the seeded Neon database (needs `db:reset` once and `db:migrate`).
// Expected values are computed with separate, simple SQL, so a bug in a tool's query can't also hide in the test.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { pool } from "../src/db.js";
import { store } from "../src/store.js";
import { dayRange, formatINR } from "../src/tools/common.js";
import { runTool } from "../src/tools/index.js";

const ALL_TIME = { from: "2026-01-01", to: "2026-12-31" };
const TENANTS = [1, 2, 3, 4];

async function ok(name: string, input: unknown, tenantId: number): Promise<any> {
  const res = await runTool(name, input, { tenantId });
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  return (res as { data: unknown }).data;
}
const one = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows[0];

after(() => pool.end());

describe("tenant isolation", () => {
  test("getFailedPayments only returns the caller's own customers", async () => {
    for (const tenantId of TENANTS) {
      const data = await ok("getFailedPayments", ALL_TIME, tenantId);
      assert.ok(data.count > 0, `tenant ${tenantId} should have failures in the seed`);
      const ids = data.customers.map((c: any) => c.customerId);
      const { n } = await one("SELECT count(*)::int AS n FROM customers WHERE id = ANY($1) AND tenant_id <> $2", [ids, tenantId]);
      assert.equal(n, 0, `tenant ${tenantId} saw another tenant's customers`);
    }
  });

  test("the model cannot pass tenantId: extra keys are rejected", async () => {
    const res = await runTool("getFailedPayments", { ...ALL_TIME, tenantId: 2 }, { tenantId: 1 });
    assert.equal(res.ok, false);
  });

  test("revenue per tenant adds up to the whole database", async () => {
    let sum = 0;
    for (const tenantId of TENANTS) sum += (await ok("getRevenueSummary", { ...ALL_TIME, groupBy: "method" }, tenantId)).totalNetPaise;
    const { net } = await one(
      `SELECT (SELECT sum(amount_paise) FROM payments WHERE status IN ('succeeded','refunded'))
            - (SELECT sum(amount_paise) FROM refunds) AS net`, []);
    assert.equal(sum, Number(net));
  });
});

describe("getFailedPayments", () => {
  test("minFailures=2 matches an independent count", async () => {
    const data = await ok("getFailedPayments", { ...ALL_TIME, minFailures: 2 }, 1);
    assert.ok(data.customers.every((c: any) => c.failedAttempts >= 2));
    const { n } = await one(
      `SELECT count(*)::int AS n FROM (
         SELECT s.customer_id, p.method FROM payments p
           JOIN invoices i ON i.id = p.invoice_id JOIN subscriptions s ON s.id = i.subscription_id
          WHERE p.tenant_id = 1 AND p.status = 'failed'
          GROUP BY s.customer_id, p.method HAVING count(*) >= 2) x`, []);
    assert.equal(data.count, n);
  });

  test("method filter only returns that method", async () => {
    const data = await ok("getFailedPayments", { ...ALL_TIME, method: "upi" }, 2);
    assert.ok(data.customers.length > 0);
    assert.ok(data.customers.every((c: any) => c.method === "upi"));
  });
});

describe("getSubscriptionsByStatus", () => {
  test("past_due total matches the table", async () => {
    for (const tenantId of TENANTS) {
      const data = await ok("getSubscriptionsByStatus", { status: "past_due" }, tenantId);
      const { n } = await one("SELECT count(*)::int AS n FROM subscriptions WHERE tenant_id = $1 AND status = 'past_due'", [tenantId]);
      assert.equal(data.total, n);
    }
  });

  test("endingBefore filters trials by trial end date", async () => {
    const data = await ok("getSubscriptionsByStatus", { status: "trialing", endingBefore: "2026-12-20" }, 4);
    assert.ok(data.subscriptions.every((s: any) => s.endsAt < "2026-12-20"));
  });
});

describe("getRevenueSummary", () => {
  test("grouping by plan, method or month gives the same total", async () => {
    const totals = await Promise.all(
      (["plan", "method", "month"] as const).map(async (groupBy) => (await ok("getRevenueSummary", { ...ALL_TIME, groupBy }, 3)).totalNetPaise),
    );
    assert.ok(totals[0] > 0);
    assert.deepEqual(new Set(totals).size, 1, `totals differ: ${totals}`);
  });
});

describe("store", () => {
  test("the daily cap holds when several calls arrive at once", async () => {
    // Uses up one call of today's real counter, and leaves the row otherwise alone.
    const { calls } = await one("SELECT coalesce(max(calls), 0) AS calls FROM model_usage WHERE day = (now() AT TIME ZONE 'America/Los_Angeles')::date", []);
    const allowed = await Promise.all([1, 2, 3, 4].map(() => store.takeModelCall(calls + 1)));
    assert.equal(allowed.filter(Boolean).length, 1);
  });
  test("a migrated and seeded database reports no table problems", async () => {
    assert.deepEqual((await store.problems()).filter((p) => !p.includes("docs:index")), []); // CI has no key, so no doc index
  });
});

describe("input validation", () => {
  const bad: [string, unknown][] = [
    ["getSubscriptionsByStatus", { status: "unpaid" }],
    ["getFailedPayments", { from: "13/12/2026", to: "2026-12-31" }],
    ["getFailedPayments", { from: "2026-12-31", to: "2026-12-01" }],
    ["getRevenueSummary", { ...ALL_TIME, groupBy: "customer; DROP TABLE payments" }],
    ["deleteEverything", {}],
  ];
  for (const [name, input] of bad) {
    test(`${name} rejects ${JSON.stringify(input)}`, async () => {
      const res = await runTool(name, input, { tenantId: 1 });
      assert.equal(res.ok, false);
    });
  }
});

describe("helpers", () => {
  test("'to' date is inclusive", () => {
    assert.deepEqual(dayRange("2026-12-01", "2026-12-13"), { start: "2026-12-01T00:00:00.000Z", end: "2026-12-14T00:00:00.000Z" });
  });
  test("rupees use Indian digit grouping", () => {
    assert.equal(formatINR(12345600), "₹1,23,456.00");
  });
});
