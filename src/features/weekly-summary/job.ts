import type { WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { completeText } from '../../infra/anthropic.js';
import { getEnabledGroups } from '../ingestion/repository.js';
import { getDailySummariesInRange } from '../daily-summary/repository.js';
import { ymdInTz, addDays, formatDate } from '../../shared/datetime.js';
import { upsertWeeklySummary } from './repository.js';
import { WEEKLY_SUMMARY_SYSTEM_PROMPT, buildWeeklyUserPrompt } from './prompt.js';

const log = logger.child({ module: 'weekly-summary' });
// Ceiling, not a target. Thinking tokens count towards it, so leave headroom.
const MAX_WEEKLY_TOKENS = 4096;

/**
 * Consolidate the last 7 daily summaries per group into a weekly summary
 * (SPEC Slice E). Derived from `daily_summaries`, NEVER raw `messages`.
 * Week window = the 7 calendar days before today (SP). Groups with no daily
 * in the window are skipped.
 *
 * `sock` delivers to `deliver_to` (default owner DM via BOT_OWNER_JID).
 */
export async function runWeeklySummary(sock: WASocket | null, now: Date = new Date()): Promise<void> {
  const tz = env.TZ;
  const today = ymdInTz(now, tz);
  const weekStart = addDays(today, -7);
  const weekEnd = addDays(today, -1);
  const weekStartStr = formatDate(weekStart);
  const weekEndStr = formatDate(weekEnd);

  const groups = await getEnabledGroups();
  log.info({ weekStartStr, weekEndStr, groupCount: groups.length }, 'running weekly summary');

  for (const group of groups) {
    try {
      const dailies = await getDailySummariesInRange(group.group_jid, weekStartStr, weekEndStr);
      if (dailies.length === 0) {
        log.info({ group: group.group_jid }, 'no daily summaries — skipping');
        continue;
      }

      const content = await completeText({
        model: env.WEEKLY_MODEL,
        system: WEEKLY_SUMMARY_SYSTEM_PROMPT,
        user: buildWeeklyUserPrompt(weekStartStr, weekEndStr, dailies),
        maxTokens: MAX_WEEKLY_TOKENS,
      });
      if (!content) {
        log.warn({ group: group.group_jid }, 'empty weekly summary — skipping persist');
        continue;
      }

      await upsertWeeklySummary({
        group_jid: group.group_jid,
        week_start: weekStartStr,
        week_end: weekEndStr,
        content,
        model: env.WEEKLY_MODEL,
      });

      const deliverTo = group.deliver_to ?? env.BOT_OWNER_JID;
      if (sock && deliverTo) {
        await sock
          .sendMessage(deliverTo, {
            text: `🗓️ Resumo semanal (${weekStartStr} a ${weekEndStr}):\n\n${content}`,
          })
          .catch((err) => log.error({ err, deliverTo }, 'weekly delivery failed'));
      }

      log.info({ group: group.group_jid, dailyCount: dailies.length }, 'weekly summary stored');
    } catch (err) {
      log.error({ err, group: group.group_jid }, 'weekly summary failed for group');
    }
  }
}
