import type { WAMessage } from '@whiskeysockets/baileys';
import { AUDIO_PREFIX, getAudioMessage } from '../whatsapp/message.js';
import { transcribeQuotedAudio } from '../ingestion/transcription.js';
import { getSenderNameByJid } from '../ingestion/repository.js';
import { getContextInfo, getQuotedText } from './mention.js';

/**
 * The focus of a mention that replies to another message: the quoted text, or
 * — when the reply quotes a voice note — its transcription (prefixed). Returns
 * null when there is no quote or nothing usable. Transcribing here (rather than
 * relying on the ingested copy) closes the race where the just-sent audio is
 * not yet persisted when the mention arrives.
 *
 * Kept apart from the pure structural detection in `mention.ts` because it
 * depends on the (env-coupled) transcription client — keeping `mention.ts`
 * import-light so its detection logic stays unit-testable.
 */
export async function resolveQuotedFocus(msg: WAMessage): Promise<string | null> {
  const text = getQuotedText(msg);
  if (text) return text;

  const quotedAudio = getAudioMessage(getContextInfo(msg)?.quotedMessage);
  if (quotedAudio) {
    const transcript = await transcribeQuotedAudio(quotedAudio);
    if (transcript) return `${AUDIO_PREFIX}${transcript}`;
  }
  return null;
}

/**
 * The display name of the author of the quoted message, when the reply quotes a
 * THIRD party (not the bot). Resolved from the quoted message's author JID
 * (`contextInfo.participant`) against stored messages. Returns null when the
 * quote is the bot's own (labeled elsewhere), there is no quote, or the author
 * cannot be resolved — callers fall back to a neutral focus label.
 */
export async function resolveQuotedAuthorName(
  groupJid: string,
  msg: WAMessage,
  quotedFromBot: boolean,
): Promise<string | null> {
  if (quotedFromBot) return null;
  const participant = getContextInfo(msg)?.participant;
  if (!participant) return null;
  return getSenderNameByJid(groupJid, participant);
}
