import type { ScheduledTask } from 'node-cron';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectWhatsApp, type WhatsAppController } from './features/whatsapp/socket.js';
import { registerIngestion } from './features/ingestion/handler.js';
import { registerGroupAi } from './features/group-ai/responder.js';
import { registerGroupAdmin } from './features/group-admin/handler.js';
import { startWatchdog, type Watchdog } from './features/whatsapp/watchdog.js';
import { startScheduler } from './scheduler/cron.js';

const log = logger.child({ module: 'main' });

/**
 * Worker bootstrap (SPEC §4): connect the Baileys socket, register the
 * ingestion + group-AI handlers on every (re)connection, and start the
 * in-process scheduler. Single long-lived process, always-on.
 */
async function main(): Promise<void> {
  log.info({ nodeEnv: env.NODE_ENV, tz: env.TZ }, 'starting whatsapp-group-ai-bot worker');

  const controller: WhatsAppController = await connectWhatsApp((sock) => {
    registerIngestion(sock);
    registerGroupAi(sock);
    registerGroupAdmin(sock); // auto-discovery + owner-DM approval (SPEC Slice F)
  });

  const tasks: ScheduledTask[] = startScheduler(() => controller.current());

  // Liveness watchdog (SPEC Slice A): the reconnect loop only reacts to a
  // `close` event, so a socket that dies silently would never be noticed.
  const watchdog: Watchdog | undefined = env.WATCHDOG_ENABLED
    ? startWatchdog({
        lastEventAt: () => controller.lastEventAt(),
        probe: () => controller.probe(env.WATCHDOG_PROBE_TIMEOUT_S * 1000),
        forceReconnect: () => controller.forceReconnect(),
        exit: () => process.exit(1), // docker compose `restart: unless-stopped` brings it back
        checkIntervalMs: env.WATCHDOG_CHECK_INTERVAL_S * 1000,
        staleAfterMs: env.WATCHDOG_STALE_AFTER_S * 1000,
        maxProbeFailures: env.WATCHDOG_MAX_PROBE_FAILURES,
        log: logger.child({ module: 'wa-watchdog' }),
      })
    : undefined;
  if (!watchdog) log.warn('liveness watchdog disabled (WATCHDOG_ENABLED=false)');

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'received shutdown signal');
    watchdog?.stop();
    for (const task of tasks) void task.stop();
    controller.shutdown(); // sock.end() — never logout()
    // Give in-flight writes a brief moment, then exit.
    setTimeout(() => process.exit(0), 1000);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => log.error({ err }, 'uncaught exception'));
  process.on('unhandledRejection', (reason) => log.error({ reason }, 'unhandled rejection'));

  log.info('worker ready');
}

main().catch((err) => {
  logger.fatal({ err }, 'fatal boot error');
  process.exit(1);
});
