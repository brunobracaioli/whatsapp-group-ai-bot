import { supabase } from '../../infra/supabase.js';
import { logger } from '../../config/logger.js';
import { env } from '../../config/env.js';
import { sameUser } from '../whatsapp/message.js';
import { pickNamesForJids, type SenderRow } from './sender-names.js';

const log = logger.child({ module: 'ingestion-repo' });

/**
 * Upper bound on the recent slice scanned to resolve a sender's name by JID.
 * Best-effort name resolution (not data truncation): if the author has not
 * appeared in the last this-many group messages, callers fall back gracefully
 * to a neutral label. `sender_jid` is unindexed, so we scan in app over rows
 * fetched via the `(group_jid, message_ts)` index.
 */
const RECENT_SENDER_SCAN_LIMIT = 500;

export interface IncomingMessage {
  group_jid: string;
  msg_id: string;
  sender_jid: string;
  sender_name: string | null;
  content: string;
  message_type: 'text' | 'audio';
  message_ts: Date;
}

export interface StoredMessage {
  sender_jid: string;
  sender_name: string | null;
  content: string;
  message_ts: string;
}

/**
 * Idempotent insert keyed on `(group_jid, msg_id)`. A re-delivered message
 * (same key) is silently ignored — no duplicate row (SPEC Slice B).
 */
export async function insertMessage(msg: IncomingMessage): Promise<void> {
  const { error } = await supabase
    .from('messages')
    .upsert(
      {
        group_jid: msg.group_jid,
        msg_id: msg.msg_id,
        sender_jid: msg.sender_jid,
        sender_name: msg.sender_name,
        content: msg.content,
        message_type: msg.message_type,
        message_ts: msg.message_ts.toISOString(),
      },
      { onConflict: 'group_jid,msg_id', ignoreDuplicates: true },
    );
  if (error) throw new Error(`insertMessage failed: ${error.message}`);
}

/** Most-recent `limit` messages for a group, returned in chronological order. */
export async function getRecentMessages(
  groupJid: string,
  limit: number,
): Promise<StoredMessage[]> {
  const { data, error } = await supabase
    .from('messages')
    .select('sender_jid, sender_name, content, message_ts')
    .eq('group_jid', groupJid)
    .order('message_ts', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`getRecentMessages failed: ${error.message}`);
  return (data ?? []).reverse() as StoredMessage[];
}

/**
 * Resolve a sender's display name (`sender_name`) from their JID by matching it
 * against the group's recent messages. `sender_jid` is stored raw and unindexed,
 * so we scan the recent slice newest-first and compare with `sameUser` (which
 * normalizes device suffixes). Returns the most recent non-empty name, or null
 * when the author isn't found in the slice (caller falls back to a neutral
 * label). Used to attribute a quoted third-party message's author (SPEC Slice C).
 */
export async function getSenderNameByJid(
  groupJid: string,
  senderJid: string,
): Promise<string | null> {
  if (!senderJid) return null;
  const { data, error } = await supabase
    .from('messages')
    .select('sender_jid, sender_name')
    .eq('group_jid', groupJid)
    .order('message_ts', { ascending: false })
    .limit(RECENT_SENDER_SCAN_LIMIT);
  if (error) throw new Error(`getSenderNameByJid failed: ${error.message}`);
  for (const row of (data ?? []) as Pick<StoredMessage, 'sender_jid' | 'sender_name'>[]) {
    const name = row.sender_name?.trim();
    if (name && sameUser(row.sender_jid, senderJid)) return name;
  }
  return null;
}

/**
 * Batched JID → display-name resolution for a group, in a **single** query over
 * the recent slice (vs. one query per JID with {@link getSenderNameByJid}). The
 * returned map is keyed by mention user-part, so a caller can rewrite `@<number>`
 * tokens in a message directly. Empty input → no query. Used to resolve in-text
 * mentions on the live question (SPEC Slice C) at O(1) DB reads regardless of how
 * many people a single message tags. The pure matcher is {@link pickNamesForJids}.
 */
export async function getSenderNamesByJids(
  groupJid: string,
  jids: string[],
): Promise<Map<string, string>> {
  if (jids.length === 0) return new Map();
  const { data, error } = await supabase
    .from('messages')
    .select('sender_jid, sender_name')
    .eq('group_jid', groupJid)
    .order('message_ts', { ascending: false })
    .limit(RECENT_SENDER_SCAN_LIMIT);
  if (error) throw new Error(`getSenderNamesByJids failed: ${error.message}`);
  return pickNamesForJids((data ?? []) as SenderRow[], jids);
}

/**
 * All messages with `message_ts` in `[from, to)`, chronological.
 *
 * Paginated via `.range()` so the **entire** window is read regardless of the
 * PostgREST server-side `max-rows` cap (a plain `SELECT` without a range is
 * silently truncated — commonly at 1000 rows — which would summarise only part
 * of a busy day). The loop advances by the number of rows actually returned and
 * stops on the first empty page, so it is correct even if the server caps a page
 * below `pageSize`.
 */
export async function getMessagesInWindow(
  groupJid: string,
  from: Date,
  to: Date,
): Promise<StoredMessage[]> {
  const pageSize = env.SUMMARY_FETCH_PAGE_SIZE;
  const all: StoredMessage[] = [];
  for (let offset = 0; ; ) {
    const { data, error } = await supabase
      .from('messages')
      .select('sender_jid, sender_name, content, message_ts')
      .eq('group_jid', groupJid)
      .gte('message_ts', from.toISOString())
      .lt('message_ts', to.toISOString())
      .order('message_ts', { ascending: true })
      .order('id', { ascending: true }) // stable tiebreaker for equal timestamps
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(`getMessagesInWindow failed: ${error.message}`);
    const page = (data ?? []) as StoredMessage[];
    all.push(...page);
    if (page.length === 0) break;
    offset += page.length;
  }
  return all;
}

export interface TargetGroup {
  group_jid: string;
  name: string | null;
  enabled: boolean;
  ai_enabled: boolean;
  deliver_to: string | null;
  /** Per-group persona override (SPEC Slice G). NULL → global persona → default. */
  custom_instructions: string | null;
}

let targetCache: { at: number; groups: Map<string, TargetGroup> } | null = null;
const TARGET_CACHE_TTL_MS = 60_000;

async function loadTargets(): Promise<Map<string, TargetGroup>> {
  const now = Date.now();
  if (targetCache && now - targetCache.at < TARGET_CACHE_TTL_MS) {
    return targetCache.groups;
  }
  const { data, error } = await supabase
    .from('target_groups')
    .select('group_jid, name, enabled, ai_enabled, deliver_to, custom_instructions');
  if (error) throw new Error(`loadTargets failed: ${error.message}`);
  const groups = new Map<string, TargetGroup>();
  for (const g of (data ?? []) as TargetGroup[]) groups.set(g.group_jid, g);
  targetCache = { at: now, groups };
  return groups;
}

/** Whether a group is configured and `enabled` for ingestion. */
export async function isTargetEnabled(groupJid: string): Promise<boolean> {
  const groups = await loadTargets();
  return groups.get(groupJid)?.enabled === true;
}

/** A group's config (cached), or null if not a target. */
export async function getTargetGroup(groupJid: string): Promise<TargetGroup | null> {
  const groups = await loadTargets();
  return groups.get(groupJid) ?? null;
}

/** All ingestion-enabled groups. */
export async function getEnabledGroups(): Promise<TargetGroup[]> {
  const groups = await loadTargets();
  return [...groups.values()].filter((g) => g.enabled);
}

/** Invalidate the target-group cache (e.g. after config changes). */
export function invalidateTargetCache(): void {
  targetCache = null;
  log.debug('target group cache invalidated');
}
