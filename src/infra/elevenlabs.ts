import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * ElevenLabs text-to-speech (SPEC Slice C) — the bot replies with a voice note
 * when the mentioning user explicitly asks for audio. Native `fetch` (the
 * codebase has no HTTP client dep), graceful degradation mirroring the STT path
 * (`features/ingestion/transcription.ts`): never throws — a synthesis failure
 * must fall back to a text reply, not drop the response.
 */

const log = logger.child({ module: 'tts' });

// OGG/Opus is WhatsApp's voice-note codec, so a proper voice note ships without
// any ffmpeg transcoding (the runtime image has none). If a client ever fails
// to play it, switch to 'mp3_44100_64' + audio/mpeg, ptt:false (a plain audio).
const TTS_OUTPUT_FORMAT = 'opus_48000_64';
const TTS_ENDPOINT = 'https://api.elevenlabs.io/v1/text-to-speech';

/** Whether TTS is usable this process (feature on + credentials present). */
function ttsReady(): boolean {
  return env.TTS_ENABLED && !!env.ELEVENLABS_API_KEY && !!env.ELEVENLABS_VOICE_ID;
}

/**
 * Synthesize `text` to an OGG/Opus voice-note buffer, or null when TTS is
 * off / over the char cap / on any failure. Never throws. Logs metadata only
 * (chars, bytes, status) — never the spoken text, the audio bytes, or the key
 * (the key travels in the `xi-api-key` header, which is not logged).
 */
export async function synthesizeSpeech(text: string): Promise<Buffer | null> {
  if (!ttsReady()) return null;

  if (text.length > env.TTS_MAX_CHARS) {
    log.warn({ chars: text.length, cap: env.TTS_MAX_CHARS }, 'reply exceeds TTS_MAX_CHARS — skipping TTS');
    return null;
  }

  try {
    const url = `${TTS_ENDPOINT}/${encodeURIComponent(env.ELEVENLABS_VOICE_ID as string)}?output_format=${TTS_OUTPUT_FORMAT}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': env.ELEVENLABS_API_KEY as string,
        'Content-Type': 'application/json',
        Accept: 'audio/ogg',
      },
      body: JSON.stringify({ text, model_id: env.ELEVENLABS_MODEL_ID }),
    });

    if (!resp.ok) {
      log.error({ status: resp.status }, 'elevenlabs synthesis failed');
      return null;
    }

    const buffer = Buffer.from(await resp.arrayBuffer());
    log.info({ chars: text.length, bytes: buffer.length }, 'speech synthesized');
    return buffer;
  } catch (err) {
    log.error({ err }, 'elevenlabs synthesis error');
    return null;
  }
}
