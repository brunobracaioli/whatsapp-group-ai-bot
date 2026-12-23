import { supabase } from '../../infra/supabase.js';

export interface WeeklySummaryRecord {
  group_jid: string;
  week_start: string; // YYYY-MM-DD
  week_end: string; // YYYY-MM-DD
  content: string;
  model: string;
}

/** Upsert a weekly summary, idempotent on `(group_jid, week_start)` (SPEC Slice E). */
export async function upsertWeeklySummary(record: WeeklySummaryRecord): Promise<void> {
  const { error } = await supabase
    .from('weekly_summaries')
    .upsert(record, { onConflict: 'group_jid,week_start' });
  if (error) throw new Error(`upsertWeeklySummary failed: ${error.message}`);
}
