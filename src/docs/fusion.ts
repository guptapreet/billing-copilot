/**
 * Reciprocal rank fusion: score = sum of 1 / (k + rank) over the lists an id appears in.
 * It uses only ranks, because cosine similarity and Postgres text rank are on different scales and can't be added.
 * k = 60 is the usual default: it stops one list's #1 from beating an id that both lists rank well.
 */
export function reciprocalRankFusion(lists: string[][], k = 60): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    [...new Set(list)].forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  }
  // Ties break by id, so the same query always gives the same order (and evals don't flicker).
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}
