import cron, { type ScheduledTask } from 'node-cron';
import type { WASocket } from '@whiskeysockets/baileys';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { runDailySummary } from '../features/daily-summary/job.js';
import { runWeeklySummary } from '../features/weekly-summary/job.js';

const log = logger.child({ module: 'scheduler' });

// SPEC §1.2 / §7: daily 00:05, weekly Sunday 20:00 — America/Sao_Paulo.
const DAILY_CRON = '5 0 * * *';
const WEEKLY_CRON = '0 20 * * 0';

export type SocketProvider = () => WASocket | null;

/**
 * Register the two in-process cron jobs (SPEC scheduler slice). Jobs read the
 * live socket lazily via `getSock` so reconnects don't leave a stale handle.
 */
export function startScheduler(getSock: SocketProvider): ScheduledTask[] {
  const daily = cron.schedule(
    DAILY_CRON,
    () => {
      log.info('daily cron fired');
      runDailySummary(getSock()).catch((err) => log.error({ err }, 'daily job crashed'));
    },
    { timezone: env.TZ },
  );

  const weekly = cron.schedule(
    WEEKLY_CRON,
    () => {
      log.info('weekly cron fired');
      runWeeklySummary(getSock()).catch((err) => log.error({ err }, 'weekly job crashed'));
    },
    { timezone: env.TZ },
  );

  log.info({ daily: DAILY_CRON, weekly: WEEKLY_CRON, tz: env.TZ }, 'scheduler started');
  return [daily, weekly];
}
