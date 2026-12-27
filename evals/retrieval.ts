// Search-only eval: no chat model, just embeddings and SQL, so it is fast enough to run after every search change.
// It compares vector, full-text and hybrid ranking, and shows the similarity scores behind MIN_SIMILARITY.
// Usage: npm run eval:retrieval            (dev questions)
//        npm run eval:retrieval -- --all   (adds the held-out ones; only once settings are final)
import { pool } from "../src/db.js";
import { fuse, MIN_SIMILARITY, searchBoth } from "../src/docs/search.js";

interface Query {
  q: string;
  /** Any of these counts as a hit. Empty = nothing in the docs answers it. */
  want: string[];
  heldOut?: boolean;
}

const queries: Query[] = [
  { q: "how is a mid-month upgrade charged", want: ["proration#upgrades", "proration#how-proration-is-calculated", "plan-changes#upgrading"] },
  { q: "do customers get money back when they move to a cheaper plan", want: ["proration#downgrades", "plan-changes#downgrading"] },
  { q: "can someone try the product without entering a card", want: ["trials#payment-method-during-a-trial"] },
  { q: "same person signing up for a second free trial", want: ["trials#repeat-trials"] },
  { q: "what does past_due mean", want: ["failed-payment-retries#past-due-status"] },
  { q: "upi_timeout", want: ["failure-codes#upi-timeout"] },
  { q: "insufficient_funds what next", want: ["failure-codes#insufficient-funds"] },
  { q: "customer was billed twice", want: ["refunds#duplicate-charges"] },
  { q: "can we send the refund to another bank account", want: ["refunds#where-the-money-goes"] },
  { q: "how do I get a PDF receipt", want: ["invoices#getting-a-copy"] },
  { q: "do you store card details", want: ["upi-vs-card#saved-cards"] },
  { q: "come back after leaving, is my data kept", want: ["cancellation#coming-back-after-canceling"] },
  { q: "price of a negotiated contract when list prices go up", want: ["custom-contracts#pricing"] },
  { q: "how do I reset my password", want: [] },
  { q: "do we accept PayPal", want: [] },
  { q: "what are the office opening hours", want: [] },
  { q: "student discount percentage", want: [] },

  { q: "dunning process timing", want: ["failed-payment-retries#retry-schedule"], heldOut: true },
  { q: "expired_card", want: ["failure-codes#expired-card"], heldOut: true },
  { q: "will the customer be warned before a UPI debit", want: ["upi-vs-card#notice-before-a-upi-charge"], heldOut: true },
  { q: "move to annual billing", want: ["plan-changes#changing-from-monthly-to-yearly"], heldOut: true },
  { q: "does quitting wipe out what they owe", want: ["cancellation#unpaid-invoices-after-canceling"], heldOut: true },
  { q: "net terms for enterprise invoices", want: ["custom-contracts#payment-terms"], heldOut: true },
  { q: "changed company address on old invoices", want: ["invoices#changing-the-billing-name-or-address"], heldOut: true },
  { q: "which countries can we sell to", want: [], heldOut: true },
  { q: "how do I add a teammate to my account", want: [], heldOut: true },
];

const all = process.argv.includes("--all");
const rank = (ids: string[], want: string[]) => ids.findIndex((id) => want.includes(id)) + 1; // 0 = not found
const rows: { heldOut: boolean; want: boolean; vector: number; text: number; hybrid: number; returned: number }[] = [];

for (const { q, want, heldOut = false } of queries.filter((x) => all || !x.heldOut)) {
  const both = await searchBoth(q);
  const hybrid = fuse(both);
  const ids = (hits: { id: string }[]) => hits.slice(0, 4).map((h) => h.id);
  const row = { heldOut, want: want.length > 0, vector: rank(ids(both.vector), want), text: rank(ids(both.text), want), hybrid: rank(ids(hybrid), want), returned: hybrid.length };
  rows.push(row);
  const right = both.vector.find((h) => want.includes(h.id));
  console.log(
    `${heldOut ? "held-out" : "dev     "} ${want.length ? `rank v${row.vector} t${row.text} h${row.hybrid}` : `no answer, returned ${hybrid.length}`}` +
      `  top sim ${both.vector[0].similarity.toFixed(3)}${want.length ? `, right section ${right?.similarity.toFixed(3) ?? "-"}` : ""}  ${q}`,
  );
}
await pool.end();

for (const group of all ? [false, true] : [false]) {
  const answerable = rows.filter((r) => r.heldOut === group && r.want);
  const none = rows.filter((r) => r.heldOut === group && !r.want);
  console.log(`\n${group ? "Held-out" : "Dev"}: ${answerable.length} answerable, ${none.length} not (floor ${MIN_SIMILARITY})`);
  for (const key of ["vector", "text", "hybrid"] as const) {
    const hit = (n: number) => answerable.filter((r) => r[key] > 0 && r[key] <= n).length;
    const mrr = answerable.reduce((s, r) => s + (r[key] ? 1 / r[key] : 0), 0) / answerable.length;
    console.log(`  ${key.padEnd(7)} hit@1 ${hit(1)}/${answerable.length}  hit@4 ${hit(4)}/${answerable.length}  MRR ${mrr.toFixed(2)}`);
  }
  console.log(`  unanswerable with nothing returned: ${none.filter((r) => r.returned === 0).length}/${none.length}`);
}
