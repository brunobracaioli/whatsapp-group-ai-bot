import { supabase } from '../../infra/supabase.js';

export interface DailySummaryRecord {
  group_jid: string;
  summary_date: string; // YYYY-MM-DD
  content: string;
  model: string;
  msg_count: number;
}

/** Upsert a daily summary, idempotent on `(group_jid, summary_date)` (SPEC Slice D). */
export async function upsertDailySummary(record: DailySummaryRecord): Promise<void> {
  const { error } = await supabase
    .from('daily_summaries')
    .upsert(record, { onConflict: 'group_jid,summary_date' });
  if (error) throw new Error(`upsertDailySummary failed: ${error.message}`);
}

export interface DailySummaryRow {
  summary_date: string;
  content: string;
}

/** Daily summaries for a group with `summary_date` in `[from, to]`, chronological. */
export async function getDailySummariesInRange(
  groupJid: string,
  fromDate: string,
  toDate: string,
): Promise<DailySummaryRow[]> {
  const { data, error } = await supabase
    .from('daily_summaries')
    .select('summary_date, content')
    .eq('group_jid', groupJid)
    .gte('summary_date', fromDate)
    .lte('summary_date', toDate)
    .order('summary_date', { ascending: true });
  if (error) throw new Error(`getDailySummariesInRange failed: ${error.message}`);
  return (data ?? []) as DailySummaryRow[];
}
