// Decides whether an answer contains the facts that the expected tool call returned.
import { formatINR } from "../src/tools/common.js";
import type { EvalCase } from "./cases.js";

/** "₹1,01,726.50" -> ["101726.50", "101726.5"]; "₹999.00" -> ["999.00", "999"]. */
function moneyForms(inr: string): string[] {
  const plain = inr.replace(/[₹,\s]/g, "");
  const forms = [plain];
  if (plain.endsWith(".00")) forms.push(plain.slice(0, -3));
  else if (plain.endsWith("0")) forms.push(plain.slice(0, -1));
  return forms;
}
/**
 * The answer with every number that isn't a count taken out: dates, times, money, emails, attempt counts and
 * citations. Without this, "1 customer" would pass because of the 1 in "December 1".
 */
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const NOT_COUNTS = [
  /\[[^\]]*#[^\]]*\]/g, /\S+@\S+/g, /\d{4}-\d{2}-\d{2}/g, /(?:₹|rs\.?\s?|inr\s?)[\d,]+(?:\.\d+)?/gi,
  new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?`, "gi"), new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+\\d{4})?`, "gi"),
  /\b\d+\s+(?:\w+\s+)?(?:attempts?|days?|payments?\s+attempts?)\b/gi, /^\s*\d+[.)]\s/gm,
];
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export function hasCount(answer: string, n: number): boolean {
  const left = NOT_COUNTS.reduce((t, re) => t.replace(re, " "), answer);
  return new RegExp(`(?<![\\d.,-])(?:${n}${WORDS[n] ? `|${WORDS[n]}` : ""})(?![\\d-]|[.,]\\d)`, "i").test(left.replace(/\*/g, ""));
}
const normalizeAnswer = (s: string) => s.replace(/[₹,]/g, "").replace(/Rs\.?\s?/gi, "").toLowerCase();
const NONE = /\bno\b|\bnone\b|\bzero\b|\b0\b|there (are|were)n't|not any/i;

export type Fact = { kind: "text"; value: string } | { kind: "count"; value: string } | { kind: "money"; value: string } | { kind: "none" };
export const hasFact = (answer: string, f: Fact) => {
  const norm = normalizeAnswer(answer);
  if (f.kind === "none") return NONE.test(answer);
  if (f.kind === "count") return hasCount(answer, Number(f.value));
  if (f.kind === "text") return norm.includes(f.value.toLowerCase());
  return moneyForms(f.value).some((m) => norm.includes(m));
};

/** Facts the answer must contain. Outer list = alternatives (any one is enough); inner list = all required. */
export function factsFor(c: Pick<EvalCase, "facts" | "question">, tool: string, data: any): Fact[][] {
  const text = (value: string): Fact => ({ kind: "text", value });
  const money = (value: string): Fact => ({ kind: "money", value });
  const listOrCount = (total: number, names: string[]): Fact[][] => {
    if (total === 0) return [[{ kind: "none" }]];
    const count: Fact[] = [{ kind: "count", value: String(total) }];
    if (total > 6) return [count]; // a long list may be shortened, but the count must be right
    // "Who" and "which" must name everyone. "How many" may give just the number.
    return /how many/i.test(c.question) ? [count, names.map(text)] : [names.map(text)];
  };

  if (tool === "getFailedPayments") return listOrCount(data.count, data.customers.map((x: any) => x.name));
  if (tool === "getSubscriptionsByStatus") return listOrCount(data.total, data.subscriptions.map((x: any) => x.name));

  // getRevenueSummary
  const groups: any[] = data.groups;
  if (groups.length === 0) return [[{ kind: "none" }]];
  if (c.facts === "topPlan") {
    const top = [...groups].sort((a, b) => b.netPaise - a.netPaise)[0];
    return [[text(top.key)]];
  }
  if (c.facts === "refundTotal") {
    const refunded = groups.reduce((s, g) => s + g.refundedPaise, 0);
    return [[money(formatINR(refunded))]];
  }
  const gross = groups.reduce((s, g) => s + g.grossPaise, 0);
  return [
    [money(data.totalNet)], // total net
    [money(formatINR(gross))], // total gross ("collected" can fairly mean gross)
    groups.map((g) => money(g.net)), // or every group's net
  ];
}
