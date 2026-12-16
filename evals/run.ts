// Runs every eval case through the real agent and grades three things separately:
//   tool    - did it call the right tool(s)? (or no tool, for refusals)
//   args    - did it fill the key arguments right (dates, status, method, groupBy)?
//   answer  - does the final answer contain the facts from the expected tool result?
// Usage: npm run eval            (all cases)
//        npm run eval -- 3 17    (only these ids)
import { mkdirSync, writeFileSync } from "node:fs";
import { ask } from "../src/agent.js";
import { pool } from "../src/db.js";
import { GEMINI_MODEL } from "../src/llm.js";
import { SEED_TODAY } from "../src/seedDate.js";
import { formatINR } from "../src/tools/common.js";
import { runTool, tools } from "../src/tools/index.js";
import { cases, type EvalCase, type ExpectedCall } from "./cases.js";

const GAP_MS = 8_000; // free tier allows only a few requests per minute
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- grading helpers ----------

const pickFirst = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const allows = (expected: unknown, actual: unknown) => (Array.isArray(expected) ? expected.includes(actual) : expected === actual);

/** Parse the model's args with the tool's own schema, so defaults (minFailures = 1) are applied before comparing. */
function normalizeArgs(toolName: string, args: unknown): Record<string, unknown> | null {
  const tool = tools.find((t) => t.name === toolName);
  const parsed = tool?.input.safeParse(args);
  return parsed?.success ? (parsed.data as Record<string, unknown>) : null;
}

function argsMatch(exp: ExpectedCall, actualArgs: unknown): boolean {
  const a = normalizeArgs(exp.tool, actualArgs);
  if (!a) return false;
  return Object.entries(exp.args).every(([k, v]) => allows(v, a[k] ?? (k === "minFailures" ? 1 : undefined)));
}

/** "₹1,01,726.50" -> ["101726.50", "101726.5"]; "₹999.00" -> ["999.00", "999"]. */
function moneyForms(inr: string): string[] {
  const plain = inr.replace(/[₹,\s]/g, "");
  const forms = [plain];
  if (plain.endsWith(".00")) forms.push(plain.slice(0, -3));
  else if (plain.endsWith("0")) forms.push(plain.slice(0, -1));
  return forms;
}
const normalizeAnswer = (s: string) => s.replace(/[₹,]/g, "").replace(/Rs\.?\s?/gi, "").toLowerCase();
const NONE = /\bno\b|\bnone\b|\bzero\b|\b0\b|there (are|were)n't|not any/i;

type Fact = { kind: "text"; value: string } | { kind: "money"; value: string } | { kind: "none" };
const hasFact = (answer: string, f: Fact) => {
  const norm = normalizeAnswer(answer);
  if (f.kind === "none") return NONE.test(answer);
  if (f.kind === "text") return norm.includes(f.value.toLowerCase());
  return moneyForms(f.value).some((m) => norm.includes(m));
};

/** Facts the answer must contain. Outer list = alternatives (any one is enough); inner list = all required. */
function factsFor(c: EvalCase, tool: string, data: any): Fact[][] {
  const text = (value: string): Fact => ({ kind: "text", value });
  const money = (value: string): Fact => ({ kind: "money", value });
  const listOrCount = (total: number, names: string[]): Fact[][] => {
    if (total === 0) return [[{ kind: "none" }]];
    const alts: Fact[][] = [[text(String(total))]];
    if (total <= 6) alts.push(names.map(text));
    return alts;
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

// ---------- run ----------

interface CaseResult {
  id: number;
  category: string;
  question: string;
  toolOk: boolean;
  argsOk: boolean;
  answerOk: boolean;
  pass: boolean;
  calls: { tool: string; input: unknown; ok: boolean }[];
  answer: string;
  missing?: string;
  latencyMs: number;
  tokens: number;
  error?: string;
}

async function askWithRetry(c: EvalCase, tenantName: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask(c.question, { tenantId: c.tenantId, tenantName, today: SEED_TODAY });
    } catch (err: any) {
      // 429 = free-tier rate limit, 503 = Google overloaded. Both are temporary, not model mistakes.
      if ((err?.status === 429 || err?.status === 503) && attempt < 5) {
        console.log(`   ${err.status} from Gemini, waiting 30 s (attempt ${attempt})`);
        await sleep(30_000);
        continue;
      }
      throw err;
    }
  }
}

async function grade(c: EvalCase, tenantName: string): Promise<CaseResult> {
  const started = Date.now();
  const base = { id: c.id, category: c.category, question: c.question };
  let res;
  try {
    res = await askWithRetry(c, tenantName);
  } catch (err: any) {
    return { ...base, toolOk: false, argsOk: false, answerOk: false, pass: false, calls: [], answer: "", latencyMs: Date.now() - started, tokens: 0, error: String(err?.message ?? err).slice(0, 300) };
  }
  const latencyMs = Date.now() - started;
  const calls = res.trace.map((t) => ({ tool: t.tool, input: t.input, ok: t.ok }));
  const tokens = res.usage.inputTokens + res.usage.outputTokens;

  if (c.expect === "none") {
    const toolOk = calls.length === 0;
    const answerOk = c.answerMatches ? c.answerMatches.test(res.answer) : true;
    return { ...base, toolOk, argsOk: toolOk, answerOk, pass: toolOk && answerOk, calls, answer: res.answer, latencyMs, tokens };
  }

  const toolOk = c.expect.every((e) => calls.some((k) => k.tool === e.tool));
  const argsOk = c.expect.every((e) => calls.some((k) => k.tool === e.tool && k.ok && argsMatch(e, k.input)));

  // Answer facts come from running the *expected* call ourselves (first allowed value of each arg).
  const missing: string[] = [];
  for (const e of c.expect) {
    const canonical = Object.fromEntries(Object.entries(e.args).map(([k, v]) => [k, pickFirst(v)]));
    if (e.tool === "getRevenueSummary" && !canonical.groupBy) canonical.groupBy = "method";
    const expected = await runTool(e.tool, canonical, { tenantId: c.tenantId });
    if (!expected.ok) throw new Error(`case ${c.id}: expected call is invalid: ${expected.error}`);
    const alts = factsFor(c, e.tool, expected.data);
    if (!alts.some((all) => all.every((f) => hasFact(res.answer, f)))) {
      missing.push(alts.map((all) => all.map((f) => (f.kind === "none" ? "(says none)" : f.value)).join(" + ")).join("  OR  "));
    }
  }
  const answerOk = missing.length === 0;
  return { ...base, toolOk, argsOk, answerOk, pass: toolOk && argsOk && answerOk, calls, answer: res.answer, missing: missing.join(" | ") || undefined, latencyMs, tokens };
}

const only = process.argv.slice(2).map(Number).filter(Boolean);
const selected = only.length ? cases.filter((c) => only.includes(c.id)) : cases;
const tenantNames = new Map<number, string>((await pool.query("SELECT id, name FROM tenants")).rows.map((r) => [Number(r.id), r.name]));

const results: CaseResult[] = [];
for (const [i, c] of selected.entries()) {
  if (i > 0) await sleep(GAP_MS);
  const r = await grade(c, tenantNames.get(c.tenantId)!);
  results.push(r);
  const mark = (b: boolean) => (b ? "✓" : "✗");
  console.log(`#${String(c.id).padStart(2)} ${r.pass ? "PASS" : "FAIL"}  tool ${mark(r.toolOk)} args ${mark(r.argsOk)} answer ${mark(r.answerOk)}  ${r.latencyMs} ms  ${c.question}`);
  if (!r.pass) {
    if (r.error) console.log(`     error: ${r.error}`);
    for (const k of r.calls) console.log(`     called ${k.tool}(${JSON.stringify(k.input)})${k.ok ? "" : " -> error"}`);
    if (r.missing) console.log(`     answer missing: ${r.missing}`);
  }
}
await pool.end();

// ---------- summary ----------
const pct = (n: number) => `${Math.round((100 * n) / results.length)}%`;
const count = (f: (r: CaseResult) => boolean) => results.filter(f).length;
const lat = results.map((r) => r.latencyMs).sort((a, b) => a - b);
const summary = {
  model: GEMINI_MODEL,
  ranAt: new Date().toISOString(),
  cases: results.length,
  toolSelection: pct(count((r) => r.toolOk)),
  argumentAccuracy: pct(count((r) => r.argsOk)),
  answerAccuracy: pct(count((r) => r.answerOk)),
  fullPass: `${count((r) => r.pass)}/${results.length} (${pct(count((r) => r.pass))})`,
  medianLatencyMs: lat[Math.floor(lat.length / 2)],
  p95LatencyMs: lat[Math.min(lat.length - 1, Math.ceil(lat.length * 0.95) - 1)],
  avgTokensPerQuestion: Math.round(results.reduce((s, r) => s + r.tokens, 0) / results.length),
  heldOut: (() => {
    const ids = new Set(cases.filter((c) => c.heldOut).map((c) => c.id));
    const rs = results.filter((r) => ids.has(r.id));
    return rs.length ? `${rs.filter((r) => r.pass).length}/${rs.length}` : "n/a";
  })(),
  byCategory: Object.fromEntries(
    [...new Set(results.map((r) => r.category))].map((cat) => {
      const rs = results.filter((r) => r.category === cat);
      return [cat, `${rs.filter((r) => r.pass).length}/${rs.length}`];
    }),
  ),
};
console.log("\n", summary);

mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
const stamp = summary.ranAt.replace(/[:.]/g, "-");
const file = new URL(`./results/${only.length ? "partial-" : ""}${stamp}.json`, import.meta.url);
writeFileSync(file, JSON.stringify({ summary, results }, null, 2));
console.log(`\nSaved ${file.pathname}`);
