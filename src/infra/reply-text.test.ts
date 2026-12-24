import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { joinTextBlocks } from './reply-text.js';

/** A minimal text block (citations null — irrelevant to extraction). */
function text(s: string): Anthropic.TextBlock {
  return { type: 'text', text: s, citations: null } as Anthropic.TextBlock;
}

/** A stand-in server-tool-use block (only its `type` matters here). */
function serverToolUse(): Anthropic.ContentBlock {
  return { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_fetch', input: {} } as unknown as Anthropic.ContentBlock;
}

function webFetchResult(): Anthropic.ContentBlock {
  return { type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_1', content: {} } as unknown as Anthropic.ContentBlock;
}

test('joinTextBlocks: a single text block returns its trimmed text', () => {
  assert.equal(joinTextBlocks([text('  olá mundo  ')]), 'olá mundo');
});

test('joinTextBlocks: no text block returns empty string', () => {
  assert.equal(joinTextBlocks([serverToolUse(), webFetchResult()]), '');
  assert.equal(joinTextBlocks([]), '');
});

test('joinTextBlocks: reproduces the web_fetch truncation — preamble + post-fetch content are concatenated', () => {
  // The exact shape a web_fetch turn produces: a preamble text block, then the
  // server tool use + result, then the real answer. The OLD code returned only
  // the first block (the preamble) → the answer was dropped.
  const content: Anthropic.ContentBlock[] = [
    text('Acessei o repo! Aqui está o que tem lá: '),
    serverToolUse(),
    webFetchResult(),
    text('um starter pack com configs do Claude Code, agentes e skills.'),
  ];
  const out = joinTextBlocks(content);
  assert.equal(
    out,
    'Acessei o repo! Aqui está o que tem lá: um starter pack com configs do Claude Code, agentes e skills.',
  );
  // Guard against the regression: the post-fetch content must be present.
  assert.match(out, /starter pack com configs/);
});

test('joinTextBlocks: citation-fragmented text blocks rejoin into continuous prose', () => {
  // Citations split a sentence mid-flow into adjacent blocks; '' join restores it.
  const content: Anthropic.ContentBlock[] = [
    text('O projeto usa '),
    text('TypeScript e Node'),
    text(' em produção.'),
  ];
  assert.equal(joinTextBlocks(content), 'O projeto usa TypeScript e Node em produção.');
});

test('joinTextBlocks: a leading thinking block does not hide the answer', () => {
  const thinking = { type: 'thinking', thinking: '', signature: 's' } as Anthropic.ContentBlock;
  assert.equal(joinTextBlocks([thinking, text('resumo do dia')]), 'resumo do dia');
});
