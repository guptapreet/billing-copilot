# Billing Copilot

An LLM assistant for a multi-tenant SaaS billing system. It answers operational questions by calling safe, tenant-scoped tools, and answers policy questions with RAG and citations.

> Status: planned. Target is about 2 weeks.

## Goals
- **Tool calling:** answer questions like "Which customers failed payment twice this month?" through read-only tools (e.g. `getFailedPayments(tenantId, range)`). The model never runs raw SQL it wrote.
- **RAG:** answer "How does proration work on trial upgrade?" from billing docs and policies, citing sources.
- **Tenant isolation:** every tool call is scoped to the signed-in tenant on the server side, never trusted from model output.
- **Evals:** 30–50 questions with expected answers, plus a script that reports answer accuracy, tool-choice accuracy, latency and cost.

## Planned stack
TypeScript · Node.js · PostgreSQL + pgvector · LLM API · Next.js UI

## Design decisions (fill in as we build)
| Decision | Options considered | Choice & why |
|---|---|---|
| LLM | Claude, OpenAI, Gemini, Groq | **Gemini free tier** (Google AI Studio key): free, supports tool calling and embeddings with one key. Backup: Groq free tier. Model calls go through one small `llm.ts` adapter so the provider can be swapped (e.g. to Claude) without touching tools or evals. (Changed 2026-12-13: Preet wants free resources only.) |
| Database | Neon (hosted), local Postgres | **Neon**: pgvector built in, free tier, and the same DB serves the live deploy. Nothing to install. (2026-12-13) |
| Tenant scoping | server session, tool argument, system prompt | **Server session.** `tenantId` comes from the signed-in user and is added to every query in code. It's never in the tool schema, so a prompt injection can't switch tenants. (2026-12-13) |
| Data | mirror my billing platform, generic schema | **Mirror the billing platform** I built (Stripe + UPI, 4 tenants), with fake seed data only. (2026-12-13) |
| Chunking strategy | | (week 2, RAG) |
| Embedding model | | (week 2, RAG) |
| Retrieval (vector / hybrid / rerank) | | (week 2, RAG) |
| Eval method | | |

## Proposed schema (Preet to correct against the real platform)
- `tenants` (id, name)
- `plans` (id, tenant_id, name, interval month/year, amount_paise, currency, is_custom)
- `customers` (id, tenant_id, name, email, created_at)
- `subscriptions` (id, tenant_id, customer_id, plan_id, status trialing/active/past_due/canceled, trial_ends_at, current_period_end, canceled_at)
- `invoices` (id, tenant_id, subscription_id, amount_paise, status open/paid/void, due_at, paid_at)
- `payments` (id, tenant_id, invoice_id, method card/upi, status succeeded/failed/refunded, failure_code, attempt_no, created_at)
- `refunds` (id, tenant_id, payment_id, amount_paise, reason, created_at)

Money is stored as integer paise, never floats.

## First tools (read-only, tenant-scoped in code)
| Tool | Inputs (model fills) | Answers questions like |
|---|---|---|
| `getFailedPayments` | from, to, minFailures?, method? | "Who failed payment twice this month?" |
| `getSubscriptionsByStatus` | status, endingBefore? | "Which trials end this week?" / "How many are past due?" |
| `getRevenueSummary` | from, to, groupBy (plan / method / month) | "UPI vs card revenue last quarter?" |

## Setup (Preet does these; Claude never handles keys)
1. Create a free Neon project and copy its connection string.
2. Create a free Gemini API key at Google AI Studio (aistudio.google.com/apikey).
3. Put both into `01-billing-copilot/.env` (git-ignored) as `DATABASE_URL=` and `GEMINI_API_KEY=`.

## Results (fill in from the eval script — no made-up numbers)
| Metric | Value |
|---|---|
| Answer accuracy | |
| Tool-choice accuracy | |
| Median latency | |
| Cost per query | |

## Eval results (2026-12-13, gemini-3.5-flash-lite, free tier)
Run with `npm run eval`. Each answer is graded 3 ways: right tool, right arguments, answer contains the facts from the expected tool result.

| Run | Cases | Tool choice | Arguments | Answers | Fully correct |
|---|---|---|---|---|---|
| v1 | 30 | 100% | 97% | 100% | 29/30 |
| v2: added "date without a year" rule | 34 (4 new, held out) | 100% | 100% | 100% | 34/34* |

\* In the v2 run, case #21 first failed with a Google 503 ("high demand"), not a model error. The runner now retries 503s, and #21 passed on rerun. Held-out cases (written after the fix, not used to write it): 4/4.

Limits: 34 questions written by the builder, on synthetic seed data. This shows the pipeline works and catches regressions; it is not a measure of real-world accuracy.
