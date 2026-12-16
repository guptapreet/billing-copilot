import { z } from "zod";
import { pool } from "../db.js";
import { formatINR, isoDate, paise, type ToolContext } from "./common.js";

export const getSubscriptionsByStatusInput = z.strictObject({
  status: z.enum(["trialing", "active", "past_due", "canceled"]),
  endingBefore: isoDate
    .optional()
    .describe("YYYY-MM-DD. Trialing: trial ends before this date. Active/past_due: current period ends before it. Canceled: canceled before it."),
});

// Which date "endingBefore" means for each status. A fixed map, never text from the model.
const END_COLUMN = {
  trialing: "s.trial_ends_at",
  active: "s.current_period_end",
  past_due: "s.current_period_end",
  canceled: "s.canceled_at",
} as const;

export const getSubscriptionsByStatus = {
  name: "getSubscriptionsByStatus",
  description:
    "Subscriptions in one status (trialing, active, past_due, canceled), optionally only those ending before a date. " +
    "Returns the total count and up to 50 rows. Use for 'which trials end this week' or 'how many are past due'.",
  input: getSubscriptionsByStatusInput,

  async run(ctx: ToolContext, input: z.infer<typeof getSubscriptionsByStatusInput>) {
    const endCol = END_COLUMN[input.status];
    const endingBefore = input.endingBefore ? new Date(`${input.endingBefore}T00:00:00Z`).toISOString() : null;
    const { rows } = await pool.query(
      `SELECT c.name, c.email, pl.name AS plan, pl.amount_paise, s.status,
              ${endCol} AS ends_at,
              count(*) OVER ()::int AS total
         FROM subscriptions s
         JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
         JOIN plans pl    ON pl.id = s.plan_id    AND pl.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1
          AND s.status = $2
          AND ($3::timestamptz IS NULL OR ${endCol} < $3)
        ORDER BY ${endCol} ASC NULLS LAST, c.name
        LIMIT 50`,
      [ctx.tenantId, input.status, endingBefore],
    );
    return {
      total: rows[0]?.total ?? 0,
      shown: rows.length,
      subscriptions: rows.map((r) => ({
        name: r.name,
        email: r.email,
        plan: r.plan,
        price: formatINR(paise(r.amount_paise)),
        status: r.status,
        endsAt: r.ends_at ? r.ends_at.toISOString().slice(0, 10) : null,
      })),
    };
  },
};
