/**
 * In-process sliding-window counter (SPEC Slice C / ADR 0001). Pure: no env,
 * logger, or network imports, so it's deterministic and unit-testable in
 * isolation. Backs the per-sender mention rate-limit — the worker is a single
 * long-lived process, so a local Map is the right place for this state (no
 * shared store, no DNS, no fail-open). State resets on restart, which is fine
 * for a short ban-protection window.
 */

/** Cap on tracked keys — a DoS guard against unbounded growth from many distinct
 *  senders. Far above any real group size; on overflow, stale keys are swept. */
const MAX_KEYS = 10_000;

export interface SlidingWindow {
  /** True if `key` is within budget (records the hit); false if over the limit. */
  allow(key: string, now?: number): boolean;
}

/** Drop the leading (oldest) timestamps that fall on/before `cutoff`. Timestamps
 *  are appended in non-decreasing order, so the expired ones are always a prefix. */
function pruneExpired(timestamps: number[], cutoff: number): number[] {
  let i = 0;
  while (i < timestamps.length) {
    const t = timestamps[i];
    if (t === undefined || t > cutoff) break;
    i++;
  }
  return i === 0 ? timestamps : timestamps.slice(i);
}

/**
 * Create a sliding-window limiter allowing at most `max` hits per `key` within
 * any trailing `windowMs`. Exact sliding log (not the weighted approximation of
 * the previous Upstash limiter); same intent, simpler to reason about.
 */
export function createSlidingWindow(max: number, windowMs: number): SlidingWindow {
  const hits = new Map<string, number[]>();

  function sweepStale(cutoff: number): void {
    for (const [key, timestamps] of hits) {
      const pruned = pruneExpired(timestamps, cutoff);
      if (pruned.length === 0) hits.delete(key);
      else hits.set(key, pruned);
    }
  }

  return {
    allow(key: string, now: number = Date.now()): boolean {
      const cutoff = now - windowMs;
      const recent = pruneExpired(hits.get(key) ?? [], cutoff);

      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }

      recent.push(now);
      hits.set(key, recent);

      if (hits.size > MAX_KEYS) sweepStale(cutoff);
      return true;
    },
  };
}
