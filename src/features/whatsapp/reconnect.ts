import { Boom } from '@hapi/boom';
import { DisconnectReason } from '@whiskeysockets/baileys';
import { logger } from '../../config/logger.js';

const log = logger.child({ module: 'wa-reconnect' });

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 60_000;

export type ReconnectDecision =
  | { action: 'reconnect'; delayMs: number }
  | { action: 'stop'; reason: 'loggedOut' };

/**
 * Decide what to do after a `connection: 'close'` event (SPEC Slice A §4).
 *
 * - `loggedOut` (401) → stop; the device was unlinked and must re-pair.
 * - everything else (incl. `restartRequired`, which fires right after first
 *   pairing) → reconnect with exponential backoff capped at ~60s, plus jitter.
 *
 * `attempt` is the number of consecutive failed reconnects (0-based).
 */
export function decideReconnect(error: unknown, attempt: number): ReconnectDecision {
  const statusCode = (error as Boom | undefined)?.output?.statusCode;

  if (statusCode === DisconnectReason.loggedOut) {
    return { action: 'stop', reason: 'loggedOut' };
  }

  const backoff = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
  const jitter = Math.floor(Math.random() * 1000);
  const delayMs = backoff + jitter;

  log.warn({ statusCode, attempt, delayMs }, 'connection closed — scheduling reconnect');
  return { action: 'reconnect', delayMs };
}
