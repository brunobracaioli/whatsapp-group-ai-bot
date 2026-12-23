/**
 * Timezone-aware date helpers for the summary windows (SPEC Slices D/E).
 *
 * The crons run in America/Sao_Paulo wall-clock, but `message_ts` is a UTC
 * `timestamptz`. These helpers compute the UTC instants for local-midnight
 * day boundaries using `Intl` (no external date lib).
 */

export interface Ymd {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

/** Offset (ms) of `tz` at instant `at`: localWallClock - actualUtc. */
function tzOffsetMs(tz: string, at: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = dtf.formatToParts(at);
  const lookup = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  // Intl renders 24:00 as 24 for midnight in some engines; normalise to 0.
  const hour = lookup('hour') % 24;
  const asUtc = Date.UTC(
    lookup('year'),
    lookup('month') - 1,
    lookup('day'),
    hour,
    lookup('minute'),
    lookup('second'),
  );
  return asUtc - at.getTime();
}

/** The calendar date (year/month/day) in `tz` at instant `at`. */
export function ymdInTz(at: Date, tz: string): Ymd {
  const offset = tzOffsetMs(tz, at);
  const local = new Date(at.getTime() + offset);
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
  };
}

/** Add `n` days to a calendar date (handles month/year rollover). */
export function addDays(date: Ymd, n: number): Ymd {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** UTC instant of local midnight (00:00 in `tz`) for the given calendar date. */
export function startOfZonedDay(date: Ymd, tz: string): Date {
  const guess = Date.UTC(date.year, date.month - 1, date.day, 0, 0, 0);
  const offset = tzOffsetMs(tz, new Date(guess));
  return new Date(guess - offset);
}

/** Format a calendar date as `YYYY-MM-DD`. */
export function formatDate(date: Ymd): string {
  const mm = String(date.month).padStart(2, '0');
  const dd = String(date.day).padStart(2, '0');
  return `${date.year}-${mm}-${dd}`;
}
