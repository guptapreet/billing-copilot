import { z } from "zod";
import { pool } from "../db.js";
import { dayRange, formatINR, isoDate, paise, type ToolContext } from "./common.js";

export const getFailedPaymentsInput = z.strictObject({
  from: isoDate.describe("Start date, inclusive, YYYY-MM-DD"),
  to: isoDate.describe("End date, inclusive, YYYY-MM-DD"),
  minFailures: z.int().min(1).max(10).default(1).describe("Only customers with at least this many failed attempts in the range"),
  method: z.enum(["card", "upi"]).optional().describe("Only this payment method"),
});

export const getFailedPayments = {
  name: "getFailedPayments",
  description:
    "Customers whose payment attempts failed in a date range, with how many attempts failed, the latest failure code and the amount. " +
    "Use for questions like 'who failed payment twice this month' or 'which UPI payments are failing'.",
  input: getFailedPaymentsInput,

  async run(ctx: ToolContext, input: z.infer<typeof getFailedPaymentsInput>) {
    const { start, end } = dayRange(input.from, input.to);
    // tenant_id is matched on every joined table, so a bad join can never pull in another tenant's rows.
    const { rows } = await pool.query(
      `SELECT c.id AS customer_id, c.name, c.email, p.method,
              count(*)::int AS failed_attempts,
              (array_agg(p.failure_code ORDER BY p.created_at DESC))[1] AS last_failure_code,
              max(p.created_at) AS last_failed_at,
              max(p.amount_paise) AS amount_paise
         FROM payments p
         JOIN invoices i      ON i.id = p.invoice_id      AND i.tenant_id = p.tenant_id
         JOIN subscriptions s ON s.id = i.subscription_id AND s.tenant_id = p.tenant_id
         JOIN customers c     ON c.id = s.customer_id     AND c.tenant_id = p.tenant_id
        WHERE p.tenant_id = $1
          AND p.status = 'failed'
          AND p.created_at >= $2 AND p.created_at < $3
          AND ($4::text IS NULL OR p.method = $4)
        GROUP BY c.id, c.name, c.email, p.method
       HAVING count(*) >= $5
        ORDER BY failed_attempts DESC, last_failed_at DESC
        LIMIT 50`,
      [ctx.tenantId, start, end, input.method ?? null, input.minFailures],
    );
    return {
      count: rows.length,
      customers: rows.map((r) => ({
        customerId: Number(r.customer_id),
        name: r.name,
        email: r.email,
        method: r.method,
        failedAttempts: r.failed_attempts,
        lastFailureCode: r.last_failure_code,
        lastFailedAt: r.last_failed_at.toISOString().slice(0, 10),
        amount: formatINR(paise(r.amount_paise)),
      })),
    };
  },
};
