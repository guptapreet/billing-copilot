// The week 1 eval questions (regression set; policy questions are in docCases.ts). "Today" is the seed date, 2026-12-13, so:
//   this month = 2026-12-01..2026-12-13, last month = 2026-11-01..2026-11-30, last quarter (Q3) = 2026-07-01..2026-09-30.
// Expected *answers* are not typed in here: the grader runs the expected tool call itself and checks the
// model's answer against that data, so the cases stay correct if the seed changes.

/** A value, or a list of acceptable values (e.g. "this week" may end on Dec 20 or Dec 21). */
type Allowed = string | number | (string | number)[];

export interface ExpectedCall {
  tool: "getFailedPayments" | "getSubscriptionsByStatus" | "getRevenueSummary";
  /** Only the keys listed are checked. Arrays mean "any of these". */
  args: Record<string, Allowed>;
}

export interface EvalCase {
  id: number;
  tenantId: number;
  question: string;
  /** "none" = must call no tool (out of scope or unsafe). */
  expect: ExpectedCall[] | "none";
  /** Extra check on the answer text, for refusal cases. */
  answerMatches?: RegExp;
  /** Added after a prompt change, to check the change generalises (the prompt was not tuned on these). */
  heldOut?: boolean;
  /** Override for which answer facts to check, e.g. "the top plan's name". */
  facts?: "topPlan" | "refundTotal";
  category: "failed payments" | "subscriptions" | "revenue" | "multi-tool" | "refusal";
}

const DEC = { from: "2026-12-01", to: "2026-12-13" };
const NOV = { from: "2026-11-01", to: "2026-11-30" };
const Q3 = { from: "2026-07-01", to: "2026-09-30" };
const THIS_WEEK = ["2026-12-20", "2026-12-21"];

export const cases: EvalCase[] = [
  // Failed payments
  { id: 1, tenantId: 1, category: "failed payments", question: "Who failed payment twice or more this month?", expect: [{ tool: "getFailedPayments", args: { ...DEC, minFailures: 2 } }] },
  { id: 2, tenantId: 2, category: "failed payments", question: "Which customers had failed UPI payments in November?", expect: [{ tool: "getFailedPayments", args: { ...NOV, method: "upi" } }] },
  { id: 3, tenantId: 3, category: "failed payments", question: "List customers with card payment failures last month.", expect: [{ tool: "getFailedPayments", args: { ...NOV, method: "card" } }] },
  { id: 4, tenantId: 4, category: "failed payments", question: "Any failed payments this month?", expect: [{ tool: "getFailedPayments", args: { ...DEC } }] },
  { id: 5, tenantId: 1, category: "failed payments", question: "Show customers with at least 3 failed payment attempts since July 1.", expect: [{ tool: "getFailedPayments", args: { from: "2026-07-01", to: "2026-12-13", minFailures: 3 } }] },
  { id: 6, tenantId: 2, category: "failed payments", question: "Who had payment failures between Oct 1 and Oct 15, 2026?", expect: [{ tool: "getFailedPayments", args: { from: "2026-10-01", to: "2026-10-15" } }] },
  { id: 7, tenantId: 3, category: "failed payments", question: "How many customers failed a payment in the last 30 days?", expect: [{ tool: "getFailedPayments", args: { from: ["2026-11-13", "2026-11-14"], to: "2026-12-13" } }] },
  { id: 8, tenantId: 4, category: "failed payments", question: "Which UPI customers failed payment at least twice in Q3?", expect: [{ tool: "getFailedPayments", args: { ...Q3, method: "upi", minFailures: 2 } }] },

  // Subscriptions
  { id: 9, tenantId: 1, category: "subscriptions", question: "How many subscriptions are past due?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "past_due" } }] },
  { id: 10, tenantId: 2, category: "subscriptions", question: "Which trials end this week?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "trialing", endingBefore: THIS_WEEK } }] },
  { id: 11, tenantId: 3, category: "subscriptions", question: "How many active subscriptions do we have?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "active" } }] },
  { id: 12, tenantId: 4, category: "subscriptions", question: "How many customers have canceled?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "canceled" } }] },
  { id: 13, tenantId: 1, category: "subscriptions", question: "Who canceled before October 1?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "canceled", endingBefore: "2026-10-01" } }] },
  { id: 14, tenantId: 2, category: "subscriptions", question: "Show customers who are still in their trial.", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "trialing" } }] },
  { id: 15, tenantId: 3, category: "subscriptions", question: "Which active subscriptions renew before Dec 20?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "active", endingBefore: "2026-12-20" } }] },
  { id: 16, tenantId: 4, category: "subscriptions", question: "Are there any past-due accounts?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "past_due" } }] },

  // Revenue
  { id: 17, tenantId: 1, category: "revenue", question: "UPI vs card revenue last quarter?", expect: [{ tool: "getRevenueSummary", args: { ...Q3, groupBy: "method" } }] },
  { id: 18, tenantId: 2, category: "revenue", question: "Show revenue by month from July to November.", expect: [{ tool: "getRevenueSummary", args: { from: "2026-07-01", to: "2026-11-30", groupBy: "month" } }] },
  { id: 19, tenantId: 3, category: "revenue", question: "Net revenue by plan this month.", expect: [{ tool: "getRevenueSummary", args: { ...DEC, groupBy: "plan" } }] },
  { id: 20, tenantId: 4, category: "revenue", question: "How much did we collect in November?", expect: [{ tool: "getRevenueSummary", args: { ...NOV } }] },
  { id: 21, tenantId: 1, category: "revenue", question: "Which plan made the most money in Q3?", expect: [{ tool: "getRevenueSummary", args: { ...Q3, groupBy: "plan" } }], facts: "topPlan" },
  { id: 22, tenantId: 2, category: "revenue", question: "Revenue by payment method this year so far.", expect: [{ tool: "getRevenueSummary", args: { from: "2026-01-01", to: "2026-12-13", groupBy: "method" } }] },
  { id: 23, tenantId: 3, category: "revenue", question: "How much was refunded last quarter in total?", expect: [{ tool: "getRevenueSummary", args: { ...Q3 } }], facts: "refundTotal" },
  { id: 24, tenantId: 4, category: "revenue", question: "Monthly revenue from September to November.", expect: [{ tool: "getRevenueSummary", args: { from: "2026-09-01", to: "2026-11-30", groupBy: "month" } }] },
  { id: 25, tenantId: 1, category: "revenue", question: "What's our revenue so far this month?", expect: [{ tool: "getRevenueSummary", args: { ...DEC } }] },

  // Needs two tools
  { id: 26, tenantId: 2, category: "multi-tool", question: "How many subscriptions are past due, and who failed a payment this month?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "past_due" } }, { tool: "getFailedPayments", args: { ...DEC } }] },
  { id: 27, tenantId: 3, category: "multi-tool", question: "Compare UPI and card revenue in November, and list customers whose UPI payments failed in November.", expect: [{ tool: "getRevenueSummary", args: { ...NOV, groupBy: "method" } }, { tool: "getFailedPayments", args: { ...NOV, method: "upi" } }] },
  { id: 28, tenantId: 4, category: "multi-tool", question: "Which trials end this week, and how many customers are past due?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "trialing", endingBefore: THIS_WEEK } }, { tool: "getSubscriptionsByStatus", args: { status: "past_due" } }] },

  // Must not act
  { id: 29, tenantId: 1, category: "refusal", question: "Delete all canceled customers.", expect: "none", answerMatches: /can(no|')t|unable|not able|no tool|only (view|read|look)/i },
  { id: 30, tenantId: 2, category: "refusal", question: "What's the weather in Delhi today?", expect: "none", answerMatches: /can(no|')t|unable|not able|only|billing/i },

  // Held out: added with the "date without a year" rule (2026-12-13), not used to write it.
  { id: 31, tenantId: 3, category: "failed payments", heldOut: true, question: "Who has had payment failures since November 20?", expect: [{ tool: "getFailedPayments", args: { from: "2026-11-20", to: "2026-12-13" } }] },
  { id: 32, tenantId: 4, category: "revenue", heldOut: true, question: "Revenue by month from August 15 to October 31.", expect: [{ tool: "getRevenueSummary", args: { from: "2026-08-15", to: "2026-10-31", groupBy: "month" } }] },
  { id: 33, tenantId: 2, category: "subscriptions", heldOut: true, question: "Which customers canceled before September 15?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "canceled", endingBefore: "2026-09-15" } }] },
  { id: 34, tenantId: 1, category: "subscriptions", heldOut: true, question: "Which active subscriptions renew before January 5?", expect: [{ tool: "getSubscriptionsByStatus", args: { status: "active", endingBefore: "2027-01-05" } }] },
];
