import { jidNormalizedUser, type WAMessage, type WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { generateGroupReply, type GroupReply } from '../../infra/anthropic.js';
import { synthesizeSpeech } from '../../infra/elevenlabs.js';
import {
  extractText,
  getImageCaption,
  getDocumentCaption,
  botJids,
  mentionKey,
} from '../whatsapp/message.js';
import { getTargetGroup, getSenderNamesByJids } from '../ingestion/repository.js';
import { getDailySummariesInRange } from '../daily-summary/repository.js';
import { isMentioned, isReplyToBot, getContextInfo } from './mention.js';
import { resolveMentionsInText } from './mentions-text.js';
import { resolveQuotedFocus, resolveQuotedAuthorName } from './quoted-focus.js';
import { allowMention } from './rate-limit.js';
import { loadGroupContext } from './context.js';
import { resolveMentionImage } from './vision.js';
import { resolveMentionPdf } from './document.js';
import { parseSummaryRange, formatSummariesResult } from './summary-fetch.js';
import type { WebToolsConfig } from '../../infra/web-tools.js';
import { ymdInTz, formatDate } from '../../shared/datetime.js';
import { buildSystemPrompt, buildGroupUserPrompt, sanitizeName } from './prompt.js';
import { getGlobalPersona } from './settings-repository.js';

const log = logger.child({ module: 'group-ai-responder' });
/**
 * Cap on third-party mentions resolved per message. Bounds a "mention everyone"
 * message (its cost is one batched query regardless, but this also keeps the
 * rewrite — and any echoed list — sane); the rest stay raw for the prompt guard.
 */
const MAX_RESOLVED_MENTIONS = 20;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomJitterMs(): number {
  const { REPLY_JITTER_MIN_MS: min, REPLY_JITTER_MAX_MS: max } = env;
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Rewrite raw `@<number>` mentions in the live question to display names so the
 * model never echoes a bare WhatsApp id (SPEC Slice C). The bot's own trigger
 * tag is stripped (it is the trigger, not content); third parties are resolved
 * by name via a single batched query, **capped** so a "mention everyone" message
 * can't fan out; names are sanitized (untrusted). Unresolved tokens are left for
 * the system-prompt guard. Best-effort — any failure leaves the question as is.
 */
async function resolveQuestionMentions(
  groupJid: string,
  msg: WAMessage,
  botJidSet: Set<string>,
  question: string,
): Promise<string> {
  const mentioned = getContextInfo(msg)?.mentionedJid ?? [];
  if (mentioned.length === 0) return question;

  const replacements = new Map<string, string>();
  const thirdParty: string[] = [];
  for (const jid of mentioned) {
    if (botJidSet.has(jidNormalizedUser(jid))) {
      replacements.set(mentionKey(jid), ''); // strip the bot's own trigger tag
    } else if (thirdParty.length < MAX_RESOLVED_MENTIONS) {
      thirdParty.push(jid);
    }
  }

  try {
    const names = await getSenderNamesByJids(groupJid, thirdParty);
    for (const [key, name] of names) replacements.set(key, sanitizeName(name));
  } catch (err) {
    log.warn({ err, groupJid }, 'mention name resolution failed');
  }
  return resolveMentionsInText(question, replacements);
}

/**
 * Build the executor for the `fetch_daily_summaries` tool, bound to THIS group
 * (authz/least-privilege — the model never supplies the group). It validates the
 * model-supplied date range (untrusted boundary → `parseSummaryRange`) and returns
 * the formatted dailies as the tool_result. Returns `undefined` when the feature
 * is off, so the tool is not exposed to Claude at all.
 */
function buildSummaryFetcher(groupJid: string): ((input: unknown) => Promise<string>) | undefined {
  if (!env.SUMMARY_FETCH_ENABLED) return undefined;
  return async (input: unknown) => {
    const range = parseSummaryRange(input, env.SUMMARY_FETCH_MAX_DAYS);
    if ('error' in range) return range.error;
    const rows = await getDailySummariesInRange(groupJid, range.from, range.to);
    return formatSummariesResult(rows, range.from, range.to);
  };
}

/**
 * Config for the native web_search/web_fetch server tools, from env. Returns
 * `undefined` when the feature is off, so the tools are not exposed to Claude at
 * all (and no beta header is sent). No `group_jid` binding needed: the tools are
 * read-only web access, not a group-scoped resource.
 */
function buildWebToolsConfig(): WebToolsConfig | undefined {
  if (!env.WEB_SEARCH_ENABLED) return undefined;
  return {
    searchMaxUses: env.WEB_SEARCH_MAX_USES,
    fetchMaxUses: env.WEB_FETCH_MAX_USES,
    fetchMaxContentTokens: env.WEB_FETCH_MAX_CONTENT_TOKENS,
    blockedDomains: env.WEB_BLOCKED_DOMAINS,
  };
}

/**
 * Handle one inbound group message (SPEC Slice C): respond with Claude iff the
 * bot is mentioned OR one of its messages is replied to, the group has AI
 * enabled, and the sender is within budget.
 */
export async function handleMention(sock: WASocket, msg: WAMessage): Promise<void> {
  if (msg.key.fromMe) return;

  const groupJid = msg.key.remoteJid;
  if (!groupJid || !groupJid.endsWith('@g.us')) return;

  const bot = botJids(sock);
  const replyTrigger = env.REPLY_TRIGGER_ENABLED && isReplyToBot(msg, bot);
  if (!isMentioned(msg, bot) && !replyTrigger) return;

  const group = await getTargetGroup(groupJid);
  if (!group || !group.enabled || !group.ai_enabled) return;

  const senderJid = msg.key.participant ?? msg.key.participantAlt ?? '';
  if (!allowMention(senderJid, groupJid)) return; // silent drop (ban hygiene)

  // An image or a PDF the bot is tagged on (inline caption or quoted reply) is
  // fetched on demand — both are mention-only, never ingested (SPEC Slice C).
  const image = await resolveMentionImage(sock, msg);
  const pdf = await resolveMentionPdf(sock, msg);
  // A PDF over the size/page cap can't be read — tell the user instead of
  // silently dropping it (and skip the Claude call entirely to save tokens).
  if (pdf.status === 'too_large') {
    await sleep(randomJitterMs());
    await sock.sendMessage(
      groupJid,
      {
        text: '📄 Esse PDF é grande demais pra eu ler agora. Manda um trecho menor (ou um PDF com menos páginas) que eu analiso.',
      },
      { quoted: msg },
    );
    log.info({ groupJid, senderJid, mode: 'pdf_too_large' }, 'pdf rejected (cap)');
    return;
  }
  const doc = pdf.status === 'ok' ? pdf.doc : null;

  // Question: reply text, else the image/document caption (mention may live
  // there), else a default so a tagged attachment with no words still gets read.
  let question =
    extractText(msg.message) ?? getImageCaption(msg.message) ?? getDocumentCaption(msg.message);
  if (!question && !image && !doc) return;
  if (!question) question = doc ? 'Analise o documento (PDF) que enviei.' : 'Analise a imagem que enviei.';

  // Rewrite raw `@<number>` mentions in the question to names before Claude sees
  // it (strips the bot's own tag; resolves third parties, capped + one query).
  question = await resolveQuestionMentions(groupJid, msg, bot, question);

  const ctx = await loadGroupContext(groupJid, await resolveQuotedFocus(msg));
  // Attribute the live question to its author (pushName, untrusted → sanitized in
  // prompt.ts) and, when the reply quotes the bot, label the focus as the bot's
  // own prior answer so multi-turn threads keep continuity.
  const quotedFromBot = isReplyToBot(msg, bot);
  // A reply quoting a third party (not the bot): attribute that author by name,
  // resolved from stored messages — covers quotes of messages older than the
  // context window. Only runs when there is actually a quoted focus.
  const quotedAuthor = ctx.quotedFocus
    ? await resolveQuotedAuthorName(groupJid, msg, quotedFromBot)
    : null;
  // Today's date in the bot's timezone — a trusted anchor so Claude can resolve
  // relative dates ("ontem", "semana passada") for the summary-fetch tool.
  const today = formatDate(ymdInTz(new Date(), env.TZ));
  const userPrompt = buildGroupUserPrompt(question, ctx, {
    askerName: msg.pushName ?? null,
    groupName: group.name,
    quotedFromBot,
    quotedAuthor,
    hasImage: image !== null,
    hasDocument: doc !== null,
    today,
    timezone: env.TZ,
  });

  // Typing indicator while Claude thinks (feels responsive).
  await sock.sendPresenceUpdate('composing', groupJid).catch(() => undefined);

  // Claude decides (via the reply_with_voice tool) whether the user asked to
  // hear the answer, may call fetch_daily_summaries (group-scoped executor) for a
  // recap of a past range, and may use the native web_search/web_fetch server
  // tools to look something up / read a pasted link; the responder never parses
  // the request itself.
  const fetchSummaries = buildSummaryFetcher(groupJid);
  // Native web access (web_search/web_fetch) when the mentioning user asks to
  // look something up online or pastes a link — server-side, no executor.
  const webTools = buildWebToolsConfig();
  // Effective persona: per-group override → global persona → code default (SPEC
  // Slice G). Read live (rides the 60s caches), so an edit from the admin
  // dashboard takes effect on the next mention without a worker redeploy. The
  // locked security/tool rules are always appended by buildSystemPrompt.
  const persona = group.custom_instructions ?? (await getGlobalPersona());
  let reply: GroupReply;
  try {
    reply = await generateGroupReply({
      model: env.AI_MODEL,
      system: buildSystemPrompt(persona),
      user: userPrompt,
      maxTokens: env.REPLY_MAX_TOKENS,
      ...(image ? { images: [image] } : {}),
      ...(doc ? { documents: [doc] } : {}),
      ...(fetchSummaries ? { fetchSummaries } : {}),
      ...(webTools ? { webTools } : {}),
    });
  } catch (err) {
    log.error({ err, groupJid }, 'claude reply failed');
    return;
  }

  if (!reply.text) return;

  // Voice replies: synthesize first, then a "recording" indicator during the
  // human-like delay. A TTS failure degrades to a text reply (never dropped).
  let audio: Buffer | null = null;
  if (reply.kind === 'voice') {
    audio = await synthesizeSpeech(reply.text);
    if (audio) await sock.sendPresenceUpdate('recording', groupJid).catch(() => undefined);
  }

  await sleep(randomJitterMs());
  await sock.sendPresenceUpdate('paused', groupJid).catch(() => undefined);

  if (audio) {
    await sock.sendMessage(
      groupJid,
      { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true },
      { quoted: msg },
    );
    log.info({ groupJid, senderJid, mode: 'voice' }, 'replied to mention');
    return;
  }

  if (reply.kind === 'voice') log.warn({ groupJid }, 'TTS unavailable — falling back to text');
  await sock.sendMessage(groupJid, { text: reply.text }, { quoted: msg });
  log.info({ groupJid, senderJid, mode: 'text' }, 'replied to mention');
}

/** Register the mention responder on a socket. */
export function registerGroupAi(sock: WASocket): void {
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      handleMention(sock, msg).catch((err) =>
        log.error({ err, key: msg.key }, 'mention handling failed'),
      );
    }
  });
}
