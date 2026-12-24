import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAuthCreds } from '@whiskeysockets/baileys';
import { createPairingGate, resetUnfinishedPairing } from './pairing-state.js';

const ME = { id: '5511999999999@s.whatsapp.net', name: '~' };

test('requests a single code per socket, however many times the QR refreshes', () => {
  const gate = createPairingGate();
  assert.equal(gate.tryAcquire(), true);
  assert.equal(gate.tryAcquire(), false);
  assert.equal(gate.tryAcquire(), false);
});

test('allows a retry on the next QR when the request failed', () => {
  const gate = createPairingGate();
  gate.tryAcquire();
  gate.release();
  assert.equal(gate.tryAcquire(), true);
});

test('clears an unused code so the next socket registers instead of logging in', () => {
  const creds = { ...initAuthCreds(), me: { ...ME }, pairingCode: 'ABCD1234' };
  assert.equal(resetUnfinishedPairing(creds), true);
  assert.equal(creds.me, undefined);
  assert.equal(creds.pairingCode, undefined);
});

test('clears a half-finished pairing (registered but never confirmed)', () => {
  const creds = { ...initAuthCreds(), me: { ...ME }, registered: true };
  assert.equal(resetUnfinishedPairing(creds), true);
  assert.equal(creds.me, undefined);
  assert.equal(creds.registered, false);
});

test('never touches a completed pairing', () => {
  const creds = { ...initAuthCreds(), me: { ...ME }, registered: true, account: { details: new Uint8Array([1]) } };
  assert.equal(resetUnfinishedPairing(creds), false);
  assert.deepEqual(creds.me, ME);
  assert.equal(creds.registered, true);
});

test('leaves fresh credentials alone', () => {
  assert.equal(resetUnfinishedPairing(initAuthCreds()), false);
});
