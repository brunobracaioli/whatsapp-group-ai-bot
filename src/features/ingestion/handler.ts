import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { logger } from '../../config/logger.js';
import { AUDIO_PREFIX, extractText, getAudioMessage, toMessageDate } from '../whatsapp/message.js';
import { insertMessage, isTargetEnabled } from './repository.js';
import { transcribeAudio } from './transcription.js';

const log = logger.child({ module: 'ingestion' });

// Log each non-enabled group JID once (deduped per process) for visibility.
// Actual onboarding (register pending + notify owner) is the group-admin slice's
// job; ingestion just declines to persist until the group is enabled.
const seenUnregisteredGroups = new Set<string>();

/**
 * Persist a single inbound group message (SPEC Slice B). Returns true if it
 * was a text message in an enabled target group (and thus persisted/attempted).
 *
 * Filters: skip `fromMe`, require `@g.us`, require an enabled target group,
 * require extractable text OR a transcribable voice note. Idempotent on
 * `(group_jid, msg_id)`.
 */
export async function ingestMessage(sock: WASocket, msg: WAMessage): Promise<boolean> {
  if (msg.key.fromMe) return false;

  const groupJid = msg.key.remoteJid;
  if (!groupJid || !groupJid.endsWith('@g.us')) return false;

  if (!(await isTargetEnabled(groupJid))) {
    if (!seenUnregisteredGroups.has(groupJid)) {
      seenUnregisteredGroups.add(groupJid);
      log.info(
        { groupJid, sender: msg.pushName ?? null },
        'message from non-enabled group — pending owner approval (see group-admin)',
      );
    }
    return false;
  }

  let content = extractText(msg.message);
  let messageType: 'text' | 'audio' = 'text';

  // Non-text: transcribe voice notes so audio reaches context + summaries.
  if (!content && getAudioMessage(msg.message)) {
    const transcript = await transcribeAudio(sock, msg);
    if (transcript) {
      content = `${AUDIO_PREFIX}${transcript}`;
      messageType = 'audio';
    }
  }

  if (!content) return false;

  const msgId = msg.key.id;
  if (!msgId) return false;

  await insertMessage({
    group_jid: groupJid,
    msg_id: msgId,
    sender_jid: msg.key.participant ?? msg.key.participantAlt ?? '',
    sender_name: msg.pushName ?? null,
    content,
    message_type: messageType,
    message_ts: toMessageDate(msg.messageTimestamp),
  });
  return true;
}

/**
 * Register the ingestion handler on a socket. Only `type === 'notify'` (live
 * messages) is ingested; `'append'` is history backfill and skipped (P3).
 */
export function registerIngestion(sock: WASocket): void {
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      ingestMessage(sock, msg).catch((err) => log.error({ err, key: msg.key }, 'ingestion failed'));
    }
  });
}
