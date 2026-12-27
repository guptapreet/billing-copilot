# Billing Copilot

An LLM assistant for a multi-tenant SaaS billing system. It answers operational questions by calling safe, tenant-scoped tools, and answers policy questions with RAG and citations.

> Status: works locally and is hardened for a public URL, but **not deployed yet**. All companies, customers and policy docs are made up.

## Goals
- **Tool calling:** answer questions like "Which customers failed payment twice this month?" through read-only tools (e.g. `getFailedPayments(tenantId, range)`). The model never runs raw SQL it wrote.
- **RAG:** answer "How does proration work on trial upgrade?" from billing docs and policies, citing sources.
- **Tenant isolation:** every tool call is scoped to the signed-in tenant on the server side, never trusted from model output.
- **Safe to expose:** rate limits, a daily cap on model calls, strict cookies and headers, and logs without user content.
- **Evals:** 53 questions through the real agent, plus a script that reports answer accuracy, tool choice, retrieval, citations, latency and tokens.

## Stack
TypeScript · Node.js (built-in `http`, no framework) · PostgreSQL + pgvector on Neon · Gemini · plain HTML, CSS and JavaScript page

## Architecture
```mermaid
flowchart LR
  UI[Chat page] -->|question + signed cookie| S["app.ts: session, input check, rate limits"]
  S -->|tenant from the cookie| A[agent.ts loop]
  A <-->|"llm.ts: daily cap, timeout, retry"| G[Gemini chat]
  A --> R[runTool: validate input, add tenant]
  R --> T[3 billing data tools]
  R --> D[searchBillingDocs]
  T -->|WHERE tenant_id = session tenant| P[(Billing tables)]
  D --> V[Vector search]
  D --> F[Full-text search]
  V --> C[(doc_chunks)]
  F --> C
  V --> U[Rank fusion + similarity floor]
  F --> U
  U -->|sections with ids| A
  A --> K[Citation check] --> UI
  M[docs/*.md] -->|npm run docs:index| C
```

## Design decisions
| Decision | Options considered | Choice & why |
|---|---|---|
| LLM | Claude, OpenAI, Gemini, Groq | **Gemini free tier** (Google AI Studio key): free, supports tool calling and embeddings with one key. Backup: Groq free tier. Model calls go through one small `llm.ts` adapter so the provider can be swapped (e.g. to Claude) without touching tools or evals. (Changed 2026-12-13: Preet wants free resources only.) |
| Database | Neon (hosted), local Postgres | **Neon**: pgvector built in, free tier, and the same DB serves the live deploy. Nothing to install. (2026-12-13) |
| Tenant scoping | server session, tool argument, system prompt | **Server session.** `tenantId` comes from the signed-in user and is added to every query in code. It's never in the tool schema, so a prompt injection can't switch tenants. (2026-12-13) |
| Data | realistic billing schema, generic schema | **Modelled on a typical subscription billing system** (cards + UPI, 4 tenants), with fake seed data only. (2026-12-13) |
| Chunking strategy | fixed size with overlap, one chunk per heading | **One chunk per heading**, with the doc title and heading embedded too. Policy sections are short and cover one rule each, and the heading gives citations a readable id. Sections over 1,500 characters split between paragraphs; none do today. (2026-12-22) |
| Embedding model | gemini-embedding-001, gemini-embedding-2 | **gemini-embedding-2 at 768 dimensions.** Same free key as the chat model. Google names it as the replacement for 001, and switching later would mean re-embedding everything. 768 is the smallest size Google recommends, and dev search found every right section with it. (2026-12-22) |
| Retrieval | vector only, hybrid, hybrid + rerank | **Hybrid with reciprocal rank fusion**, plus a similarity floor of 0.68 so search can return nothing. Hybrid did not beat vector-only in our test (see Search results); it is kept as cheap cover for exact codes. No reranker: it would add a model call per question, and the right section was already in the top 4 for every dev question. (2026-12-22) |
| Vector index | HNSW, exact scan | **Exact scan.** With 62 rows it is fast and never misses. (2026-12-22) |
| Docs and tenants | per-tenant docs, shared docs | **Shared.** The docs are the same policy for every tenant and hold no tenant data, so `doc_chunks` has no `tenant_id`. (2026-12-22) |
| Citations | trust the model, check in code | **Checked in code.** The model cites section ids, and any id that search did not return is removed before the user sees it. (2026-12-22) |
| Eval method | LLM as judge, patterns and expected data | **Expected data and patterns.** The grader runs the expected tool call itself and looks for those facts in the answer. It is free, repeatable and easy to explain. The cost: a pattern can miss a badly worded answer. The first version was too easy: a "1" in a date could pass as a count. Since 2026-12-25 counts must be real counts and short lists need every name; the 2026-12-22 answers were graded again and still pass (`npm run eval -- --rescore <file>`). (2026-12-13, 2026-12-22) |
| Rate limits | in memory, Redis, Postgres | **In memory** for per-visitor limits, because there is one server process and losing them on a restart does little harm. **Postgres** for the daily model cap, because free hosts restart sleeping apps and an in-memory count would start again from zero. (2026-12-27) |
| Conversation memory | keep history, one question at a time | **One question at a time.** History would send more tokens per question and change what the evals measured. The page says so. (2026-12-27) |

## Schema (modelled on a real billing platform, simplified)
- `tenants` (id, name)
- `plans` (id, tenant_id, name, interval month/year, amount_paise, currency, is_custom)
- `customers` (id, tenant_id, name, email, created_at)
- `subscriptions` (id, tenant_id, customer_id, plan_id, status trialing/active/past_due/canceled, trial_ends_at, current_period_end, canceled_at)
- `invoices` (id, tenant_id, subscription_id, amount_paise, status open/paid/void, due_at, paid_at)
- `payments` (id, tenant_id, invoice_id, method card/upi, status succeeded/failed/refunded, failure_code, attempt_no, created_at)
- `refunds` (id, tenant_id, payment_id, amount_paise, reason, created_at)
- `doc_chunks` (id, doc_title, section, content, content_hash, embedding, fts), shared by all tenants
- `model_usage` (day, calls), the daily count of model calls

Money is stored as integer paise, never floats.

## Tools (all read-only)
| Tool | Inputs (model fills) | Answers questions like |
|---|---|---|
| `getFailedPayments` | from, to, minFailures?, method? | "Who failed payment twice this month?" |
| `getSubscriptionsByStatus` | status, endingBefore? | "Which trials end this week?" / "How many are past due?" |
| `getRevenueSummary` | from, to, groupBy (plan / method / month) | "UPI vs card revenue last quarter?" |
| `searchBillingDocs` | query | "How does proration work on a trial upgrade?" (shared policy, no tenant data) |

## Limits and safety
| Limit | Value | Where it is kept |
|---|---|---|
| Questions per session | 5 a minute | memory |
| Questions per IP | 10 a minute, 30 a day | memory |
| API requests per IP | 60 a minute | memory |
| Model calls, whole app | 200 a day (`DAILY_MODEL_CALLS`), retries and search embeddings included | Postgres |
| Time per question | 25 s; one model call 15 s, with up to 3 retries inside the 25 s | |
| Request body | 8 KB; a question is 500 characters | |

These numbers are sensible starting points, not measured ones. The daily count resets at midnight Pacific time, like Google's own daily quota. The server counts its own calls only: `npm run eval` and `npm run ask` use the same Gemini quota but are not counted.

- **Cookie:** signed, expires after 8 hours, `HttpOnly`, `SameSite=Strict`, and `Secure` in production.
- **Page:** a strict Content-Security-Policy allows only our own script and stylesheet. Model output is always drawn as text, never as HTML.
- **Errors:** each has a short message, a code and a request id. Details stay in the logs.
- **Logs:** one JSON line per request with id, route, status, time, tenant, tool names and token count. No questions, answers, cookies or IP addresses.
- **If the visitor leaves or presses Stop,** the server stops the question, so it makes no more model calls.

## How to run
1. Create a free Neon project and a free Gemini API key (aistudio.google.com/apikey).
2. Put both into `01-billing-copilot/.env` (git-ignored) as `DATABASE_URL=` and `GEMINI_API_KEY=`.
3. Then, in this folder (Node 22 or newer; the Gemini SDK asks for it):

```bash
npm install
npm run db:reset      # first time only: DROPS and recreates the billing tables with seed data
npm run db:migrate    # adds pgvector, doc_chunks and model_usage; safe to run again
npm run docs:index    # embeds docs/*.md; run again after editing a doc
npm run dev           # http://localhost:3001

npm run build         # compiles src/ to dist/
npm start             # runs the compiled server, as in production
```

| Check | Command |
|---|---|
| Types and tests | `npm run typecheck` and `npm test` (needs the seeded and migrated database; the model is always a fake one) |
| Search only | `npm run eval:retrieval` (add `-- --all` for held-out questions) |
| Full eval | `npm run eval` (53 cases, 8 s pause between them for the free tier) |
| One question | `npm run ask -- --tenant 2 "How long do refunds take?"` |

### Settings
| Name | Needed | Meaning |
|---|---|---|
| `DATABASE_URL`, `GEMINI_API_KEY` | always | |
| `SESSION_SECRET` | in production, 32+ characters | Signs the cookies. |
| `NODE_ENV=production` | in production | Turns on `Secure` cookies and HSTS, and listens on all interfaces. |
| `CLIENT_IP_HEADER` | behind a proxy | The header in which the host puts the visitor's real IP. Only name one that visitors can't set themselves. |
| `DAILY_MODEL_CALLS`, `GEMINI_MODEL`, `PORT`, `HOST` | optional | Defaults: 200, `gemini-3.5-flash-lite`, 3001, and `HOST` by environment. |

### Main files
`server.ts` start and stop · `app.ts` routes, limits, errors · `http.ts`, `session.ts`, `rateLimit.ts`, `config.ts`, `log.ts` small helpers · `store.ts` the server's own queries · `agent.ts` the tool loop · `llm.ts` Gemini · `tools/` and `docs/` data tools and search

## Week 1 results (2026-12-13, gemini-3.5-flash-lite, free tier)
Run with `npm run eval`. Each answer is graded 3 ways: right tool, right arguments, answer contains the facts from the expected tool result.

| Run | Cases | Tool choice | Arguments | Answers | Fully correct |
|---|---|---|---|---|---|
| v1 | 30 | 100% | 97% | 100% | 29/30 |
| v2: added "date without a year" rule | 34 (4 new, held out) | 100% | 100% | 100% | 34/34* |
| v2 re-run, 2026-12-22 (no code changes) | 34 | 100% | 100% | 100% | 34/34 |

\* In the v2 run, case #21 first failed with a Google 503 ("high demand"), not a model error. The runner now retries 503s, and #21 passed on rerun. Held-out cases (written after the fix, not used to write it): 4/4.


## Week 2 results (2026-12-22, gemini-3.5-flash-lite, free tier)
One full run of `npm run eval`, before the 2026-12-27 server work. That work did not touch the prompt, tools, search or model settings, so accuracy should not change, but the eval was not run again. It did add a 15 s limit per model call and retries on more errors, which could change latency when Gemini is slow. Raw output: `evals/results/2026-12-22T13-56-46-503Z.json`.

| Check | Result |
|---|---|
| Fully correct | 53/53 |
| Week 1 regression set | 34/34 |
| New policy cases | 19/19 (11 dev, 8 held out) |
| Search returned a correct section | 15/15 (the other 4 have no answer in the docs) |
| Correct section cited, no invented ids | 19/19 |
| Latency per question | median 3.7 s, 95th percentile 7.4 s |
| Tokens per question | 4,304 on average |
| Cost | ₹0 on the free tier; paid cost not measured |

### Search results
`npm run eval:retrieval -- --all` tests search alone, with 26 separate questions.

| Set | Vector hit@1 / hit@4 | Hybrid hit@1 / hit@4 | Unanswerable, nothing returned |
|---|---|---|---|
| Dev (13 answerable, 4 not) | 12/13 / 13/13 | 12/13 / 13/13 | 4/4 |
| Held out (7 answerable, 2 not) | 6/7 / 7/7 | 6/7 / 6/7 | 2/2 |

- Hybrid did not beat vector search. The first version, which matched any word, was worse on the dev set (hit@1 10/13, hit@4 11/13), so full-text now needs every word.
- The held-out miss is "dunning process timing". The right section scored 0.646, under the 0.68 floor. The floor was left alone, because tuning on a held-out question would make it useless as a check.

### Limits
- The same builder wrote the docs, the questions and the code, all on synthetic data. This shows the pipeline works and catches regressions. It does not measure real-world accuracy.
- The policy cases passed on their first run, so they may be too easy. Real user questions are the next thing to add.
- Held-out questions were written before tuning, but by the same author, so they are not an independent test.
- Citation checks prove a section was retrieved, not that every sentence matches it.
- The injection test is one attack text in two questions: a smoke test, not a guarantee.
- A result that counts as correct cites at least one right section; extra, less relevant citations are not penalised.
- Each question starts fresh. There is no conversation memory.

## Deploy guide: Render free plan (not done yet)
Checked against Render's docs on 2026-12-27. The build, the server and the check script were run on a laptop in production mode. Nothing has been run on Render, and the Dockerfile and CI file have not been run at all.

**Only Preet can do these:** create the GitHub and Render accounts, enter the secrets, and press Deploy.

1. **Make a separate GitHub repo.** Don't publish the whole portfolio folder: it holds the job tracker and applications.
   ```bash
   mkdir ~/Documents/billing-copilot
   rsync -a --exclude node_modules --exclude dist --exclude '.env*' ~/Documents/ai-engineer-portfolio/01-billing-copilot/ ~/Documents/billing-copilot/
   cd ~/Documents/billing-copilot && git init -b main && git add . && git status   # check that no .env is listed
   git commit -m "Billing Copilot"
   ```
   Create an empty repo on GitHub and push to it. CI starts by itself, because the workflow is now at the repo root.
2. **Give the app its own Gemini key** in a new Google project at aistudio.google.com. Limits are per project, so visitors then can't use up the quota of your other projects. Look up that project's daily limit there and set `DAILY_MODEL_CALLS` below it. Also read Google's terms on offering the free tier to visitors in Europe.
3. **Prepare the database** from the laptop, with `.env` pointing at the Neon database the app will use: `npm run db:migrate`, then `npm run docs:index`. Both are safe to repeat. The current Neon database already has both.
4. **On render.com:** New > Web Service > pick the repo, then:

   | Field | Value |
   |---|---|
   | Language | Node (Render may suggest Docker because of the Dockerfile; Node is the path tested here) |
   | Region | the one nearest to the Neon database |
   | Build command | `npm ci --include=dev && npm run build` |
   | Start command | `node dist/server.js` |
   | Instance type | Free |
   | Health check path | `/healthz` |

   Environment variables: `NODE_ENV=production`, `NODE_VERSION=24`, `DATABASE_URL`, `GEMINI_API_KEY`, `SESSION_SECRET` (make one with `openssl rand -hex 32`), `DAILY_MODEL_CALLS`, `CLIENT_IP_HEADER=cf-connecting-ip`.
5. **Check it:** `npm run check:deploy -- https://<your-app>.onrender.com`. It makes no model calls. If "a fake cf-connecting-ip" fails, remove `CLIENT_IP_HEADER`: Render's docs don't describe this header, so this check decides. (On a laptop that line always fails when the setting is on, because no proxy is there to overwrite the header.)
6. Ask one sample question in the browser, then change the status line at the top of this file.

**Good to know**
- The free plan sleeps after 15 minutes without visitors, and waking takes about a minute. Open the link yourself before an interview.
- `/healthz` does not touch the database, because Render calls it every few seconds and Neon would never sleep. `/readyz` does check the database.
- Never run `db:reset` on data you want to keep.
- Optional, not tested: a database user that can't change billing data. Run this in Neon's SQL editor and use that user in the `DATABASE_URL` on Render.
  ```sql
  CREATE ROLE copilot_app LOGIN PASSWORD '<a long random password>';
  GRANT USAGE ON SCHEMA public TO copilot_app;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO copilot_app;
  GRANT INSERT, UPDATE ON model_usage TO copilot_app;
  ```

## Known limits
- Sign-in is only a company picker, so anyone can see all four made-up companies. Real data needs real login first, and a paid Gemini plan, because Google may use free-tier prompts to improve its products.
- Per-visitor limits are in one process's memory: a restart clears them, and two servers would count separately.
- One person with many IP addresses can still use up the daily cap. That stops the demo for the day, but it can't cost money on the free tier.
- Sessions can't be cancelled from the server before their 8 hours are over, because nothing is stored.
- Tenant filtering is in the queries. Postgres row-level security would be a second lock.
- There is no alerting. Logs have to be read on the host.
