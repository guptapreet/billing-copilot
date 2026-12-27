// One JSON object per line, so a host's log viewer can filter by field.
// Never pass questions, answers, tool results, cookies or IP addresses here. Log ids, counts and timings instead.
export type Log = (level: "info" | "error", event: string, fields?: Record<string, unknown>) => void;

export const log: Log = (level, event, fields = {}) => {
  console[level](JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }));
};

/**
 * What is safe to log about an error: its type, code and where it happened. The message is left out on purpose,
 * because Postgres and Gemini errors can quote the user's input back.
 */
export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { error: typeof err };
  const { code, status, kind } = err as { code?: unknown; status?: unknown; kind?: unknown };
  const at = (err.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 4).map((line) => line.trim());
  return { error: err.name, code, status, kind, at };
}
