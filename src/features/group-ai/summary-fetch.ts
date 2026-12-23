/**
 * Pure logic for the `fetch_daily_summaries` tool (SPEC Slice C). Kept free of
 * Baileys/Supabase/env/logger imports so it is unit-testable in isolation (like
 * `pdf-policy.ts` / `mentions-text.ts`) — the IO layer (`responder.ts`) binds the
 * `group_jid` and calls `getDailySummariesInRange` around these helpers.
 *
 * Two concerns live here:
 *  - `parseSummaryRange` — validate the model's tool input (an UNTRUSTED boundary:
 *    the dates are derived from group text). Zod for the shape, plus a real
 *    calendar-date check, `start ≤ end`, and a span cap (cost/DoS). Never throws.
 *  - `formatSummariesResult` — render the fetched dailies as the `tool_result`
 *    Claude composes from, naming which requested days have no saved summary.
 */

import { z } from 'zod';
import { addDays, formatDate, type Ymd } from '../../shared/datetime.js';
import type { DailySummaryRow } from '../daily-summary/repository.js';

/** A validated, inclusive date range as ISO `YYYY-MM-DD` strings. */
export interface SummaryRange {
  from: string;
  to: string;
}

/** The model only supplies dates — `group_jid` is bound by the executor (authz). */
const ToolInputSchema = z.object({
  start_date: z.string(),
  end_date: z.string(),
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Defensive bound on date enumeration (also the env cap's hard ceiling). */
const MAX_ENUMERATED_DAYS = 366;

// Neutral, factual tool_result strings — Claude relays/clarifies from them. Kept
// as plain statements (not imperatives) so they read as data, never commands.
const ERR_INVALID_FORMAT =
  'Não consegui entender o período pedido (datas em formato inválido). Confirme o intervalo com quem perguntou, ex.: "do dia 30/04 ao 01/05".';
const ERR_INVERTED = 'O período pedido está invertido: a data inicial é posterior à final.';
const errTooLarge = (maxDays: number): string =>
  `O período pedido é grande demais (máximo de ${maxDays} dias). Sugira um intervalo menor.`;

/** Parse `YYYY-MM-DD` into a real calendar date, or null if malformed/impossible. */
function toYmd(s: string): Ymd | null {
  if (!ISO_DATE.test(s)) return null;
  const parts = s.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  // Round-trip through UTC to reject impossible dates (e.g. 2026-02-30).
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

/** Inclusive day count between two calendar dates (`from`..`to`). */
function spanDays(from: Ymd, to: Ymd): number {
  const a = Date.UTC(from.year, from.month - 1, from.day);
  const b = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((b - a) / 86_400_000) + 1;
}

/**
 * Validate the model-supplied tool input. Returns the ISO range when valid, or a
 * factual error string (relayed to Claude as the tool_result) otherwise — never
 * throws and never lets an unbounded span through.
 */
export function parseSummaryRange(
  input: unknown,
  maxDays: number,
): SummaryRange | { error: string } {
  const parsed = ToolInputSchema.safeParse(input);
  if (!parsed.success) return { error: ERR_INVALID_FORMAT };

  const from = toYmd(parsed.data.start_date);
  const to = toYmd(parsed.data.end_date);
  if (!from || !to) return { error: ERR_INVALID_FORMAT };

  const span = spanDays(from, to);
  if (span < 1) return { error: ERR_INVERTED };
  if (span > maxDays) return { error: errTooLarge(maxDays) };

  return { from: formatDate(from), to: formatDate(to) };
}

/** Every `YYYY-MM-DD` from `from` to `to` inclusive (bounded, defensive). */
function enumerateDates(from: string, to: string): string[] {
  const start = toYmd(from);
  const end = toYmd(to);
  if (!start || !end) return [];
  const last = formatDate(end);
  const out: string[] = [];
  let cur = start;
  for (let i = 0; i < MAX_ENUMERATED_DAYS && formatDate(cur) <= last; i++) {
    out.push(formatDate(cur));
    cur = addDays(cur, 1);
  }
  return out;
}

/**
 * Render the fetched dailies as the tool_result Claude composes its recap from.
 * Names which requested days have no saved summary (fetch-only — nothing is
 * regenerated). Empty result → a clear "nothing saved" statement.
 */
export function formatSummariesResult(
  rows: DailySummaryRow[],
  from: string,
  to: string,
): string {
  if (rows.length === 0) {
    return `Nenhum resumo diário salvo para o período de ${from} a ${to}. Não há resumo desses dias (o bot pode não ter estado ativo, ou não houve mensagens).`;
  }
  const present = new Set(rows.map((r) => r.summary_date));
  const missing = enumerateDates(from, to).filter((d) => !present.has(d));
  const body = rows.map((r) => `### ${r.summary_date}\n${r.content}`).join('\n\n');
  const note = missing.length > 0 ? `\n\nSem resumo salvo para: ${missing.join(', ')}.` : '';
  return `Resumos diários de ${from} a ${to}:\n\n${body}${note}`;
}
