import type { WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getTargetGroup } from '../ingestion/repository.js';
import { sanitizeName } from '../group-ai/prompt.js';
import { createSlidingWindow } from '../group-ai/sliding-window.js';
import { insertPendingGroup } from './repository.js';

const log = logger.child({ module: 'group-admin-discovery' });

/**
 * Bound a mass-add burst: at most `GROUP_DISCOVERY_NOTIFY_MAX` owner notices per
 * window. Someone adding the bot to many groups still only creates inert pending
 * rows (no ingestion, no replies); this just caps the DM spam (anti-spam/DoS).
 */
const notifyLimiter = createSlidingWindow(
  env.GROUP_DISCOVERY_NOTIFY_MAX,
  env.GROUP_DISCOVERY_NOTIFY_WINDOW_S * 1000,
);
const NOTIFY_KEY = 'group-discovery';

/**
 * On a message from an UNKNOWN group, register it as pending and notify the
 * owner once (SPEC Slice F). Known groups (active/pending/rejected) short-circuit
 * on a cheap cached lookup. The group name is best-effort (`groupMetadata`) and
 * untrusted → sanitized before display. Never throws into the handler.
 */
export async function maybeDiscoverGroup(sock: WASocket, groupJid: string): Promise<void> {
  // Already known (in any state) → nothing to do.
  if (await getTargetGroup(groupJid)) return;

  // Best-effort group name (untrusted → sanitized when shown to the owner).
  let name: string | null = null;
  try {
    const meta = await sock.groupMetadata(groupJid);
    name = meta?.subject ?? null;
  } catch (err) {
    log.debug({ err, groupJid }, 'groupMetadata failed during discovery');
  }

  const created = await insertPendingGroup(groupJid, name);
  if (!created) return; // raced / already registered — don't re-notify
  log.info({ groupJid }, 'discovered new group — registered as pending');

  if (!notifyLimiter.allow(NOTIFY_KEY)) {
    log.warn({ groupJid }, 'discovery notify rate-limited — group is pending, owner not notified');
    return;
  }

  const label = name && name.trim() ? sanitizeName(name) : '(grupo sem nome)';
  const text =
    `🔔 Fui adicionado a um grupo novo: *${label}*.\n` +
    `Ainda NÃO estou ativo nele — não leio nem respondo até você aprovar.\n\n` +
    `• /ativar <n> — ativar\n` +
    `• /rejeitar <n> — ignorar\n` +
    `• /grupos — ver todos com os números`;
  await sock
    .sendMessage(env.BOT_OWNER_JID, { text })
    .catch((err) => log.error({ err }, 'owner discovery notification failed'));
}
