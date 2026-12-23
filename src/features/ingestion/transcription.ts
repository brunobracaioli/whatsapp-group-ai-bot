import {
  downloadContentFromMessage,
  downloadMediaMessage,
  type WAMessage,
  type WASocket,
  type proto,
} from '@whiskeysockets/baileys';
import { toFile } from 'openai';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { openai } from '../../infra/openai.js';
import { getAudioMessage } from '../whatsapp/message.js';

const log = logger.child({ module: 'stt' });

/** Whether STT is usable this process (feature on + client constructed). */
function sttReady(): boolean {
  return env.STT_ENABLED && openai !== null;
}

/** Reject audio longer than the configured cap (cost / DoS guard). */
function withinDurationCap(audio: proto.Message.IAudioMessage): boolean {
  const seconds = audio.seconds ?? 0;
  if (seconds > env.STT_MAX_AUDIO_SECONDS) {
    log.warn(
      { seconds, cap: env.STT_MAX_AUDIO_SECONDS },
      'audio exceeds STT_MAX_AUDIO_SECONDS — skipping transcription',
    );
    return false;
  }
  return true;
}

async function streamToBuffer(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Send an audio buffer to OpenAI and return the trimmed transcript, or null. */
async function transcribeBuffer(buffer: Buffer, mimetype: string | null): Promise<string | null> {
  if (openai === null) return null;
  // Voice notes are OGG/Opus; the extension only hints the API at the codec.
  const file = await toFile(buffer, 'audio.ogg', { type: mimetype ?? 'audio/ogg' });
  const result = await openai.audio.transcriptions.create({
    file,
    model: env.STT_MODEL,
    language: env.STT_LANGUAGE,
  });
  const text = result.text?.trim();
  return text && text.length > 0 ? text : null;
}

/**
 * Transcribe the voice note of an inbound message (SPEC Slice B). Returns the
 * transcript text, or null when not audio / STT disabled / over the cap / on
 * failure. Never throws — a transcription failure must not break ingestion.
 */
export async function transcribeAudio(sock: WASocket, msg: WAMessage): Promise<string | null> {
  if (!sttReady()) return null;
  const audio = getAudioMessage(msg.message);
  if (!audio) return null;
  if (!withinDurationCap(audio)) return null;

  try {
    const buffer = (await downloadMediaMessage(msg, 'buffer', {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage,
    })) as Buffer;
    return await transcribeBuffer(buffer, audio.mimetype ?? null);
  } catch (err) {
    log.error({ err, key: msg.key }, 'audio transcription failed');
    return null;
  }
}

/**
 * Transcribe an `audioMessage` lifted from a quoted reply (group-ai focus).
 * Uses `downloadContentFromMessage` since a quoted message has no own `key`.
 * Never throws.
 */
export async function transcribeQuotedAudio(
  audio: proto.Message.IAudioMessage,
): Promise<string | null> {
  if (!sttReady()) return null;
  if (!withinDurationCap(audio)) return null;

  try {
    const stream = await downloadContentFromMessage(audio, 'audio');
    const buffer = await streamToBuffer(stream);
    return await transcribeBuffer(buffer, audio.mimetype ?? null);
  } catch (err) {
    log.error({ err }, 'quoted audio transcription failed');
    return null;
  }
}
