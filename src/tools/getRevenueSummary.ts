import { z } from "zod";
import { pool } from "../db.js";
import { dayRange, formatINR, isoDate, paise, type ToolContext } from "./common.js";

export const getRevenueSummaryInput = z.strictObject({
  from: isoDate.describe("Start date, inclusive, YYYY-MM-DD"),
  to: isoDate.describe("End date, inclusive, YYYY-MM-DD"),
  groupBy: z.enum(["plan", "method", "month"]),
});

// The model picks a key; the SQL for it comes from this fixed map, so nothing it writes reaches the query text.
const GROUP_SQL = {
  plan: "plan",
  method: "method",
  month: "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM')",
} as const;

export const getRevenueSummary = {
  name: "getRevenueSummary",
  description:
    "Collected revenue in a date range (by payment date), grouped by plan, payment method (card/upi) or month. " +
    "Gross = successful payments, refunded = refunds on those payments, net = gross - refunded. " +
    "Use for 'UPI vs card revenue last quarter' or 'revenue by month'.",
  input: getRevenueSummaryInput,

  async run(ctx: ToolContext, input: z.infer<typeof getRevenueSummaryInput>) {
    const { start, end } = dayRange(input.from, input.to);
    const { rows } = await pool.query(
      `WITH paid AS (
         SELECT p.id, p.amount_paise, p.method, p.created_at, pl.name AS plan
           FROM payments p
           JOIN invoices i      ON i.id = p.invoice_id      AND i.tenant_id = p.tenant_id
           JOIN subscriptions s ON s.id = i.subscription_id AND s.tenant_id = p.tenant_id
           JOIN plans pl        ON pl.id = s.plan_id        AND pl.tenant_id = p.tenant_id
          WHERE p.tenant_id = $1
            AND p.status IN ('succeeded', 'refunded')
            AND p.created_at >= $2 AND p.created_at < $3
       ), refunded AS (
         SELECT payment_id, sum(amount_paise) AS amount_paise
           FROM refunds WHERE tenant_id = $1 GROUP BY payment_id
       )
       SELECT ${GROUP_SQL[input.groupBy]} AS key,
              count(*)::int AS payments,
              sum(paid.amount_paise) AS gross,
              coalesce(sum(refunded.amount_paise), 0) AS refunded
         FROM paid LEFT JOIN refunded ON refunded.payment_id = paid.id
        GROUP BY 1
        ORDER BY 1`,
      [ctx.tenantId, start, end],
    );

    const groups = rows.map((r) => {
      const gross = paise(r.gross);
      const refunded = paise(r.refunded);
      return { key: r.key as string, payments: r.payments as number, grossPaise: gross, refundedPaise: refunded, netPaise: gross - refunded };
    });
    const totalNet = groups.reduce((sum, g) => sum + g.netPaise, 0);
    return {
      groupBy: input.groupBy,
      groups: groups.map((g) => ({ ...g, gross: formatINR(g.grossPaise), refunded: formatINR(g.refundedPaise), net: formatINR(g.netPaise) })),
      totalNetPaise: totalNet,
      totalNet: formatINR(totalNet),
    };
  },
};
