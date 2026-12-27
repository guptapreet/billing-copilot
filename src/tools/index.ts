import { z } from "zod";
import { getFailedPayments } from "./getFailedPayments.js";
import { getRevenueSummary } from "./getRevenueSummary.js";
import { getSubscriptionsByStatus } from "./getSubscriptionsByStatus.js";
import { searchBillingDocs } from "./searchBillingDocs.js";
import { ToolInputError, type ToolContext } from "./common.js";

export const tools = [getFailedPayments, getSubscriptionsByStatus, getRevenueSummary, searchBillingDocs];

export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string };

/**
 * The single door between the model and the database.
 * 1. Unknown tool name -> error.  2. Input is validated (strict: extra keys such as tenantId are rejected).
 * 3. tenantId is added from the session, never from the model's input.
 * Errors come back as data so the model can correct itself, instead of crashing the request.
 */
export async function runTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `Unknown tool "${name}". Available: ${tools.map((t) => t.name).join(", ")}` };

  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: `Invalid input: ${z.prettifyError(parsed.error)}` };

  try {
    // Each tool's run() takes its own parsed input type; the lookup above guarantees they match.
    return { ok: true, data: await (tool.run as (c: ToolContext, i: unknown) => Promise<unknown>)(ctx, parsed.data) };
  } catch (err) {
    if (err instanceof ToolInputError) return { ok: false, error: err.message };
    throw err; // a real bug: let it surface, don't hide it from the logs
  }
}
