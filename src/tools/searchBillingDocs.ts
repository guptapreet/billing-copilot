import { z } from "zod";
import { searchDocs } from "../docs/search.js";
import type { ToolContext } from "./common.js";

export const searchBillingDocsInput = z.strictObject({
  query: z.string().trim().min(3).max(300).describe("What to look up, as a short plain question, e.g. 'how long does a UPI refund take'"),
});

export const searchBillingDocs = {
  name: "searchBillingDocs",
  description:
    "Search the billing policy docs: proration, trials, failed-payment retries, failure codes, refunds, cancellation, UPI vs card, invoices, plan changes, custom contracts. " +
    "Use for how-it-works and policy questions like 'how long do refunds take'. It holds rules only, no customer data or totals.",
  input: searchBillingDocsInput,

  // No tenant filter, unlike the other tools: the docs are shared policy and hold no tenant data.
  async run(ctx: ToolContext, input: z.infer<typeof searchBillingDocsInput>) {
    const hits = await (ctx.searchDocs ?? searchDocs)(input.query, ctx.call);
    if (hits.length === 0) return { found: false, sections: [], note: "No billing doc covers this." };
    return { found: true, sections: hits.map(({ id, doc, section, text }) => ({ id, doc, section, text })) };
  },
};
