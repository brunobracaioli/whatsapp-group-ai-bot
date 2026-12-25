import Anthropic from '@anthropic-ai/sdk';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { buildWebTools, needsWebFetchBeta, WEB_FETCH_BETA, type WebToolsConfig } from './web-tools.js';
import { joinTextBlocks } from './reply-text.js';

const log = logger.child({ module: 'anthropic' });

/** Anthropic client (SPEC §7) — group replies + daily/weekly summaries. */
export const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

/** Media types accepted by Claude vision (base64 image blocks). */
export type VisionMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

/** A base64-encoded image to hand to Claude vision (SPEC Slice C). */
export interface VisionImage {
  media_type: VisionMediaType;
  /** Raw base64 (no data: URI prefix). */
  data: string;
}

/** A base64-encoded PDF to hand to Claude as a document block (SPEC Slice C). */
export interface PdfDocument {
  /** Raw base64 of the PDF (no data: URI prefix). */
  data: string;
  /** Original file name → passed as the document block title (or null). */
  filename: string | null;
}

type UserContent = Anthropic.MessageCreateParams['messages'][number]['content'];

/**
 * Build the user-turn content: when `images` and/or `documents` are present it
 * becomes a content array (media first, then the text — Anthropic's recommended
 * order), otherwise it stays a plain string so text-only callers (summaries)
 * are unchanged.
 */
function buildUserContent(
  user: string,
  images?: VisionImage[],
  documents?: PdfDocument[],
): UserContent {
  const hasImages = images !== undefined && images.length > 0;
  const hasDocs = documents !== undefined && documents.length > 0;
  if (!hasImages && !hasDocs) return user;
  return [
    ...(images ?? []).map(
      (img): Anthropic.ImageBlockParam => ({
        type: 'image',
        source: { type: 'base64', media_type: img.media_type, data: img.data },
      }),
    ),
    ...(documents ?? []).map(
      (doc): Anthropic.DocumentBlockParam => ({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: doc.data },
        title: doc.filename,
      }),
    ),
    { type: 'text', text: user },
  ];
}

/**
 * Call Claude with a system prompt + a single user message and return the
 * text answer. Reads ALL text blocks: newer models put a `thinking` block first,
 * so `content[0]` alone would yield an empty summary. Used by the daily/weekly
 * summaries (text-only).
 */
export async function completeText(params: {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  images?: VisionImage[];
}): Promise<string> {
  const resp = await anthropic.messages.create({
    model: params.model,
    max_tokens: params.maxTokens,
    system: params.system,
    messages: [{ role: 'user', content: buildUserContent(params.user, params.images) }],
  });

  if (resp.stop_reason === 'max_tokens') {
    log.warn(
      { outputTokens: resp.usage?.output_tokens, maxTokens: params.maxTokens },
      'completion hit max_tokens — answer may be truncated',
    );
  }
  return joinTextBlocks(resp.content);
}

/** A group reply, either to be sent as text or synthesized to a voice note. */
export interface GroupReply {
  kind: 'text' | 'voice';
  text: string;
}

/**
 * Tool the model calls ONLY when the mentioning user explicitly asks for an
 * audio/voice reply (SPEC Slice C). Putting the answer in the tool's `text`
 * lets Claude decide by meaning — robust to paraphrases ("quero ouvir sua voz")
 * and negations ("não responda em áudio") — and write a speech-natural answer
 * in the same call. When no audio is requested the model just replies in text.
 */
const REPLY_WITH_VOICE_TOOL: Anthropic.Tool = {
  name: 'reply_with_voice',
  description:
    'Use APENAS quando o usuário que mencionou você pedir explicitamente para você responder em áudio, mandar um áudio, ou ouvir sua voz (ex.: "responda em áudio", "quero ouvir sua voz", "manda um áudio", "me responde falando"). Coloque a resposta COMPLETA e natural para fala (sem markdown) no campo `text`. Se o usuário NÃO pediu áudio — ou pediu para NÃO responder em áudio — NÃO use esta ferramenta; responda normalmente em texto.',
  input_schema: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: 'A resposta a ser falada, em português, natural para áudio.',
      },
    },
    required: ['text'],
  },
};

/**
 * Executable tool (SPEC Slice C): the model calls it to fetch already-stored
 * daily summaries for a past day/range, then composes a consolidated recap from
 * the result. Unlike `reply_with_voice` (declarative), this feeds a `tool_result`
 * back — `generateGroupReply` runs a bounded loop. `group_jid` is NOT a parameter:
 * the executor binds it from the handler context (authz — no cross-group reads).
 */
const FETCH_DAILY_SUMMARIES_TOOL: Anthropic.Tool = {
  name: 'fetch_daily_summaries',
  description:
    'Use quando quem mencionou você pedir um resumo/recap de um DIA ou INTERVALO de dias passados deste grupo (ex.: "me dá os resumos do dia 30 ao dia 01 de maio", "resume essa semana", "o que rolou ontem aqui?"). Informe `start_date` e `end_date` no formato `YYYY-MM-DD`, resolvendo expressões relativas ("ontem", "semana passada", "do dia 30 ao 1") contra a data de hoje informada no começo da mensagem do usuário. Para um único dia, use a mesma data em `start_date` e `end_date`. NÃO use para perguntas sobre a conversa recente já visível no transcript.',
  input_schema: {
    type: 'object',
    properties: {
      start_date: {
        type: 'string',
        description: 'Primeiro dia do intervalo (inclusive), formato YYYY-MM-DD.',
      },
      end_date: {
        type: 'string',
        description: 'Último dia do intervalo (inclusive), formato YYYY-MM-DD.',
      },
    },
    required: ['start_date', 'end_date'],
  },
};

/**
 * Hard cap on the agentic tool loop. A `fetch_daily_summaries` round (fetch +
 * composed reply) needs 2; native web tools (`web_search`/`web_fetch`) run
 * server-side but a long operation can return `stop_reason: 'pause_turn'`, each
 * costing one continuation round — 6 gives headroom for a fetch plus a couple of
 * pauses. Each round is one API call; pause continuations are cheap.
 */
const MAX_TOOL_ROUNDS = 6;

/**
 * Generate a group reply. Claude decides (via `reply_with_voice`) whether the
 * user asked for an audio answer, and — when `fetchSummaries` is provided — may
 * call `fetch_daily_summaries` to pull stored dailies for a range; the result is
 * fed back and Claude composes the recap. Returns `{ kind: 'voice' }` with the
 * spoken text when the voice tool was used, otherwise `{ kind: 'text' }` with the
 * first text block. Never the responder's job to parse tool blocks.
 *
 * When `fetchSummaries` is omitted the fetch tool isn't registered and the loop
 * runs a single round — byte-for-byte the prior behaviour. Likewise `webTools`:
 * omitted → no native web tool is registered and nothing changes.
 *
 * Native web tools (`web_search`/`web_fetch`) are SERVER tools — Anthropic runs
 * them in-turn and returns the result; we never execute them. A long server-tool
 * operation can pause the turn (`stop_reason: 'pause_turn'`), handled by echoing
 * the assistant content back to resume.
 */
export async function generateGroupReply(params: {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  images?: VisionImage[];
  documents?: PdfDocument[];
  /** Executor for `fetch_daily_summaries`; binds `group_jid` and returns the
   *  formatted tool_result. Omitted → the tool is not exposed. */
  fetchSummaries?: (input: unknown) => Promise<string>;
  /** Config for the native web_search/web_fetch server tools. Omitted → not
   *  exposed (and no beta header). */
  webTools?: WebToolsConfig;
}): Promise<GroupReply> {
  const tools: Anthropic.ToolUnion[] = [REPLY_WITH_VOICE_TOOL];
  if (params.fetchSummaries) tools.push(FETCH_DAILY_SUMMARIES_TOOL);
  const webTools = buildWebTools(params.webTools);
  tools.push(...webTools);
  // web_fetch is a beta tool; pass its header only when actually registered.
  const requestOptions = needsWebFetchBeta(webTools)
    ? { headers: { 'anthropic-beta': WEB_FETCH_BETA } }
    : undefined;

  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: buildUserContent(params.user, params.images, params.documents) },
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const resp = await anthropic.messages.create(
      {
        model: params.model,
        max_tokens: params.maxTokens,
        system: params.system,
        messages,
        tools,
        tool_choice: { type: 'auto' },
      },
      requestOptions,
    );

    // Server tool (web_search/web_fetch) paused mid-execution: echo the
    // assistant content (incl. encrypted server-tool state) back and resume.
    if (resp.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: resp.content });
      continue;
    }

    // Executable tool: run the fetch, feed the result back, loop for the recap.
    const fetchUse = resp.content.find(
      (b): b is Anthropic.ToolUseBlock =>
        b.type === 'tool_use' && b.name === 'fetch_daily_summaries',
    );
    if (fetchUse && params.fetchSummaries) {
      const result = await params.fetchSummaries(fetchUse.input);
      messages.push({ role: 'assistant', content: resp.content });
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: fetchUse.id, content: result }],
      });
      continue;
    }

    // Declarative tool: the user asked to hear the answer.
    for (const block of resp.content) {
      if (block.type === 'tool_use' && block.name === 'reply_with_voice') {
        const spoken = (block.input as { text?: unknown }).text;
        if (typeof spoken === 'string' && spoken.trim().length > 0) {
          return { kind: 'voice', text: spoken.trim() };
        }
      }
    }

    // Observability: a hit on the output cap means the answer was cut
    // mid-sentence — surfaced so we can raise REPLY_MAX_TOKENS if it recurs.
    if (resp.stop_reason === 'max_tokens') {
      log.warn(
        { outputTokens: resp.usage?.output_tokens, maxTokens: params.maxTokens },
        'group reply hit max_tokens — answer may be truncated',
      );
    }

    // ALL text blocks, not just the first: server tools (web_search/web_fetch)
    // split the answer across multiple text blocks around the tool-use/result
    // blocks; taking only the first truncated the reply to its preamble.
    return { kind: 'text', text: joinTextBlocks(resp.content) };
  }

  // Exhausted the tool-round budget without composing a reply (practically
  // unreachable with a single fetch tool). Empty → the caller drops it.
  return { kind: 'text', text: '' };
}
