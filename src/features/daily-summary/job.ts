import type { WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { completeText } from '../../infra/anthropic.js';
import { getEnabledGroups, getMessagesInWindow } from '../ingestion/repository.js';
import { buildTranscript } from '../group-ai/context.js';
import { ymdInTz, addDays, startOfZonedDay, formatDate } from '../../shared/datetime.js';
import type { StoredMessage } from '../ingestion/repository.js';
import { upsertDailySummary } from './repository.js';
import { chunkMessages, estimateTokens } from './chunking.js';
import {
  DAILY_SUMMARY_SYSTEM_PROMPT,
  buildDailyUserPrompt,
  DAILY_PARTIAL_SYSTEM_PROMPT,
  buildDailyPartialUserPrompt,
  DAILY_REDUCE_SYSTEM_PROMPT,
  buildDailyReduceUserPrompt,
} from './prompt.js';

const log = logger.child({ module: 'daily-summary' });
// Ceiling, not a target. Thinking tokens count towards it, so leave headroom.
const MAX_SUMMARY_TOKENS = 4096;

/**
 * Summarise one group-day. Fast path (the common case): the whole transcript
 * fits the input budget → a single Claude call. Heavy path: the day exceeds the
 * budget → map-reduce (summarise each chunk, then fuse the partials) so no
 * message is dropped and the call never overflows the model context (SPEC
 * Slice D). Returns '' if Claude yields nothing.
 */
async function summarizeDay(summaryDate: string, messages: StoredMessage[]): Promise<string> {
  const transcript = buildTranscript(messages);
  if (estimateTokens(transcript) <= env.SUMMARY_MAX_INPUT_TOKENS) {
    return completeText({
      model: env.SUMMARY_MODEL,
      system: DAILY_SUMMARY_SYSTEM_PROMPT,
      user: buildDailyUserPrompt(summaryDate, transcript),
      maxTokens: MAX_SUMMARY_TOKENS,
    });
  }

  // Heavy day: chunk → map → reduce. Chunk budget = the input budget (already
  // leaves headroom under the model context for system prompt + output).
  const chunks = chunkMessages(messages, env.SUMMARY_MAX_INPUT_TOKENS);
  log.info(
    { summaryDate, chunks: chunks.length, msgCount: messages.length },
    'daily summary: large day — running map-reduce',
  );

  const partials: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const partial = await completeText({
      model: env.SUMMARY_MODEL,
      system: DAILY_PARTIAL_SYSTEM_PROMPT,
      user: buildDailyPartialUserPrompt(summaryDate, i + 1, chunks.length, buildTranscript(chunks[i]!)),
      maxTokens: MAX_SUMMARY_TOKENS,
    });
    if (partial) partials.push(partial);
  }

  if (partials.length === 0) return '';
  if (partials.length === 1) return partials[0]!;

  // Reduce. Partials are small (≤ MAX_SUMMARY_TOKENS each); for any realistic
  // day count they fit one call comfortably.
  return completeText({
    model: env.SUMMARY_MODEL,
    system: DAILY_REDUCE_SYSTEM_PROMPT,
    user: buildDailyReduceUserPrompt(summaryDate, partials),
    maxTokens: MAX_SUMMARY_TOKENS,
  });
}

/**
 * Generate yesterday's summary for every enabled group (SPEC Slice D).
 * Window is `[yesterday 00:00, today 00:00)` in America/Sao_Paulo. Groups with
 * no messages in the window are skipped (no row, no error).
 *
 * `sock` is used for optional delivery to `deliver_to`; pass null to skip.
 */
export async function runDailySummary(sock: WASocket | null, now: Date = new Date()): Promise<void> {
  const tz = env.TZ;
  const today = ymdInTz(now, tz);
  const yesterday = addDays(today, -1);
  const windowStart = startOfZonedDay(yesterday, tz);
  const windowEnd = startOfZonedDay(today, tz);
  const summaryDate = formatDate(yesterday);

  const groups = await getEnabledGroups();
  log.info({ summaryDate, groupCount: groups.length }, 'running daily summary');

  for (const group of groups) {
    try {
      const messages = await getMessagesInWindow(group.group_jid, windowStart, windowEnd);
      if (messages.length === 0) {
        log.info({ group: group.group_jid, summaryDate }, 'no messages — skipping');
        continue;
      }

      const content = await summarizeDay(summaryDate, messages);
      if (!content) {
        log.warn({ group: group.group_jid, summaryDate }, 'empty summary — skipping persist');
        continue;
      }

      await upsertDailySummary({
        group_jid: group.group_jid,
        summary_date: summaryDate,
        content,
        model: env.SUMMARY_MODEL,
        msg_count: messages.length,
      });

      if (sock && group.deliver_to) {
        await sock
          .sendMessage(group.deliver_to, { text: `📋 Resumo do dia ${summaryDate}:\n\n${content}` })
          .catch((err) => log.error({ err, deliverTo: group.deliver_to }, 'daily delivery failed'));
      }

      log.info({ group: group.group_jid, summaryDate, msgCount: messages.length }, 'daily summary stored');
    } catch (err) {
      log.error({ err, group: group.group_jid }, 'daily summary failed for group');
    }
  }
}
