import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, chunkMessages } from './chunking.js';
import type { StoredMessage } from '../ingestion/repository.js';

function msg(content: string, sender_name: string | null = 'Ana'): StoredMessage {
  return { sender_jid: '1@s.whatsapp.net', sender_name, content, message_ts: '2026-06-01T12:00:00Z' };
}

test('estimateTokens grows with text length (~chars/4)', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2); // ceil(5/4)
  assert.ok(estimateTokens('x'.repeat(400)) > estimateTokens('x'.repeat(40)));
});

test('a transcript within budget is a single chunk', () => {
  const messages = [msg('oi'), msg('tudo bem?'), msg('bom dia')];
  const chunks = chunkMessages(messages, 10_000);
  assert.equal(chunks.length, 1);
  assert.deepEqual(chunks[0], messages);
});

test('chunks preserve order and cover every message exactly once', () => {
  // 20 messages, tiny budget → multiple chunks.
  const messages = Array.from({ length: 20 }, (_, i) => msg(`mensagem número ${i}`));
  const chunks = chunkMessages(messages, 12); // small budget forces splitting

  const flattened = chunks.flat();
  assert.equal(flattened.length, messages.length, 'no message lost or duplicated');
  assert.deepEqual(flattened, messages, 'order preserved across chunks');
  assert.ok(chunks.length > 1, 'expected the small budget to force multiple chunks');
  for (const c of chunks) assert.ok(c.length > 0, 'no empty chunk');
});

test('every chunk stays within budget when messages individually fit', () => {
  const budget = 30;
  const messages = Array.from({ length: 50 }, (_, i) => msg(`linha curta ${i}`));
  const chunks = chunkMessages(messages, budget);
  for (const c of chunks) {
    const tokens = c.reduce((sum, m) => sum + estimateTokens(`${m.sender_name}: ${m.content}`) + 1, 0);
    assert.ok(tokens <= budget, `chunk tokens ${tokens} should be <= ${budget}`);
  }
});

test('a single over-budget message becomes its own chunk (never dropped)', () => {
  const huge = msg('x'.repeat(1000)); // ~250 tokens, over a tiny budget
  const messages = [msg('antes'), huge, msg('depois')];
  const chunks = chunkMessages(messages, 20);
  const flattened = chunks.flat();
  assert.equal(flattened.length, 3, 'all messages kept');
  assert.deepEqual(flattened, messages);
  assert.ok(chunks.some((c) => c.length === 1 && c[0] === huge), 'huge message isolated');
});

test('empty input yields no chunks', () => {
  assert.deepEqual(chunkMessages([], 10_000), []);
});
