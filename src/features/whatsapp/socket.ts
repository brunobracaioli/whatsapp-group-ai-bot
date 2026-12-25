import makeWASocket, {
  Browsers,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  type WASocket,
  type WAVersion,
} from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { useSupabaseAuthState, wipeAuthState } from './auth-state.js';
import { logPairingCode } from './pairing.js';
import { createPairingGate, resetUnfinishedPairing } from './pairing-state.js';
import { decideReconnect } from './reconnect.js';

const log = logger.child({ module: 'wa-socket' });

// Pinned fallback if `fetchLatestBaileysVersion` can't reach WhatsApp at boot.
const FALLBACK_VERSION: WAVersion = [2, 3000, 1023223821];

/** Registers event handlers on a freshly-created socket (ingestion, group-ai). */
export type HandlerRegistrar = (sock: WASocket) => void;

export interface WhatsAppController {
  /** The currently live socket (replaced on each reconnect). */
  current(): WASocket;
  /** Graceful shutdown — `sock.end()`, never `logout()`. */
  shutdown(): void;
  /** Epoch ms of the last event seen on any socket (liveness watchdog input). */
  lastEventAt(): number;
  /**
   * Active round-trip to the WhatsApp servers, used to tell a quiet socket from
   * a dead one. Queries our OWN number — no presence change, no third party
   * touched. Resolves `false` on timeout or error.
   */
  probe(timeoutMs: number): Promise<boolean>;
  /**
   * Force the current socket closed so the existing `connection.update` close
   * path reconnects it with backoff. Used by the watchdog, never on shutdown.
   */
  forceReconnect(): void;
}

async function resolveVersion(): Promise<WAVersion> {
  try {
    const { version } = await fetchLatestBaileysVersion();
    return version;
  } catch (err) {
    log.warn({ err, fallback: FALLBACK_VERSION }, 'fetchLatestBaileysVersion failed — using fallback');
    return FALLBACK_VERSION;
  }
}

/**
 * Connect the Baileys linked-device socket and keep it alive (SPEC Slice A).
 * Manages the full reconnect loop: each (re)connection builds a new socket,
 * re-attaches handlers, and decides reconnect-vs-stop on close.
 */
export async function connectWhatsApp(registerHandlers: HandlerRegistrar): Promise<WhatsAppController> {
  const { state, saveCreds } = await useSupabaseAuthState();
  const version = await resolveVersion();
  log.info({ version }, 'using WhatsApp web version');

  let sock: WASocket;
  let attempt = 0;
  let stopped = false;
  // Refreshed by EVERY socket event — the watchdog's passive liveness signal.
  let lastEventAt = Date.now();

  const start = async (): Promise<void> => {
    if (resetUnfinishedPairing(state.creds)) log.warn('previous pairing never completed — starting a new one');
    const pairingGate = createPairingGate();
    sock = makeWASocket({
      version,
      logger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger),
      },
      browser: Browsers.appropriate('Chrome'),
      syncFullHistory: false, // P3: history sync unreliable — capture forward only
      markOnlineOnConnect: false, // lower presence footprint (ban hygiene)
    });

    // `process` receives EVERY event type in one hook, so the liveness signal
    // never goes stale just because we forgot to enumerate an event.
    sock.ev.process(() => {
      lastEventAt = Date.now();
    });

    sock.ev.on('creds.update', () => {
      void saveCreds();
    });

    registerHandlers(sock);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      // The `qr` event signals the socket reached the registration step and the
      // WebSocket is open — the only safe moment to request a pairing code
      // (requesting earlier throws "Connection Closed"). Request ONE code per
      // socket: a new request invalidates the code the user may be typing. When
      // the QR refs run out the socket closes and the reconnect offers a new code.
      if (qr && !sock.authState.creds.registered && pairingGate.tryAcquire()) {
        void logPairingCode(sock).then((ok) => {
          if (!ok) pairingGate.release();
        });
      }

      if (connection === 'open') {
        attempt = 0;
        log.info({ user: sock.user?.id }, 'connection open');
        return;
      }

      if (connection === 'close') {
        if (stopped) return;
        const decision = decideReconnect(lastDisconnect?.error, attempt);

        // A `loggedOut` close BEFORE the device is registered is not a real
        // logout — WhatsApp just expired an unused pairing code. Wiping + exiting
        // would restart the machine and rotate the code every few minutes,
        // making pairing nearly impossible. Only treat it as terminal once the
        // device is actually registered.
        if (decision.action === 'stop' && sock.authState.creds.registered) {
          log.error('logged out — wiping auth state, re-pairing required');
          void wipeAuthState().finally(() => process.exit(1));
          return;
        }

        // Reconnect in-process: a normal reconnect, or a pre-registration
        // loggedOut (lapsed pairing code). Re-pair quickly so a fresh code is
        // available with minimal gap.
        const delayMs = decision.action === 'reconnect' ? decision.delayMs : 2000;
        attempt += 1;
        setTimeout(() => {
          void start();
        }, delayMs);
      }
    });
  };

  await start();

  return {
    current: () => sock,
    shutdown: () => {
      stopped = true;
      log.info('shutting down socket (sock.end)');
      sock.end(undefined);
    },
    lastEventAt: () => lastEventAt,
    probe: async (timeoutMs: number) => {
      try {
        await Promise.race([
          sock.onWhatsApp(env.WA_PHONE_NUMBER),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('probe timeout')), timeoutMs).unref?.(),
          ),
        ]);
        // We assert the ROUND-TRIP, not the payload: any resolved answer proves
        // the socket is talking to WhatsApp. Asserting a shape here would turn
        // an unexpected-but-harmless reply into a false "socket dead".
        return true;
      } catch (err) {
        log.warn({ err }, 'liveness probe failed');
        return false;
      }
    },
    forceReconnect: () => {
      // `end()` emits `connection.update` close, which the existing handler
      // turns into a backoff reconnect. `stopped` stays false on purpose.
      log.warn('watchdog forcing socket reconnect');
      sock.end(new Error('watchdog: socket appears dead'));
    },
  };
}
