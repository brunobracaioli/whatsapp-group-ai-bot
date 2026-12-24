import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAuthMirror, type AuthRow, type AuthRowStore } from './auth-mirror.js';

const PAGE_SIZE = 2;

/** In-memory stand-in for the Supabase table that counts page loads. */
function aStore(initial: AuthRow[] = []) {
  const table = new Map(initial.map((r) => [r.key, r.value]));
  const stats = { loads: 0, failWrites: false };
  const store: AuthRowStore = {
    loadPage: async (after) => {
      stats.loads += 1;
      return [...table.entries()]
        .map(([key, value]) => ({ key, value }))
        .filter((r) => r.key > after)
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .slice(0, PAGE_SIZE);
    },
    write: async ({ key, value }) => {
      if (stats.failWrites) throw new Error('database down');
      table.set(key, value);
    },
    remove: async (key) => {
      table.delete(key);
    },
  };
  return { store, table, stats };
}

test('loads every page at boot', async () => {
  const { store } = aStore(['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, value: { key } })));
  const mirror = await loadAuthMirror(store);
  assert.equal(mirror.size, 5);
  assert.deepEqual(mirror.read('e'), { key: 'e' });
});

test('starts empty on a fresh database', async () => {
  const mirror = await loadAuthMirror(aStore().store);
  assert.equal(mirror.size, 0);
  assert.equal(mirror.read('creds'), undefined);
});

test('answers hits and misses without going back to the database', async () => {
  const { store, stats } = aStore([{ key: 'session-1.0', value: { v: 1 } }]);
  const mirror = await loadAuthMirror(store);
  const loadsAtBoot = stats.loads;
  mirror.read('session-1.0');
  for (let i = 0; i < 500; i++) assert.equal(mirror.read(`session-${i}.99`), undefined);
  assert.equal(stats.loads, loadsAtBoot);
});

test('round-trips binary key material through memory and through the database', async () => {
  const { store } = aStore();
  const mirror = await loadAuthMirror(store);
  await mirror.write('pre-key-1', { private: Buffer.from([1, 2, 255]), nested: { raw: new Uint8Array([7, 8]) } });

  for (const m of [mirror, await loadAuthMirror(store)]) {
    const got = m.read('pre-key-1') as { private: Buffer; nested: { raw: Buffer } };
    assert.ok(Buffer.isBuffer(got.private));
    assert.deepEqual([...got.private], [1, 2, 255]);
    assert.deepEqual([...got.nested.raw], [7, 8]);
  }
});

test('returns private copies, so mutating a read never leaks into the mirror', async () => {
  const mirror = await loadAuthMirror(aStore([{ key: 'k', value: { n: 1 } }]).store);
  (mirror.read('k') as { n: number }).n = 99;
  assert.deepEqual(mirror.read('k'), { n: 1 });
});

test('removes from memory and from the database', async () => {
  const { store, table } = aStore([{ key: 'k', value: 1 }]);
  const mirror = await loadAuthMirror(store);
  await mirror.remove('k');
  assert.equal(mirror.read('k'), undefined);
  assert.equal(table.has('k'), false);
});

test('surfaces a failed write but never serves the old state again', async () => {
  const { store, stats } = aStore([{ key: 'session-1.0', value: { step: 1 } }]);
  const mirror = await loadAuthMirror(store);
  stats.failWrites = true;
  await assert.rejects(mirror.write('session-1.0', { step: 2 }), /database down/);
  assert.deepEqual(mirror.read('session-1.0'), { step: 2 });
});
