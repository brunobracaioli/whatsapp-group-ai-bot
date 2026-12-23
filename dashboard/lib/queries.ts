import 'server-only';
import { supabaseAdmin } from './supabase/admin';
import type { GroupApproval } from './constants';

export interface GroupRow {
  group_jid: string;
  name: string | null;
  status: string;
  enabled: boolean;
  ai_enabled: boolean;
  custom_instructions: string | null;
  discovered_at: string | null;
  created_at: string;
}

export interface GroupWithStats extends GroupRow {
  message_count: number;
  last_activity: string | null;
}

/** All known groups, ordered like the worker's `/grupos` (created_at, group_jid). */
export async function listGroups(): Promise<GroupRow[]> {
  const { data, error } = await supabaseAdmin
    .from('target_groups')
    .select('group_jid, name, status, enabled, ai_enabled, custom_instructions, discovered_at, created_at')
    .order('created_at', { ascending: true })
    .order('group_jid', { ascending: true });
  if (error) throw new Error(`listGroups failed: ${error.message}`);
  return (data ?? []) as GroupRow[];
}

/** Per-group message count + last activity (small N of groups → fan-out is fine). */
async function groupStats(groupJid: string): Promise<{ count: number; last: string | null }> {
  const [{ count, error: countErr }, { data: lastRows, error: lastErr }] = await Promise.all([
    supabaseAdmin
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('group_jid', groupJid),
    supabaseAdmin
      .from('messages')
      .select('message_ts')
      .eq('group_jid', groupJid)
      .order('message_ts', { ascending: false })
      .limit(1),
  ]);
  if (countErr) throw new Error(`groupStats count failed: ${countErr.message}`);
  if (lastErr) throw new Error(`groupStats last failed: ${lastErr.message}`);
  return { count: count ?? 0, last: (lastRows?.[0]?.message_ts as string | undefined) ?? null };
}

export async function listGroupsWithStats(): Promise<GroupWithStats[]> {
  const groups = await listGroups();
  return Promise.all(
    groups.map(async (g) => {
      const { count, last } = await groupStats(g.group_jid);
      return { ...g, message_count: count, last_activity: last };
    }),
  );
}

export async function getGroup(groupJid: string): Promise<GroupRow | null> {
  const { data, error } = await supabaseAdmin
    .from('target_groups')
    .select('group_jid, name, status, enabled, ai_enabled, custom_instructions, discovered_at, created_at')
    .eq('group_jid', groupJid)
    .maybeSingle();
  if (error) throw new Error(`getGroup failed: ${error.message}`);
  return (data as GroupRow | null) ?? null;
}

/**
 * Apply an owner decision — identical patches to the worker's
 * group-admin/repository.ts:setGroupApproval (single source of behavior).
 */
export async function setGroupApproval(groupJid: string, approval: GroupApproval): Promise<void> {
  const patch =
    approval === 'active'
      ? { status: 'active', enabled: true, ai_enabled: true }
      : approval === 'rejected'
        ? { status: 'rejected', enabled: false, ai_enabled: false }
        : { enabled: false, ai_enabled: false }; // disabled — pause, keep status
  const { error } = await supabaseAdmin.from('target_groups').update(patch).eq('group_jid', groupJid);
  if (error) throw new Error(`setGroupApproval failed: ${error.message}`);
}

/** Set/clear a group's persona override (null clears → falls back to global/default). */
export async function setGroupPersona(groupJid: string, persona: string | null): Promise<void> {
  const { error } = await supabaseAdmin
    .from('target_groups')
    .update({ custom_instructions: persona })
    .eq('group_jid', groupJid);
  if (error) throw new Error(`setGroupPersona failed: ${error.message}`);
}

const GLOBAL_PERSONA_KEY = 'global_persona';

export async function getGlobalPersona(): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('agent_settings')
    .select('value')
    .eq('key', GLOBAL_PERSONA_KEY)
    .maybeSingle();
  if (error) throw new Error(`getGlobalPersona failed: ${error.message}`);
  return (data?.value as string | undefined) ?? null;
}

/** Upsert the global persona; null deletes the row (→ worker uses code default). */
export async function setGlobalPersona(persona: string | null): Promise<void> {
  if (persona === null) {
    const { error } = await supabaseAdmin
      .from('agent_settings')
      .delete()
      .eq('key', GLOBAL_PERSONA_KEY);
    if (error) throw new Error(`setGlobalPersona delete failed: ${error.message}`);
    return;
  }
  const { error } = await supabaseAdmin
    .from('agent_settings')
    .upsert(
      { key: GLOBAL_PERSONA_KEY, value: persona, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
  if (error) throw new Error(`setGlobalPersona upsert failed: ${error.message}`);
}

export interface DailySummaryRow {
  summary_date: string;
  content: string;
  model: string | null;
  msg_count: number | null;
}

export interface WeeklySummaryRow {
  week_start: string;
  week_end: string;
  content: string;
  model: string | null;
}

export async function getDailySummaries(groupJid: string, limit = 60): Promise<DailySummaryRow[]> {
  const { data, error } = await supabaseAdmin
    .from('daily_summaries')
    .select('summary_date, content, model, msg_count')
    .eq('group_jid', groupJid)
    .order('summary_date', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`getDailySummaries failed: ${error.message}`);
  return (data ?? []) as DailySummaryRow[];
}

export async function getWeeklySummaries(groupJid: string, limit = 26): Promise<WeeklySummaryRow[]> {
  const { data, error } = await supabaseAdmin
    .from('weekly_summaries')
    .select('week_start, week_end, content, model')
    .eq('group_jid', groupJid)
    .order('week_start', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`getWeeklySummaries failed: ${error.message}`);
  return (data ?? []) as WeeklySummaryRow[];
}

export interface MessageRow {
  sender_name: string | null;
  content: string;
  message_type: string;
  message_ts: string;
}

export interface MessagesPage {
  rows: MessageRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Paginated transcript (newest first). Bounds the read (DoS / cost). */
export async function getMessages(
  groupJid: string,
  page: number,
  pageSize = 50,
): Promise<MessagesPage> {
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const { data, error, count } = await supabaseAdmin
    .from('messages')
    .select('sender_name, content, message_type, message_ts', { count: 'exact' })
    .eq('group_jid', groupJid)
    .order('message_ts', { ascending: false })
    .range(from, to);
  if (error) throw new Error(`getMessages failed: ${error.message}`);
  const total = count ?? 0;
  return {
    rows: (data ?? []) as MessageRow[],
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}
