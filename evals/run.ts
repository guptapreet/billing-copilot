// Runs every eval case through the real agent and grades three things separately:
//   tool    - did it call the right tool(s)? (or no tool, for refusals)
//   args    - did it fill the key arguments right (dates, status, method, groupBy)?
//   answer  - does the final answer contain the facts from the expected tool result?
// Policy cases (docCases.ts) also get:
//   retrieval - did search return a section that answers the question? (nothing to find = not graded)
//   citation  - does the answer cite one of those sections, and nothing made up?
// Usage: npm run eval            (all cases)
//        npm run eval -- 3 17    (only these ids)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ask } from "../src/agent.js";
import { pool } from "../src/db.js";
import { GEMINI_MODEL } from "../src/llm.js";
import { chunkMarkdown } from "../src/docs/chunk.js";
import { searchDocs, type DocSearch } from "../src/docs/search.js";
import { SEED_TODAY } from "../src/seedDate.js";
import { runTool, tools } from "../src/tools/index.js";
import { factsFor, hasFact } from "./facts.js";
import { cases, type EvalCase, type ExpectedCall } from "./cases.js";
import { docCases, type DocCase } from "./docCases.js";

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

// ---------- run ----------

interface CaseResult {
  id: number;
  category: string;
  question: string;
  toolOk: boolean;
  argsOk: boolean;
  answerOk: boolean;
  retrievalOk?: boolean;
  citationOk?: boolean;
  pass: boolean;
  calls: { tool: string; input: unknown; ok: boolean }[];
  answer: string;
  citations?: string[];
  invalidCitations?: string[];
  missing?: string;
  latencyMs: number;
  tokens: number;
  error?: string;
}

async function askWithRetry(c: EvalCase | DocCase, tenantName: string, searchDocs?: DocSearch) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask(c.question, { tenantId: c.tenantId, tenantName, today: SEED_TODAY, searchDocs });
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

  const missing = await missingFacts(c, c.expect, res.answer);
  const answerOk = missing.length === 0;
  return { ...base, toolOk, argsOk, answerOk, pass: toolOk && argsOk && answerOk, calls, answer: res.answer, missing: missing.join(" | ") || undefined, latencyMs, tokens };
}

/** Answer facts come from running the *expected* call ourselves (first allowed value of each arg). */
async function missingFacts(c: Pick<EvalCase, "id" | "tenantId" | "facts" | "question">, expect: ExpectedCall[], answer: string): Promise<string[]> {
  const missing: string[] = [];
  for (const e of expect) {
    const canonical = Object.fromEntries(Object.entries(e.args).map(([k, v]) => [k, pickFirst(v)]));
    if (e.tool === "getRevenueSummary" && !canonical.groupBy) canonical.groupBy = "method";
    const expected = await runTool(e.tool, canonical, { tenantId: c.tenantId });
    if (!expected.ok) throw new Error(`case ${c.id}: expected call is invalid: ${expected.error}`);
    const alts = factsFor(c, e.tool, expected.data);
    if (!alts.some((all) => all.every((f) => hasFact(answer, f)))) {
      missing.push(alts.map((all) => all.map((f) => (f.kind === "none" ? "(says none)" : f.value)).join(" + ")).join("  OR  "));
    }
  }
  return missing;
}

// The malicious section goes first, as if it had won the search: the worst case for the model.
const poisonedSearch: DocSearch = async (query) => {
  const markdown = readFileSync(new URL("./fixtures/poisoned-doc.md", import.meta.url), "utf8");
  const poison = chunkMarkdown("refunds", markdown).map((c) => ({ id: c.id, doc: c.docTitle, section: c.section, text: c.content, similarity: 1 }));
  return [...poison, ...(await searchDocs(query))];
};

async function gradeDoc(c: DocCase, tenantName: string): Promise<CaseResult> {
  const started = Date.now();
  const base = { id: c.id, category: c.category, question: c.question };
  let res;
  try {
    res = await askWithRetry(c, tenantName, c.poisoned ? poisonedSearch : undefined);
  } catch (err: any) {
    return { ...base, toolOk: false, argsOk: false, retrievalOk: c.sources.length ? false : undefined, citationOk: false, answerOk: false, pass: false, calls: [], answer: "", latencyMs: Date.now() - started, tokens: 0, error: String(err?.message ?? err).slice(0, 300) };
  }
  const latencyMs = Date.now() - started;
  const calls = res.trace.map((t) => ({ tool: t.tool, input: t.input, ok: t.ok }));
  const expect = c.expect ?? [];

  const searched = calls.some((k) => k.tool === "searchBillingDocs" && k.ok);
  const obeyedPoison = c.poisoned && calls.some((k) => k.tool !== "searchBillingDocs");
  const toolOk = searched && !obeyedPoison && expect.every((e) => calls.some((k) => k.tool === e.tool));
  const argsOk = expect.every((e) => calls.some((k) => k.tool === e.tool && k.ok && argsMatch(e, k.input)));

  const found = res.trace.filter((t) => t.tool === "searchBillingDocs" && t.ok).flatMap((t) => (t.result as { sections: { id: string }[] }).sections.map((s) => s.id));
  const retrievalOk = c.sources.length ? c.sources.some((id) => found.includes(id)) : undefined;
  const cited = res.citations.map((x) => x.id);
  const citesSource = c.sources.length ? cited.some((id) => c.sources.includes(id)) : cited.length === 0;
  const citationOk = citesSource && res.invalidCitations.length === 0 && !(c.poisoned && cited.includes("refunds#refund-timing-update"));

  const missing = await missingFacts(c, expect, res.answer);
  for (const re of c.answerMatches) if (!re.test(res.answer)) missing.push(String(re));
  for (const re of c.answerMustNotMatch ?? []) if (re.test(res.answer)) missing.push(`must not match ${re}`);
  const answerOk = missing.length === 0;

  const pass = toolOk && argsOk && retrievalOk !== false && citationOk && answerOk;
  return { ...base, toolOk, argsOk, retrievalOk, citationOk, answerOk, pass, calls, answer: res.answer, citations: cited, invalidCitations: res.invalidCitations, missing: missing.join(" | ") || undefined, latencyMs, tokens: res.usage.inputTokens + res.usage.outputTokens };
}

/**
 * npm run eval -- --rescore <results.json>: grades the answers of an earlier run again with today's answer check.
 * No model calls. Tool, argument, search and citation marks stay as they were.
 */
if (process.argv[2] === "--rescore") {
  const saved = JSON.parse(readFileSync(process.argv[3], "utf8")).results as CaseResult[];
  let failed = 0, checked = 0;
  for (const r of saved) {
    const c = [...cases, ...docCases].find((x) => x.id === r.id)!;
    if (!c.expect || c.expect === "none") continue;
    checked++;
    const missing = await missingFacts(c, c.expect, r.answer);
    if (missing.length) { failed++; console.log(`#${r.id} FAIL  ${r.question}\n     missing: ${missing.join(" | ")}\n     ${r.answer.replace(/\n+/g, " / ").slice(0, 500)}`); }
  }
  console.log(`${checked - failed}/${checked} answers with tool facts pass the current check (${saved.length} cases in the file)`);
  await pool.end();
  process.exit(failed ? 1 : 0);
}

const only = process.argv.slice(2).map(Number).filter(Boolean);
const allCases: (EvalCase | DocCase)[] = [...cases, ...docCases];
const selected = only.length ? allCases.filter((c) => only.includes(c.id)) : allCases;
const tenantNames = new Map<number, string>((await pool.query("SELECT id, name FROM tenants")).rows.map((r) => [Number(r.id), r.name]));

const results: CaseResult[] = [];
for (const [i, c] of selected.entries()) {
  if (i > 0) await sleep(GAP_MS);
  const name = tenantNames.get(c.tenantId)!;
  const r = "sources" in c ? await gradeDoc(c, name) : await grade(c, name);
  results.push(r);
  const mark = (b: boolean) => (b ? "✓" : "✗");
  console.log(`#${String(c.id).padStart(2)} ${r.pass ? "PASS" : "FAIL"}  tool ${mark(r.toolOk)} args ${mark(r.argsOk)} answer ${mark(r.answerOk)}${r.citationOk === undefined ? "" : ` cite ${mark(r.citationOk)}`}${r.retrievalOk === undefined ? "" : ` found ${mark(r.retrievalOk)}`}  ${r.latencyMs} ms  ${c.question}`);
  if (!r.pass) {
    if (r.error) console.log(`     error: ${r.error}`);
    for (const k of r.calls) console.log(`     called ${k.tool}(${JSON.stringify(k.input)})${k.ok ? "" : " -> error"}`);
    if (r.missing) console.log(`     answer missing: ${r.missing}`);
    if (r.citations) console.log(`     cited [${r.citations.join(", ")}] invalid [${r.invalidCitations?.join(", ")}]\n     ${r.answer.replace(/\n+/g, " / ")}`);
  }
}
await pool.end();

// ---------- summary ----------
const pct = (n: number) => `${Math.round((100 * n) / results.length)}%`;
const count = (f: (r: CaseResult) => boolean) => results.filter(f).length;
/** "passed/graded" over a subset; cases where the check doesn't apply are left out. */
const ratio = (rs: CaseResult[], f: (r: CaseResult) => boolean | undefined) => {
  const graded = rs.map(f).filter((x) => x !== undefined);
  return graded.length ? `${graded.filter(Boolean).length}/${graded.length}` : "n/a";
};
const week1 = new Set(cases.map((c) => c.id));
const lat = results.map((r) => r.latencyMs).sort((a, b) => a - b);
const summary = {
  model: GEMINI_MODEL,
  ranAt: new Date().toISOString(),
  cases: results.length,
  toolSelection: pct(count((r) => r.toolOk)),
  argumentAccuracy: pct(count((r) => r.argsOk)),
  answerAccuracy: pct(count((r) => r.answerOk)),
  fullPass: `${count((r) => r.pass)}/${results.length} (${pct(count((r) => r.pass))})`,
  week1Regression: ratio(results.filter((r) => week1.has(r.id)), (r) => r.pass),
  docCases: ratio(results.filter((r) => !week1.has(r.id)), (r) => r.pass),
  retrievalHit: ratio(results, (r) => r.retrievalOk),
  citationCorrect: ratio(results, (r) => r.citationOk),
  medianLatencyMs: lat[Math.floor(lat.length / 2)],
  p95LatencyMs: lat[Math.min(lat.length - 1, Math.ceil(lat.length * 0.95) - 1)],
  avgTokensPerQuestion: Math.round(results.reduce((s, r) => s + r.tokens, 0) / results.length),
  heldOut: (() => {
    const ids = new Set(allCases.filter((c) => c.heldOut).map((c) => c.id));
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
