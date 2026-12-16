import { startGeminiChat, type ToolOutput } from "./llm.js";
import { runTool, tools } from "./tools/index.js";
import type { ToolContext } from "./tools/common.js";

const MAX_TOOL_ROUNDS = 5; // stops a confused model from looping forever (and burning the free quota)

function systemPrompt(today: Date, tenantName: string): string {
  const d = today.toISOString().slice(0, 10);
  return `You are Billing Copilot, an assistant for the finance team of "${tenantName}".
Today is ${d} (UTC). Amounts are in Indian rupees.

How to answer:
- Get every fact from the tools. Never guess or invent customers, amounts or dates.
- If the tools can't answer the question, say so plainly and say what you can answer instead.
- Turn relative dates into exact YYYY-MM-DD dates yourself:
  "this month" = the 1st of this month to today; "last month" = the whole previous calendar month;
  "last quarter" = the previous full calendar quarter; "this week" (for upcoming things like trial ends) = today to 7 days from today.
  A date written without a year (e.g. "October 1") means its most recent occurrence on or before today,
  unless the question is about something upcoming (trial ends, renewals), then its next occurrence.
- If a tool returns an error, fix the input and try again.
- Reply briefly: the direct answer first, then the supporting rows (name, amount, date) as a short list.
  Quote amounts exactly as the tools format them.`;
}

export interface AskResult {
  answer: string;
  trace: { tool: string; input: unknown; ok: boolean; result: unknown }[];
  usage: { inputTokens: number; outputTokens: number; modelCalls: number };
}

export async function ask(question: string, ctx: ToolContext & { tenantName: string; today: Date }): Promise<AskResult> {
  const chat = startGeminiChat({ system: systemPrompt(ctx.today, ctx.tenantName), tools });
  const trace: AskResult["trace"] = [];
  const usage = { inputTokens: 0, outputTokens: 0, modelCalls: 0 };
  const count = (u: { inputTokens: number; outputTokens: number }) => {
    usage.inputTokens += u.inputTokens;
    usage.outputTokens += u.outputTokens;
    usage.modelCalls++;
  };

  let turn = await chat.send(question);
  count(turn.usage);

  for (let round = 0; turn.toolCalls.length > 0; round++) {
    if (round >= MAX_TOOL_ROUNDS) {
      return { answer: "Sorry, I couldn't finish that within the step limit. Try a narrower question.", trace, usage };
    }
    // Run this turn's tool calls in parallel; the tenant comes from ctx (the session), never from the model.
    const outputs: ToolOutput[] = await Promise.all(
      turn.toolCalls.map(async (call) => {
        const res = await runTool(call.name, call.args, { tenantId: ctx.tenantId });
        const payload = res.ok ? res.data : res.error;
        trace.push({ tool: call.name, input: call.args, ok: res.ok, result: payload });
        return { call, ok: res.ok, payload };
      }),
    );
    turn = await chat.sendToolOutputs(outputs);
    count(turn.usage);
  }

  return { answer: turn.text.trim(), trace, usage };
}
