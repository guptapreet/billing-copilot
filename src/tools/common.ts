import { z } from "zod";
import type { DocSearch } from "../docs/search.js";
import type { CallOptions } from "../llm.js";

/** Comes from the signed-in user's server session. Never from the model. */
export interface ToolContext {
  tenantId: number;
  /** Replaces the real docs search. Only evals set it, to plant a malicious doc without touching the real index. */
  searchDocs?: DocSearch;
  /** Time limit and call counting for tools that use the model (docs search embeds the query). */
  call?: CallOptions;
}

/** A date like "2026-12-01". */
export const isoDate = z.iso.date();

/**
 * Turns an inclusive [from, to] day range into a half-open [start, end) timestamp range,
 * so "to: 2026-12-13" includes everything on Dec 13.
 */
export function dayRange(from: string, to: string): { start: string; end: string } {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (end < start) throw new ToolInputError("'to' must be on or after 'from'");
  if ((end.getTime() - start.getTime()) / 86_400_000 > 400) throw new ToolInputError("range can be at most 400 days");
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Postgres bigint arrives as a string, because JS numbers lose precision above 2^53.
 * Our paise totals are far below that, but we still check instead of assuming.
 */
export function paise(value: string | number | null): number {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n)) throw new Error(`amount ${value} is not a safe integer`);
  return n;
}

/** 12345600 paise -> "₹1,23,456.00" (Indian digit grouping), for the model to quote. */
export function formatINR(p: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(p / 100);
}

/** A bad input the model can fix and retry, as opposed to a server bug. */
export class ToolInputError extends Error {}
