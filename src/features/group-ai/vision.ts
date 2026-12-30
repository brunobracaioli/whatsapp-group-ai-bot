import type { WAMessage, proto } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import type { VisionImage, VisionMediaType } from '../../infra/anthropic.js';
import { downloadMedia } from '../whatsapp/media.js';
import { getImageMessage } from '../whatsapp/message.js';
import { getContextInfo } from './mention.js';

const log = logger.child({ module: 'group-ai-vision' });

const SUPPORTED: Record<string, VisionMediaType> = {
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/png': 'image/png',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
};

function maxImageBytes(): number {
  return env.VISION_MAX_IMAGE_MB * 1024 * 1024;
}

/** Map a WhatsApp mimetype to a Claude-supported one; default JPEG (WA re-encodes to it). */
function normalizeMediaType(mimetype: string | null | undefined): VisionMediaType {
  const base = mimetype?.split(';')[0]?.trim().toLowerCase() ?? '';
  return SUPPORTED[base] ?? 'image/jpeg';
}

/** Declared file size in bytes (handles Baileys `Long`), or null if absent. */
function declaredBytes(len: proto.Message.IImageMessage['fileLength']): number | null {
  if (len == null) return null;
  return typeof len === 'number' ? len : len.toNumber();
}

/** True if the image is within the configured size cap (cost / DoS guard). */
function withinSizeCap(bytes: number, where: 'declared' | 'downloaded'): boolean {
  if (bytes > maxImageBytes()) {
    log.warn(
      { bytes, cap: maxImageBytes(), where },
      'image exceeds VISION_MAX_IMAGE_MB — skipping vision',
    );
    return false;
  }
  return true;
}

/** Validate the size cap, then encode to a base64 VisionImage (or null). */
function toVisionImage(buffer: Buffer, image: proto.Message.IImageMessage): VisionImage | null {
  if (!withinSizeCap(buffer.length, 'downloaded')) return null;
  const media_type = normalizeMediaType(image.mimetype);
  log.info({ media_type, bytes: buffer.length }, 'image ready for vision');
  return { media_type, data: buffer.toString('base64') };
}

/**
 * Resolve the image a mention is about (SPEC Slice C) — vision is mention-only
 * and on-demand (never ingested). Two shapes are supported:
 *   A) the mention is an image WITH a caption tagging the bot (inline);
 *   B) the mention is a text reply that quotes a prior image.
 * Returns a base64 VisionImage, or null when vision is off / there is no image /
 * the image is over the cap / on any download failure. Never throws — a vision
 * failure must degrade to a text-only reply, not drop the response.
 */
export async function resolveMentionImage(msg: WAMessage): Promise<VisionImage | null> {
  if (!env.VISION_ENABLED) return null;

  // A) inline image (with caption tagging the bot).
  const inline = getImageMessage(msg.message);
  if (inline) {
    const declared = declaredBytes(inline.fileLength);
    if (declared !== null && !withinSizeCap(declared, 'declared')) return null;
    try {
      const buffer = await downloadMedia(inline, 'image', maxImageBytes());
      return toVisionImage(buffer, inline);
    } catch (err) {
      log.error({ err, key: msg.key }, 'inline image download failed');
      return null;
    }
  }

  // B) quoted image (text reply tagging the bot). No own `key` → content download.
  const quoted = getImageMessage(getContextInfo(msg)?.quotedMessage);
  if (quoted) {
    const declared = declaredBytes(quoted.fileLength);
    if (declared !== null && !withinSizeCap(declared, 'declared')) return null;
    try {
      const buffer = await downloadMedia(quoted, 'image', maxImageBytes());
      return toVisionImage(buffer, quoted);
    } catch (err) {
      log.error({ err, key: msg.key }, 'quoted image download failed');
      return null;
    }
  }

  return null;
}
