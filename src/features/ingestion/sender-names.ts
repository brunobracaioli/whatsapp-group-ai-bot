import { sameUser, mentionKey } from '../whatsapp/message.js';

/**
 * Pure sender-name resolution, kept free of the Supabase/env imports in
 * `repository.ts` so the matching logic is unit-testable without booting the
 * infra clients. The DB wrapper (`getSenderNamesByJids`) lives in the repository
 * and delegates here.
 */

/** The columns the matcher needs from a stored message row. */
export interface SenderRow {
  sender_jid: string;
  sender_name: string | null;
}

/**
 * Resolve each requested JID to a display name from `rows` (assumed newest-first),
 * keyed by the mention user-part so callers can match `@<number>` body tokens
 * directly. The first (newest) non-empty name for a JID wins; unresolved JIDs are
 * simply absent.
 */
export function pickNamesForJids(rows: SenderRow[], jids: string[]): Map<string, string> {
  const resolved = new Map<string, string>();
  if (jids.length === 0) return resolved;
  for (const row of rows) {
    const name = row.sender_name?.trim();
    if (!name) continue;
    for (const jid of jids) {
      const key = mentionKey(jid);
      if (!resolved.has(key) && sameUser(row.sender_jid, jid)) resolved.set(key, name);
    }
    if (resolved.size === jids.length) break;
  }
  return resolved;
}
