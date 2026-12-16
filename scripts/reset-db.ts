// Drops and recreates the schema, then loads fake seed data.
// The data is deterministic (fixed random seed + fixed "today"), so eval answers never drift.
import { readFileSync } from "node:fs";
import { pool } from "../src/db.js";
import { SEED_TODAY } from "../src/seedDate.js";
const DAY = 86_400_000;

// Small seeded PRNG (mulberry32): same seed -> same data every run.
let state = 20261213;
function rand(): number {
  state |= 0;
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const addMonths = (d: Date, n: number) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x;
};

const TENANTS = [
  { name: "FitClub Gyms", plans: [["Basic", 99900], ["Pro", 199900]], custom: 499900 },
  { name: "Brightpath Tutors", plans: [["Starter", 149900], ["Plus", 299900]], custom: 650000 },
  { name: "CloudDesk SaaS", plans: [["Team", 249900], ["Business", 599900]], custom: 1500000 },
  { name: "GreenLeaf Meals", plans: [["Weekly box", 79900], ["Family box", 159900]], custom: 349900 },
] as const;

const FIRST = ["Aarav", "Diya", "Kabir", "Ananya", "Rohan", "Isha", "Vihaan", "Meera", "Arjun", "Saanvi", "Karan", "Tara", "Nikhil", "Pooja", "Dev", "Riya"];
const LAST = ["Sharma", "Verma", "Iyer", "Khan", "Patel", "Reddy", "Singh", "Das", "Nair", "Gupta", "Mehta", "Bose"];
const FAIL_CODES = {
  card: ["card_declined", "insufficient_funds", "expired_card"],
  upi: ["upi_timeout", "upi_declined_by_bank", "upi_mandate_revoked"],
} as const;

type Row = Record<string, unknown>;
const rows: Record<string, Row[]> = { tenants: [], plans: [], customers: [], subscriptions: [], invoices: [], payments: [], refunds: [] };
const ids = { plan: 0, customer: 0, sub: 0, invoice: 0, payment: 0, refund: 0 };

TENANTS.forEach((t, ti) => {
  const tenantId = ti + 1;
  rows.tenants.push({ id: tenantId, name: t.name });

  const planRows = t.plans.map(([name, amount]) => ({ id: ++ids.plan, tenant_id: tenantId, name, interval: "month", amount_paise: amount, currency: "INR", is_custom: false }));
  const customPlan = { id: ++ids.plan, tenant_id: tenantId, name: "Custom contract", interval: "month", amount_paise: t.custom, currency: "INR", is_custom: true };
  rows.plans.push(...planRows, customPlan);

  for (let c = 0; c < 25; c++) {
    const customerId = ++ids.customer;
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    const createdAt = addDays(new Date("2026-05-01T00:00:00Z"), Math.floor(rand() * 223)); // up to 2026-12-10
    rows.customers.push({ id: customerId, tenant_id: tenantId, name, email: `${name.toLowerCase().replace(" ", ".")}.${customerId}@example.com`, created_at: createdAt });

    const plan = rand() < 0.1 ? customPlan : pick(planRows);
    const method: "card" | "upi" = rand() < 0.55 ? "upi" : "card";
    const daysOld = (SEED_TODAY.getTime() - createdAt.getTime()) / DAY;

    let status: string;
    if (daysOld < 14) status = "trialing";
    else {
      const r = rand();
      status = r < 0.7 ? "active" : r < 0.82 ? "past_due" : "canceled";
    }

    const billingStart = addDays(createdAt, 14); // 14-day trial, then monthly billing
    const canceledAt = status === "canceled" ? addDays(billingStart, Math.floor(rand() * Math.max(1, daysOld - 14))) : null;
    const lastDay = canceledAt ?? SEED_TODAY;

    // Monthly periods from billingStart until today (or cancel date).
    const periods: Date[] = [];
    for (let p = billingStart; p <= lastDay; p = addMonths(p, 1)) periods.push(p);

    const subId = ++ids.sub;
    rows.subscriptions.push({
      id: subId, tenant_id: tenantId, customer_id: customerId, plan_id: plan.id, status,
      trial_ends_at: billingStart,
      current_period_end: status === "trialing" ? billingStart : status === "canceled" ? null : addMonths(periods[periods.length - 1] ?? billingStart, 1),
      canceled_at: canceledAt,
    });

    periods.forEach((dueAt, pi) => {
      const invoiceId = ++ids.invoice;
      const isLatest = pi === periods.length - 1;
      const mustFail = status === "past_due" && isLatest; // past_due = latest invoice never got paid
      let paidAt: Date | null = null;

      for (let attempt = 1; attempt <= 3; attempt++) {
        const at = addDays(dueAt, (attempt - 1) * 2);
        if (at > SEED_TODAY) break;
        const failRate = method === "upi" ? 0.18 : 0.12;
        const fails = mustFail || (attempt < 3 && rand() < failRate);
        const paymentId = ++ids.payment;
        rows.payments.push({
          id: paymentId, tenant_id: tenantId, invoice_id: invoiceId, method,
          status: fails ? "failed" : "succeeded", amount_paise: plan.amount_paise,
          failure_code: fails ? pick([...FAIL_CODES[method]]) : null, attempt_no: attempt, created_at: at,
        });
        if (!fails) {
          paidAt = at;
          if (rand() < 0.04) {
            const full = rand() < 0.5;
            rows.refunds.push({
              id: ++ids.refund, tenant_id: tenantId, payment_id: paymentId,
              amount_paise: full ? plan.amount_paise : Math.round(plan.amount_paise / 2),
              reason: pick(["duplicate charge", "service issue", "customer request"]), created_at: addDays(at, 3),
            });
            if (full) rows.payments[rows.payments.length - 1].status = "refunded";
          }
          break;
        }
      }
      rows.invoices.push({ id: invoiceId, tenant_id: tenantId, subscription_id: subId, amount_paise: plan.amount_paise, status: paidAt ? "paid" : "open", due_at: dueAt, paid_at: paidAt });
    });
  }
});

// Invoices must exist before payments reference them, so insert in FK order.
const ORDER = ["tenants", "plans", "customers", "subscriptions", "invoices", "payments", "refunds"];

const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  for (const table of ORDER) {
    // One round trip per table: send rows as JSON and let Postgres expand them.
    await client.query(`INSERT INTO ${table} SELECT * FROM json_populate_recordset(NULL::${table}, $1::json)`, [JSON.stringify(rows[table])]);
  }
  await client.query("COMMIT");
  for (const table of ORDER) console.log(`${table.padEnd(14)} ${rows[table].length}`);
} catch (err) {
  await client.query("ROLLBACK");
  throw err;
} finally {
  client.release();
  await pool.end();
}
