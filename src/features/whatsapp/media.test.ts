import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadMedia, mediaHost } from './media.js';

test('only WhatsApp servers are contacted, whatever the message says', () => {
  const path = '/v/t62.7118-24/file?x=1';
  assert.equal(mediaHost({ directPath: path }), 'mmg.whatsapp.net');
  assert.equal(mediaHost({ directPath: path, url: 'https://media-gru1-1.cdn.whatsapp.net/a' }), 'media-gru1-1.cdn.whatsapp.net');
  for (const url of [
    'https://evil.example/a', 'https://169.254.169.254/latest', 'http://localhost:5432', 'https://whatsapp.net.evil.example/a',
    'https://mmg.whatsapp.net@evil.example/a', 'https://mmg.whatsapp.net:8443/a', 'not a url',
  ]) {
    assert.equal(mediaHost({ directPath: path, url }), 'mmg.whatsapp.net', url);
  }
  for (const directPath of ['@evil.example/a', '.evil.example/a', ':80/a', '//evil.example/a', '/\\evil.example', '', null]) {
    assert.throws(() => mediaHost({ directPath }), /valid path/, String(directPath));
  }
});

test('stops in the middle when the file is larger than it said', async () => {
  let produced = 0;
  let closed = false;
  async function* endless() {
    try {
      for (;;) {
        produced += 1;
        yield new Uint8Array(10);
      }
    } finally {
      closed = true;
    }
  }
  await assert.rejects(downloadMedia({ directPath: '/a' }, 'image', 35, async () => endless()), /over the limit/);
  assert.deepEqual([produced, closed], [4, true]);
});

test('returns the whole file within the limit', async () => {
  async function* two() {
    yield Buffer.from('ab');
    yield Buffer.from('cd');
  }
  assert.equal((await downloadMedia({ directPath: '/a' }, 'document', 4, async () => two())).toString(), 'abcd');
});

test('opens a file encrypted the way WhatsApp does, from the right server', async (t) => {
  const { encryptedStream } = await import('@whiskeysockets/baileys');
  const { readFile, rm } = await import('node:fs/promises');
  const original = Buffer.from('%PDF-1.6 a document');
  const { mediaKey, encFilePath } = await encryptedStream(original, 'document');
  const encrypted = await readFile(encFilePath);
  await rm(encFilePath);
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    asked.push(new URL(url).host);
    return new Response(new Uint8Array(encrypted));
  });
  const source = { mediaKey, directPath: '/v/file', url: 'https://evil.example/file' };
  assert.deepEqual(await downloadMedia(source, 'document', 1000), original);
  assert.deepEqual(asked, ['mmg.whatsapp.net']);
});

test('nothing else in the worker downloads media by itself', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const src = fileURLToPath(new URL('../..', import.meta.url));
  const callers = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .filter((file) => /download(ContentFrom|Media)Message\b/.test(readFileSync(`${src}/${file}`, 'utf8')));
  assert.deepEqual(callers, ['features/whatsapp/media.ts']);
});
