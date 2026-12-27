// Usage: npm run ask -- --tenant 2 "Who failed payment twice this month?"
// --tenant stands in for the signed-in user's session until there is a web app.
import { ask } from "../src/agent.js";
import { pool } from "../src/db.js";
import { GEMINI_MODEL } from "../src/llm.js";
import { SEED_TODAY } from "../src/seedDate.js";

const args = process.argv.slice(2);
const t = args.indexOf("--tenant");
const tenantId = t >= 0 ? Number(args[t + 1]) : NaN; // required: never fall back to some default tenant
const question = args.filter((_, i) => i !== t && i !== t + 1).join(" ").trim();
if (!question || !Number.isInteger(tenantId)) {
  console.error('Usage: npm run ask -- --tenant 2 "Who failed payment twice this month?"');
  process.exit(1);
}

try {
  const tenant = (await pool.query("SELECT name FROM tenants WHERE id = $1", [tenantId])).rows[0];
  if (!tenant) throw new Error(`No tenant ${tenantId}`);

  const started = Date.now();
  const res = await ask(question, { tenantId, tenantName: tenant.name, today: SEED_TODAY });

  console.log(`\n[${tenant.name}] ${question}\n`);
  for (const step of res.trace) console.log(`  -> ${step.tool}(${JSON.stringify(step.input)}) ${step.ok ? "ok" : "ERROR: " + step.result}`);
  console.log(`\n${res.answer}\n`);
  for (const c of res.citations) console.log(`  [${c.id}] ${c.doc} > ${c.section}`);
  console.log(`(${GEMINI_MODEL} · ${res.usage.modelCalls} model calls · ${res.usage.inputTokens} in / ${res.usage.outputTokens} out tokens · ${Date.now() - started} ms)`);
} finally {
  await pool.end();
}
