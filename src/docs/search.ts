// Hybrid search over the policy docs: meaning (vectors) + exact words (Postgres full-text), merged by rank.
import { pool } from "../db.js";
import { embedTexts, type CallOptions } from "../llm.js";
import type { Source } from "./citations.js";
import { reciprocalRankFusion } from "./fusion.js";

const CANDIDATES = 10; // from each side, before fusion
const TOP = 4; // sections given to the model
/**
 * Below this cosine similarity a section counts as "not about this question". On the dev questions in evals/retrieval.ts
 * right sections scored 0.72 or more and unanswerable questions 0.66 or less. Re-check it if the embedding model changes.
 */
export const MIN_SIMILARITY = 0.68;

export interface Hit extends Source {
  similarity: number;
}
export type DocSearch = (query: string, call?: CallOptions) => Promise<Hit[]>;

export const toVector = (v: number[]) => `[${v.join(",")}]`; // pgvector's text format

/** Both rankings, best first. Exported so the retrieval eval can compare them with the fused result. */
export async function searchBoth(query: string, call?: CallOptions): Promise<{ vector: Hit[]; text: Hit[] }> {
  const [embedding] = await embedTexts([query], "query", call);
  const columns = "id, doc_title, section, content, 1 - (embedding <=> $1::vector) AS similarity";
  const [vector, text] = await Promise.all([
    pool.query(`SELECT ${columns} FROM doc_chunks ORDER BY embedding <=> $1::vector, id LIMIT ${CANDIDATES}`, [toVector(embedding)]),
    // plainto_tsquery wants every word in the section, on purpose. Matching any word let common ones like "customer"
    // vote wrong sections to the top; this way full-text only speaks up when it is sure (codes, exact terms).
    pool.query(
      `SELECT ${columns} FROM doc_chunks, plainto_tsquery('english', $2) AS query WHERE fts @@ query
        ORDER BY ts_rank_cd(fts, query) DESC, id LIMIT ${CANDIDATES}`,
      [toVector(embedding), query],
    ),
  ]);
  const toHit = (r: any): Hit => ({ id: r.id, doc: r.doc_title, section: r.section, text: r.content, similarity: Number(r.similarity) });
  return { vector: vector.rows.map(toHit), text: text.rows.map(toHit) };
}

/** Fused order. The similarity floor is what lets search return nothing: ranking alone always has a "best" match. */
export function fuse({ vector, text }: { vector: Hit[]; text: Hit[] }, minSimilarity = MIN_SIMILARITY, top = TOP): Hit[] {
  const byId = new Map([...vector, ...text].map((h) => [h.id, h]));
  return reciprocalRankFusion([vector.map((h) => h.id), text.map((h) => h.id)])
    .map(({ id }) => byId.get(id)!)
    .filter((h) => h.similarity >= minSimilarity)
    .slice(0, top);
}

export const searchDocs: DocSearch = async (query, call) => fuse(await searchBoth(query, call));
