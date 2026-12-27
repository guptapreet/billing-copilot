// Chunks docs/*.md, embeds what changed and saves it to doc_chunks. Run after editing any doc.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { pool } from "../src/db.js";
import { chunkMarkdown, type Chunk } from "../src/docs/chunk.js";
import { toVector } from "../src/docs/search.js";
import { EMBEDDING_MODEL, embedTexts } from "../src/llm.js";

const dir = new URL("../docs/", import.meta.url);
const chunks = readdirSync(dir)
  .filter((f) => f.endsWith(".md"))
  .sort()
  .flatMap((f) => chunkMarkdown(f.slice(0, -3), readFileSync(new URL(f, dir), "utf8")));
if (chunks.length === 0) throw new Error("No docs found"); // otherwise the cleanup below would empty the index

// The title and heading are embedded too: "Trial length" makes "14 days from sign-up" findable.
const embedText = (c: Chunk) => `title: ${c.docTitle} > ${c.section} | text: ${c.content}`;
// The model name is part of the hash, because vectors from different models can't be compared.
const hash = (c: Chunk) => createHash("sha256").update(`${EMBEDDING_MODEL}\n${embedText(c)}`).digest("hex");

try {
  const saved = new Map((await pool.query("SELECT id, content_hash FROM doc_chunks")).rows.map((r) => [r.id, r.content_hash]));
  const changed = chunks.filter((c) => saved.get(c.id) !== hash(c));
  const vectors = changed.length ? await embedTexts(changed.map(embedText), "document") : [];

  for (const [i, c] of changed.entries()) {
    await pool.query(
      `INSERT INTO doc_chunks (id, doc_title, section, content, content_hash, embedding) VALUES ($1, $2, $3, $4, $5, $6::vector)
       ON CONFLICT (id) DO UPDATE SET doc_title = $2, section = $3, content = $4, content_hash = $5, embedding = $6::vector`,
      [c.id, c.docTitle, c.section, c.content, hash(c), toVector(vectors[i])],
    );
  }
  // Sections deleted from the docs must leave the index too, or answers would cite rules that no longer exist.
  const removed = await pool.query("DELETE FROM doc_chunks WHERE id <> ALL($1)", [chunks.map((c) => c.id)]);
  console.log(`${chunks.length} chunks: ${changed.length} embedded, ${chunks.length - changed.length} unchanged, ${removed.rowCount} removed`);
} finally {
  await pool.end();
}
