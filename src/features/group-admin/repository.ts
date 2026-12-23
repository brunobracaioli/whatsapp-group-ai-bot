import { supabase } from '../../infra/supabase.js';
import { logger } from '../../config/logger.js';
import { invalidateTargetCache } from '../ingestion/repository.js';

const log = logger.child({ module: 'group-admin-repo' });

/** How the owner can transition a group (SPEC Slice F). */
export type GroupApproval = 'active' | 'rejected' | 'disabled';

/** A target group as shown in the owner's `/grupos` list. */
export interface AdminGroupRow {
  group_jid: string;
  name: string | null;
  enabled: boolean;
  ai_enabled: boolean;
  status: string;
}

/**
 * Register a freshly-discovered group as **pending** (no ingestion, no replies)
 * — idempotent: re-discovery of a group already in `target_groups` is a no-op
 * (the unique `group_jid` + `ignoreDuplicates` guarantee a single row). Returns
 * `true` only when a NEW row was created, so the caller notifies the owner
 * exactly once even under the cache TTL / concurrent messages.
 */
export async function insertPendingGroup(groupJid: string, name: string | null): Promise<boolean> {
  const { data, error } = await supabase
    .from('target_groups')
    .upsert(
      {
        group_jid: groupJid,
        name,
        enabled: false,
        ai_enabled: false,
        status: 'pending',
        discovered_at: new Date().toISOString(),
      },
      { onConflict: 'group_jid', ignoreDuplicates: true },
    )
    .select('group_jid');
  if (error) throw new Error(`insertPendingGroup failed: ${error.message}`);
  const created = (data ?? []).length > 0;
  if (created) invalidateTargetCache(); // so the next handler/cron sees it
  return created;
}

/**
 * Apply an owner decision to a group. `active` enables ingestion + AI; `rejected`
 * disables both and marks the group so discovery never re-notifies; `disabled`
 * pauses an active group (keeps its status). Invalidates the target cache so the
 * change takes effect on the next message/cron without waiting out the TTL.
 */
export async function setGroupApproval(groupJid: string, approval: GroupApproval): Promise<void> {
  const patch =
    approval === 'active'
      ? { status: 'active', enabled: true, ai_enabled: true }
      : approval === 'rejected'
        ? { status: 'rejected', enabled: false, ai_enabled: false }
        : { enabled: false, ai_enabled: false }; // disabled — pause, keep status

  const { error } = await supabase.from('target_groups').update(patch).eq('group_jid', groupJid);
  if (error) throw new Error(`setGroupApproval failed: ${error.message}`);
  invalidateTargetCache();
  log.info({ groupJid, approval }, 'group approval updated');
}

/**
 * All known groups, ordered deterministically (`created_at`, then `group_jid`)
 * so the 1-based index shown by `/grupos` is stable between the listing and the
 * follow-up `/ativar <n>`. Read straight from the DB (not the cache) — the owner
 * needs the current truth.
 */
export async function listGroups(): Promise<AdminGroupRow[]> {
  const { data, error } = await supabase
    .from('target_groups')
    .select('group_jid, name, enabled, ai_enabled, status')
    .order('created_at', { ascending: true })
    .order('group_jid', { ascending: true });
  if (error) throw new Error(`listGroups failed: ${error.message}`);
  return (data ?? []) as AdminGroupRow[];
}
