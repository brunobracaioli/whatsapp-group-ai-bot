import { sameUser } from '../whatsapp/message.js';

/**
 * Whether an inbound message is an admin command from the owner — the ONLY
 * channel accepted for group-admin commands (SPEC Slice F).
 *
 * Structural authz, not text parsing. A `@g.us` chat is never the admin channel
 * (prompt-injection defense — a member can't self-approve by typing `/ativar` in
 * the group). Then:
 *
 * - **Self-chat** (owner uses the bot's own device — the single-number setup):
 *   the chat is one of the bot's own JIDs, matched against `botJids`. This MUST
 *   come before any `ownerJid` comparison: WhatsApp v7 keys the "message
 *   yourself" chat by the bot's **LID** (`…@lid`), while `BOT_OWNER_JID` is
 *   configured as the **PN** (`…@s.whatsapp.net`) — and `sameUser` treats PN and
 *   LID as distinct namespaces, so `sameUser(remoteJid, ownerJid)` is false there.
 *   `botJids` carries both namespaces, so it matches. Such a message is
 *   `fromMe=true` and only the bot's own account can produce it → accept
 *   `fromMe=true`. (The bot's own self-sends — weekly summary, discovery notice —
 *   are `fromMe=true` too but never start with `/`, so the command parser drops
 *   them.)
 * - **Separate owner number**: a genuine inbound DM → require
 *   `sameUser(remoteJid, ownerJid)` and `fromMe=false`.
 */
export function isOwnerCommand(params: {
  remoteJid: string | null | undefined;
  fromMe: boolean | null | undefined;
  ownerJid: string;
  /** The bot's own normalized JIDs (PN + LID), from `botJids(sock)`. */
  botJids: Set<string>;
}): boolean {
  const { remoteJid, fromMe, ownerJid, botJids } = params;
  if (!remoteJid) return false;
  if (remoteJid.endsWith('@g.us')) return false; // a group — never the admin channel

  // Self-chat (owner == bot): the chat is the bot's own JID (PN or LID). Checked
  // before the ownerJid comparison because the self-chat is LID-keyed while
  // ownerJid is the PN — they don't match under `sameUser`.
  const isSelfChat = [...botJids].some((j) => sameUser(j, remoteJid));
  if (isSelfChat) return fromMe === true;

  // Separate owner number: a real inbound DM from the owner, never the bot's send.
  if (!sameUser(remoteJid, ownerJid)) return false;
  return !fromMe;
}
