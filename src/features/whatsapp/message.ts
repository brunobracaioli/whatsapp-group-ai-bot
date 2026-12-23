import { jidNormalizedUser, type WAMessage, type WASocket, type proto } from '@whiskeysockets/baileys';

/**
 * Shared parsing for inbound WhatsApp messages. Centralises the v7 gotchas:
 * unwrapping ephemeral/view-once envelopes, safe `Long` timestamp conversion,
 * and LID-aware identity — so ingestion and group-ai agree on the same logic.
 */

type MessageContent = proto.IMessage;

/**
 * Prefix for transcribed voice notes stored/used as text, so the group-AI
 * context and the daily/weekly summaries know the line was spoken, not typed.
 */
export const AUDIO_PREFIX = '[áudio] ';

/** Unwrap disappearing/view-once envelopes to reach the real message content. */
export function unwrapMessage(message: MessageContent | null | undefined): MessageContent | null {
  if (!message) return null;
  return (
    message.ephemeralMessage?.message ??
    message.viewOnceMessage?.message ??
    message.viewOnceMessageV2?.message ??
    message.viewOnceMessageV2Extension?.message ??
    message.documentWithCaptionMessage?.message ??
    message
  );
}

/** Extract plain text from a message, or null for non-text/media (MVP scope). */
export function extractText(message: MessageContent | null | undefined): string | null {
  const m = unwrapMessage(message);
  if (!m) return null;
  const text = m.conversation ?? m.extendedTextMessage?.text;
  return text && text.trim().length > 0 ? text : null;
}

/**
 * The `audioMessage` of a (possibly wrapped) message, or null. Voice notes
 * (PTT) and regular audio are both `audioMessage` in Baileys — PTT just carries
 * `ptt: true`; there is no separate `pttMessage` field.
 */
export function getAudioMessage(
  message: MessageContent | null | undefined,
): proto.Message.IAudioMessage | null {
  const m = unwrapMessage(message);
  return m?.audioMessage ?? null;
}

/**
 * The `imageMessage` of a (possibly wrapped) message, or null. Used by the
 * group-AI vision path (SPEC Slice C) — images are only processed on mention,
 * never ingested, so there is no equivalent in the ingestion flow.
 */
export function getImageMessage(
  message: MessageContent | null | undefined,
): proto.Message.IImageMessage | null {
  const m = unwrapMessage(message);
  return m?.imageMessage ?? null;
}

/**
 * The caption of an `imageMessage`, trimmed, or null. When the bot is tagged in
 * an image's caption, the caption IS the question — `extractText` is text-only
 * (ingestion scope) and would miss it.
 */
export function getImageCaption(message: MessageContent | null | undefined): string | null {
  const caption = getImageMessage(message)?.caption;
  return caption && caption.trim().length > 0 ? caption.trim() : null;
}

/**
 * The `documentMessage` of a (possibly wrapped) message, or null. Used by the
 * group-AI PDF path (SPEC Slice C) — documents are only processed on mention,
 * never ingested, so there is no equivalent in the ingestion flow. The
 * `documentWithCaptionMessage` envelope is already unwrapped by `unwrapMessage`.
 */
export function getDocumentMessage(
  message: MessageContent | null | undefined,
): proto.Message.IDocumentMessage | null {
  const m = unwrapMessage(message);
  return m?.documentMessage ?? null;
}

/**
 * The caption of a `documentMessage`, trimmed, or null. When the bot is tagged
 * in a document's caption, the caption IS the question — `extractText` is
 * text-only (ingestion scope) and would miss it.
 */
export function getDocumentCaption(message: MessageContent | null | undefined): string | null {
  const caption = getDocumentMessage(message)?.caption;
  return caption && caption.trim().length > 0 ? caption.trim() : null;
}

/**
 * Convert Baileys `messageTimestamp` (number | Long | undefined, in seconds)
 * to a JS Date. Never `new Date(messageTimestamp)` directly — a `Long` yields
 * garbage. Falls back to now if absent.
 */
export function toMessageDate(ts: WAMessage['messageTimestamp']): Date {
  if (ts == null) return new Date();
  const seconds = typeof ts === 'number' ? ts : ts.toNumber();
  return new Date(seconds * 1000);
}

/**
 * Whether two JIDs refer to the same WhatsApp user, ignoring device/agent
 * suffixes (`:N`). Both are normalized with `jidNormalizedUser` before
 * comparison — necessary because `messages.sender_jid` is stored raw (may carry
 * a device suffix) while a quoted message's author (`contextInfo.participant`)
 * may not. Note: PN (`@s.whatsapp.net`) and LID (`@lid`) are distinct namespaces
 * and will NOT match each other.
 */
export function sameUser(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return jidNormalizedUser(a) === jidNormalizedUser(b);
}

/**
 * The body-token key for a JID: its normalized user-part (the digits that appear
 * after `@` in an in-text mention). `jidNormalizedUser` drops any device suffix,
 * so `5511…:3@s.whatsapp.net` and `269…@lid` both reduce to the digits WhatsApp
 * writes into the message text. Used to match `@<number>` tokens to a mention.
 */
export function mentionKey(jid: string): string {
  return jidNormalizedUser(jid).split('@')[0] ?? '';
}

/** The bot's own JIDs — both PN (`@s.whatsapp.net`) and LID (`@lid`) in v7. */
export function botJids(sock: WASocket): Set<string> {
  const ids = new Set<string>();
  if (sock.user?.id) ids.add(jidNormalizedUser(sock.user.id));
  if (sock.user?.lid) ids.add(jidNormalizedUser(sock.user.lid));
  return ids;
}
