import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { extractText, botJids } from '../whatsapp/message.js';
import { sanitizeName } from '../group-ai/prompt.js';
import { routeAdminMessage } from './routing.js';
import { parseAdminCommand } from './commands.js';
import { maybeDiscoverGroup } from './discovery.js';
import { listGroups, setGroupApproval, type AdminGroupRow } from './repository.js';

const log = logger.child({ module: 'group-admin' });

const HELP = `Comandos de admin (mande aqui neste chat):
• /grupos — listar grupos e status
• /ativar <n|jid> — ativar um grupo
• /desativar <n|jid> — pausar um grupo
• /rejeitar <n|jid> — ignorar um grupo
• /ajuda — esta ajuda`;

/** Human-readable status for the list. `pending`/`rejected` are explicit; an
 *  approved group is `ativo` only while both flags hold, else `pausado`. */
function statusLabel(g: AdminGroupRow): string {
  if (g.status === 'pending') return '⏳ pendente';
  if (g.status === 'rejected') return '🚫 rejeitado';
  return g.enabled && g.ai_enabled ? '✅ ativo' : '⏸️ pausado';
}

function renderList(groups: AdminGroupRow[]): string {
  if (groups.length === 0) return 'Nenhum grupo conhecido ainda.';
  const lines = groups.map((g, i) => `${i + 1}. ${sanitizeName(g.name)} — ${statusLabel(g)}`);
  return `Grupos:\n${lines.join('\n')}\n\nUse /ativar <n>, /desativar <n> ou /rejeitar <n>.`;
}

/** Resolve a command ref — a 1-based list index OR a full group JID — to a row. */
function resolveRef(ref: string, groups: AdminGroupRow[]): AdminGroupRow | null {
  const trimmed = ref.trim();
  if (/^\d+$/.test(trimmed)) return groups[Number(trimmed) - 1] ?? null;
  return groups.find((g) => g.group_jid === trimmed) ?? null;
}

/** Process one owner-DM command (already authorized by {@link isOwnerDm}). */
async function handleOwnerCommand(sock: WASocket, msg: WAMessage, ownerJid: string): Promise<void> {
  const cmd = parseAdminCommand(extractText(msg.message));
  if (cmd.kind === 'none') return; // owner chatting, not a command

  const reply = (text: string): Promise<unknown> =>
    sock.sendMessage(ownerJid, { text }, { quoted: msg }).catch((err) => {
      log.error({ err }, 'owner reply failed');
      return undefined;
    });

  if (cmd.kind === 'help') return void (await reply(HELP));
  if (cmd.kind === 'list') return void (await reply(renderList(await listGroups())));

  // Mutating commands: resolve the ref against the same stable ordering.
  const groups = await listGroups();
  const target = resolveRef(cmd.ref, groups);
  if (!target) {
    await reply(`Não achei o grupo "${cmd.ref}". Use /grupos pra ver os números.`);
    return;
  }
  const approval = cmd.kind === 'approve' ? 'active' : cmd.kind === 'reject' ? 'rejected' : 'disabled';
  await setGroupApproval(target.group_jid, approval);
  const verb = cmd.kind === 'approve' ? 'ativado ✅' : cmd.kind === 'reject' ? 'rejeitado 🚫' : 'pausado ⏸️';
  await reply(`Grupo *${sanitizeName(target.name)}* ${verb}.`);
  log.info({ groupJid: target.group_jid, approval }, 'owner changed group approval');
}

/**
 * Route one inbound message (SPEC Slice F): an owner DM is the admin command
 * channel; a message from an unknown group triggers discovery. Everything else
 * is ignored. Gated by `GROUP_DISCOVERY_ENABLED`.
 */
export async function handleAdminMessage(sock: WASocket, msg: WAMessage): Promise<void> {
  if (!env.GROUP_DISCOVERY_ENABLED) return;
  const remoteJid = msg.key.remoteJid;
  if (!remoteJid) return;

  const route = routeAdminMessage({
    remoteJid,
    fromMe: msg.key.fromMe,
    ownerJid: env.BOT_OWNER_JID,
    botJids: botJids(sock),
  });

  if (route.kind === 'owner-command') await handleOwnerCommand(sock, msg, remoteJid);
  else if (route.kind === 'discover') await maybeDiscoverGroup(sock, route.groupJid);
}

/** Register the group-admin handler (discovery + owner commands) on a socket. */
export function registerGroupAdmin(sock: WASocket): void {
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      handleAdminMessage(sock, msg).catch((err) =>
        log.error({ err, key: msg.key }, 'group-admin handling failed'),
      );
    }
  });
}
