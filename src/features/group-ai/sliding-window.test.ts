import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSlidingWindow } from './sliding-window.js';

// `now` is injected on every call, so these tests are fully deterministic
// (no fake timers, no sleeps).

test('allows up to max hits and denies the next within the window', () => {
  const rl = createSlidingWindow(3, 60_000);
  const t = 1_000_000;
  assert.equal(rl.allow('a', t), true);
  assert.equal(rl.allow('a', t), true);
  assert.equal(rl.allow('a', t), true);
  assert.equal(rl.allow('a', t), false); // 4th in the same instant → over budget
});

test('a hit older than the window expires and frees budget', () => {
  const rl = createSlidingWindow(1, 60_000);
  const t = 1_000_000;
  assert.equal(rl.allow('a', t), true);
  assert.equal(rl.allow('a', t + 59_999), false); // still inside the 60s window
  assert.equal(rl.allow('a', t + 60_001), true); // first hit aged out → allowed
});

test('the window edge is exclusive (cutoff = now - windowMs)', () => {
  const rl = createSlidingWindow(1, 60_000);
  const t = 1_000_000;
  assert.equal(rl.allow('a', t), true);
  // exactly windowMs later: the first hit (at t) equals the cutoff → pruned.
  assert.equal(rl.allow('a', t + 60_000), true);
});

test('senders are isolated from each other', () => {
  const rl = createSlidingWindow(2, 60_000);
  const t = 1_000_000;
  assert.equal(rl.allow('a', t), true);
  assert.equal(rl.allow('a', t), true);
  assert.equal(rl.allow('a', t), false); // a is full
  assert.equal(rl.allow('b', t), true); // b is unaffected
});

test('per-(group, sender) keys give each group an independent budget', () => {
  // Mirrors rate-limit.ts: the key is `${groupJid} ${senderJid}`. The same
  // sender in two groups must not share a budget (SPEC Slice F).
  const rl = createSlidingWindow(2, 60_000);
  const t = 1_000_000;
  const inA = `groupA@g.us sender@s.whatsapp.net`;
  const inB = `groupB@g.us sender@s.whatsapp.net`;
  assert.equal(rl.allow(inA, t), true);
  assert.equal(rl.allow(inA, t), true);
  assert.equal(rl.allow(inA, t), false); // sender exhausted in group A
  assert.equal(rl.allow(inB, t), true); // same sender, group B → fresh budget
  assert.equal(rl.allow(inB, t), true);
  assert.equal(rl.allow(inB, t), false);
});

test('a partially expired window keeps still-valid hits', () => {
  const rl = createSlidingWindow(2, 60_000);
  const t = 1_000_000;
  assert.equal(rl.allow('a', t), true); // hit #1 at t
  assert.equal(rl.allow('a', t + 30_000), true); // hit #2 at t+30s → now full
  assert.equal(rl.allow('a', t + 40_000), false); // both still in window
  // at t+60.001s, hit #1 (t) expired but hit #2 (t+30s) is still valid → 1 slot.
  assert.equal(rl.allow('a', t + 60_001), true);
  assert.equal(rl.allow('a', t + 60_001), false); // back to full (hit #2 + new)
});
