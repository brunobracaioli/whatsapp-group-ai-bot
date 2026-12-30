import { downloadContentFromMessage, type MediaType } from '@whiskeysockets/baileys';

const WHATSAPP_HOST = /^[a-z0-9.-]+\.whatsapp\.net$/;
const DEFAULT_HOST = 'mmg.whatsapp.net';
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** The media fields of a message. All of them are chosen by whoever sent it. */
export interface MediaSource {
  mediaKey?: Uint8Array | null;
  directPath?: string | null;
  url?: string | null;
}
/** The file passed the limit, whatever size it declared. */
export class MediaTooLargeError extends Error {}
export type MediaStream = (source: MediaSource, type: MediaType, host: string) => Promise<AsyncIterable<Uint8Array>>;

const openStream: MediaStream = ({ mediaKey, directPath }, type, host) =>
  downloadContentFromMessage(
    { mediaKey: mediaKey ?? null, directPath: directPath ?? null },
    type,
    { host, options: { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) } },
  );

/**
 * Where a file may be fetched from. Baileys joins the host and the path that came in the
 * message, so a crafted one would make this server call any address, internal ones included.
 */
export function mediaHost({ directPath, url }: MediaSource): string {
  if (!directPath || !/^\/[^/\\]/.test(directPath)) throw new Error('media without a valid path');
  const host = url && URL.canParse(url) ? new URL(url).host : '';
  return WHATSAPP_HOST.test(host) ? host : DEFAULT_HOST;
}

/**
 * The only way to download received media. Gives up as soon as the file passes the limit: the
 * declared size may lie. Baileys' own re-upload request is not used, because its answer brings a
 * new path that would also need this check.
 */
export async function downloadMedia(
  source: MediaSource, type: MediaType, maxBytes: number, open: MediaStream = openStream,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of await open(source, type, mediaHost(source))) {
    size += chunk.length;
    if (size > maxBytes) throw new MediaTooLargeError('media over the limit'); // leaving the loop ends the stream
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
