import {
  downloadContentFromMessage,
  downloadMediaMessage,
  type WAMessage,
  type WASocket,
  type proto,
} from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import type { PdfDocument } from '../../infra/anthropic.js';
import { getDocumentMessage } from '../whatsapp/message.js';
import { getContextInfo } from './mention.js';
import { classifyPdf, type PdfCaps, type PdfMeta } from './pdf-policy.js';

const log = logger.child({ module: 'group-ai-document' });

function caps(): PdfCaps {
  return { maxBytes: env.DOC_MAX_MB * 1024 * 1024, maxPages: env.DOC_MAX_PAGES };
}

/** Declared file size in bytes (handles Baileys `Long`), or null if absent. */
function declaredBytes(len: proto.Message.IDocumentMessage['fileLength']): number | null {
  if (len == null) return null;
  return typeof len === 'number' ? len : len.toNumber();
}

/** Normalize a Baileys document message to the pure-policy metadata shape. */
function metaOf(doc: proto.Message.IDocumentMessage): PdfMeta {
  return {
    mimetype: doc.mimetype ?? null,
    fileLength: declaredBytes(doc.fileLength),
    pageCount: doc.pageCount ?? null,
  };
}

async function streamToBuffer(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * Outcome of resolving the PDF a mention is about:
 *   - `ok`        → a base64 PDF within caps, ready for Claude;
 *   - `too_large` → a PDF over the byte/page cap (the responder replies asking
 *                   for a smaller file — never silently dropped);
 *   - `none`      → no document, a non-PDF document (allowlist), documents
 *                   disabled, or a download failure (degrade to a normal reply).
 */
export type PdfResolution =
  | { status: 'ok'; doc: PdfDocument }
  | { status: 'too_large' }
  | { status: 'none' };

/** Re-validate the downloaded size, then encode to a base64 PdfDocument. */
function toResolution(buffer: Buffer, document: proto.Message.IDocumentMessage): PdfResolution {
  // A poisoned `fileLength` could understate the real bytes — re-check after
  // download (mirror of the vision path; STRIDE Denial of Service).
  if (buffer.length > caps().maxBytes) {
    log.warn(
      { bytes: buffer.length, cap: caps().maxBytes },
      'pdf exceeds DOC_MAX_MB after download — rejecting',
    );
    return { status: 'too_large' };
  }
  log.info(
    { bytes: buffer.length, pages: document.pageCount ?? null },
    'pdf ready for analysis',
  );
  return {
    status: 'ok',
    doc: { data: buffer.toString('base64'), filename: document.fileName ?? null },
  };
}

/**
 * Resolve the PDF a mention is about (SPEC Slice C) — document understanding is
 * mention-only and on-demand, exactly like vision: the PDF is never ingested,
 * persisted, or summarized. Two shapes are supported:
 *   A) the mention is a PDF WITH a caption tagging the bot (inline);
 *   B) the mention is a text reply that quotes a prior PDF.
 * Caps and the mimetype allowlist are enforced on metadata BEFORE downloading.
 * Never throws — any failure degrades to `{ status: 'none' }` (a normal reply).
 */
export async function resolveMentionPdf(sock: WASocket, msg: WAMessage): Promise<PdfResolution> {
  if (!env.DOC_ENABLED) return { status: 'none' };

  // A) inline PDF (with a caption tagging the bot).
  const inline = getDocumentMessage(msg.message);
  if (inline) {
    const decision = classifyPdf(metaOf(inline), caps());
    if (decision === 'too_large') return { status: 'too_large' };
    if (decision === 'none') return { status: 'none' };
    try {
      const buffer = (await downloadMediaMessage(msg, 'buffer', {}, {
        logger,
        reuploadRequest: sock.updateMediaMessage,
      })) as Buffer;
      return toResolution(buffer, inline);
    } catch (err) {
      log.error({ err, key: msg.key }, 'inline pdf download failed');
      return { status: 'none' };
    }
  }

  // B) quoted PDF (text reply tagging the bot). No own `key` → content download.
  const quoted = getDocumentMessage(getContextInfo(msg)?.quotedMessage);
  if (quoted) {
    const decision = classifyPdf(metaOf(quoted), caps());
    if (decision === 'too_large') return { status: 'too_large' };
    if (decision === 'none') return { status: 'none' };
    try {
      const stream = await downloadContentFromMessage(quoted, 'document');
      const buffer = await streamToBuffer(stream);
      return toResolution(buffer, quoted);
    } catch (err) {
      log.error({ err, key: msg.key }, 'quoted pdf download failed');
      return { status: 'none' };
    }
  }

  return { status: 'none' };
}
