import type { WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

const log = logger.child({ module: 'wa-pairing' });

/**
 * First-boot pairing (SPEC Slice A). Requests an 8-digit pairing code for
 * `WA_PHONE_NUMBER` and logs it prominently — a QR is unusable in `docker compose logs`.
 * Enter it in WhatsApp → Settings → Linked devices → Link with phone number.
 *
 * MUST be called only once the socket is ready for registration (i.e. after a
 * `qr` event fires), otherwise the WebSocket isn't open yet and the request
 * fails with "Connection Closed". Never throws — returns whether it succeeded
 * so the caller can retry on the next `qr` without crashing the process.
 */
export async function logPairingCode(sock: WASocket): Promise<boolean> {
  try {
    const code = await sock.requestPairingCode(env.WA_PHONE_NUMBER);
    const pretty = code.match(/.{1,4}/g)?.join('-') ?? code;
    log.warn(
      { phone: env.WA_PHONE_NUMBER },
      `>>> WHATSAPP PAIRING CODE: ${pretty} — enter in WhatsApp > Linked devices > Link with phone number <<<`,
    );
    return true;
  } catch (err) {
    log.error({ err }, 'failed to request pairing code — will retry on next qr');
    return false;
  }
}
