// Unit tests for the RAG parts. No model or database calls: search results are plain objects here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { docCases } from "../evals/docCases.js";
import { chunkMarkdown } from "../src/docs/chunk.js";
import { checkCitations, type Source } from "../src/docs/citations.js";
import { reciprocalRankFusion } from "../src/docs/fusion.js";
import { fuse, type Hit } from "../src/docs/search.js";
import { runTool } from "../src/tools/index.js";

describe("chunking", () => {
  test("one chunk per heading, text above the first heading is the overview", () => {
    const chunks = chunkMarkdown("refunds", "# Refunds\n\nIntro.\n\n## Approval limits\n\nUp to 10,000.\n\n## Empty\n");
    assert.deepEqual(chunks, [
      { id: "refunds#overview", docTitle: "Refunds", section: "Overview", content: "Intro." },
      { id: "refunds#approval-limits", docTitle: "Refunds", section: "Approval limits", content: "Up to 10,000." },
    ]);
  });
  test("nested headings keep their parent, and a sibling drops the old one", () => {
    const chunks = chunkMarkdown("d", "## UPI\na\n### Limits\nb\n## Card\nc\n### Limits\nd");
    assert.deepEqual(chunks.map((c) => c.section), ["UPI", "UPI > Limits", "Card", "Card > Limits"]);
    assert.equal(new Set(chunks.map((c) => c.id)).size, 4);
  });
  test("a # line inside a code block is not a heading", () => {
    const chunks = chunkMarkdown("d", "## Setup\n```\n## not a heading\n```\ntext");
    assert.equal(chunks.length, 1);
    assert.match(chunks[0].content, /not a heading/);
  });
  test("a long section splits between paragraphs and loses nothing", () => {
    const paras = ["a".repeat(60), "b".repeat(60), "c".repeat(150)];
    const chunks = chunkMarkdown("d", `## S\n${paras.join("\n\n")}`, 125);
    assert.deepEqual(chunks.map((c) => c.id), ["d#s", "d#s-2"]);
    assert.equal(chunks.map((c) => c.content).join("\n\n"), paras.join("\n\n"));
  });
  test("ids stay unique when a repeated heading collides with a numbered one", () => {
    const ids = chunkMarkdown("d", "## Step\na\n## Step\nb\n## Step 2\nc").map((c) => c.id);
    assert.equal(new Set(ids).size, 3);
  });
  test("every source named in the eval exists in docs/", () => {
    const dir = new URL("../docs/", import.meta.url);
    const ids = readdirSync(dir).flatMap((f) => chunkMarkdown(f.replace(".md", ""), readFileSync(new URL(f, dir), "utf8")).map((c) => c.id));
    for (const c of docCases) for (const id of c.sources) assert.ok(ids.includes(id), `case ${c.id}: no section ${id}`);
  });
});

const hit = (id: string, similarity = 0.8): Hit => ({ id, doc: "Doc", section: "Sec", text: "text", similarity });

describe("fusion", () => {
  test("an id in both lists beats the top of a single list", () => {
    assert.equal(reciprocalRankFusion([["a", "b"], ["c", "b"]])[0].id, "b");
  });
  test("scores are 1 / (60 + rank)", () => {
    const [a] = reciprocalRankFusion([["a"], ["x", "a"]]);
    assert.ok(Math.abs(a.score - (1 / 61 + 1 / 62)) < 1e-12);
  });
  test("ties are ordered by id, and empty lists are fine", () => {
    assert.deepEqual(reciprocalRankFusion([["b"], ["a"]]).map((r) => r.id), ["a", "b"]);
    assert.deepEqual(reciprocalRankFusion([[], []]), []);
  });
  test("weak matches are dropped even when both lists agree, so search can return nothing", () => {
    assert.deepEqual(fuse({ vector: [hit("a", 0.5)], text: [hit("a", 0.5)] }, 0.68), []);
    assert.deepEqual(fuse({ vector: [hit("a", 0.5), hit("b", 0.9)], text: [] }, 0.68).map((h) => h.id), ["b"]);
  });
});

describe("citations", () => {
  const retrieved: Source[] = [hit("refunds#approval-limits"), hit("trials#trial-length")];
  test("keeps retrieved ids, once each, in the order cited", () => {
    const r = checkCitations("A [trials#trial-length]. B [refunds#approval-limits]. C [trials#trial-length].", retrieved);
    assert.deepEqual(r.citations.map((c) => c.id), ["trials#trial-length", "refunds#approval-limits"]);
    assert.deepEqual(r.invalid, []);
  });
  test("removes and reports an id that search never returned", () => {
    const r = checkCitations("Refunds are instant [refunds#made-up].", retrieved);
    assert.equal(r.answer, "Refunds are instant.");
    assert.deepEqual(r.invalid, ["refunds#made-up"]);
    assert.deepEqual(r.citations, []);
  });
  test("splits several ids in one bracket and keeps only the real ones", () => {
    const r = checkCitations("Yes [trials#trial-length, refunds#made-up, refunds#approval-limits].", retrieved);
    assert.equal(r.answer, "Yes [trials#trial-length] [refunds#approval-limits].");
    assert.deepEqual(r.invalid, ["refunds#made-up"]);
  });
  test("leaves ordinary brackets alone", () => {
    const text = "See [invoice #12] and [note].";
    assert.deepEqual(checkCitations(text, retrieved), { answer: text, citations: [], invalid: [] });
  });
});

describe("searchBillingDocs tool", () => {
  const run = async (input: unknown, hits: Hit[]): Promise<any> => runTool("searchBillingDocs", input, { tenantId: 1, searchDocs: async () => hits });
  test("says plainly when nothing relevant was found", async () => {
    const res = await run({ query: "bitcoin payments" }, []);
    assert.equal(res.data.found, false);
    assert.match(res.data.note, /No billing doc covers this/);
  });
  test("returns sections with the id to cite", async () => {
    const res = await run({ query: "refund approval" }, [hit("refunds#approval-limits")]);
    assert.deepEqual(res.data.sections, [{ id: "refunds#approval-limits", doc: "Doc", section: "Sec", text: "text" }]);
  });
  test("rejects a tenantId from the model, like every other tool", async () => {
    assert.equal((await run({ query: "refunds", tenantId: 2 }, [])).ok, false);
  });
});

test("migrations never drop or empty a table", () => {
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8").replace(/--.*$/gm, ""), /\b(drop|truncate|delete)\b/i, f);
});
