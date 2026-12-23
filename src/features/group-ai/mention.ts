import { jidNormalizedUser, type WAMessage, type proto } from '@whiskeysockets/baileys';
import { unwrapMessage } from '../whatsapp/message.js';

/**
 * Structural mention detection (SPEC Slice C). Checks `contextInfo.mentionedJid`
 * against the bot's own JID set — never parses message text.
 *
 * v7 LID gotcha: in LID-addressed groups `mentionedJid` entries are `@lid`
 * while `sock.user.id` is a PN. The caller must pass BOTH ids (see `botJids`),
 * or mentions silently miss.
 */
export function isMentioned(msg: WAMessage, botJidSet: Set<string>): boolean {
  if (botJidSet.size === 0) return false;
  const ctx = getContextInfo(msg);
  const mentioned = ctx?.mentionedJid ?? [];
  return mentioned.some((jid) => botJidSet.has(jidNormalizedUser(jid)));
}

/**
 * Structural "is this a reply to one of the bot's own messages?" detection,
 * mirroring `isMentioned`. A WhatsApp reply carries the quoted message's author
 * in `contextInfo.participant`, so a reply to the bot is detectable without
 * storing the bot's sent-message IDs.
 *
 * Same v7 LID gotcha as mentions: `participant` may be `@lid` while
 * `sock.user.id` is a PN — the caller must pass BOTH ids (see `botJids`).
 */
export function isReplyToBot(msg: WAMessage, botJidSet: Set<string>): boolean {
  if (botJidSet.size === 0) return false;
  const participant = getContextInfo(msg)?.participant;
  if (!participant) return false;
  return botJidSet.has(jidNormalizedUser(participant));
}

/** The `contextInfo` of a (possibly wrapped) message, if any. */
export function getContextInfo(msg: WAMessage): proto.IContextInfo | null | undefined {
  const m = unwrapMessage(msg.message);
  // Text mentions carry contextInfo on the extendedTextMessage; an image or a
  // document (PDF) sent with a caption that tags the bot carries it on the
  // imageMessage / documentMessage instead — without these fallbacks such
  // mentions are silently missed (SPEC Slice C).
  return (
    m?.extendedTextMessage?.contextInfo ??
    m?.imageMessage?.contextInfo ??
    m?.documentMessage?.contextInfo
  );
}

/** Plain text of the quoted message when the mention is a reply, else null. */
export function getQuotedText(msg: WAMessage): string | null {
  const quoted = getContextInfo(msg)?.quotedMessage;
  if (!quoted) return null;
  const unwrapped = unwrapMessage(quoted);
  const text = unwrapped?.conversation ?? unwrapped?.extendedTextMessage?.text;
  return text && text.trim().length > 0 ? text : null;
}
