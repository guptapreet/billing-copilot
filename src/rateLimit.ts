/**
 * Fixed-window counter: at most `max` hits per key in each window.
 * Kept in memory because we run one server process; a restart clears it. The daily model cap, which protects the
 * Gemini quota, must survive restarts, so that one lives in Postgres (store.ts).
 */
export class RateLimiter {
  private windows = new Map<string, { hits: number; endsAt: number }>();

  constructor(private max: number, private windowMs: number, private now: () => number = Date.now) {}

  /** Counts one hit. Returns 0 if allowed, or how many seconds to wait. */
  hit(key: string): number {
    const now = this.now();
    if (this.windows.size >= 10_000) this.dropExpired(now); // keeps memory bounded when many visitors come and go
    let w = this.windows.get(key);
    if (!w || w.endsAt <= now) {
      w = { hits: 0, endsAt: now + this.windowMs };
      this.windows.set(key, w);
    }
    if (w.hits >= this.max) return Math.ceil((w.endsAt - now) / 1000);
    w.hits++;
    return 0;
  }

  private dropExpired(now: number) {
    for (const [key, w] of this.windows) if (w.endsAt <= now) this.windows.delete(key);
  }
}
