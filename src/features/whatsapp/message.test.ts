import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameUser } from './message.js';

const PN = '5511999999999@s.whatsapp.net';
const PN_DEVICE = '5511999999999:12@s.whatsapp.net';
const OTHER_PN = '5511888888888@s.whatsapp.net';
const LID = '111122223333@lid';

test('same PN with and without a device suffix matches', () => {
  assert.equal(sameUser(PN, PN_DEVICE), true);
  assert.equal(sameUser(PN_DEVICE, PN), true);
  assert.equal(sameUser(PN, PN), true);
});

test('different phone numbers do not match', () => {
  assert.equal(sameUser(PN, OTHER_PN), false);
});

test('PN and LID are distinct namespaces and never match', () => {
  assert.equal(sameUser(PN, LID), false);
});

test('null/undefined/empty inputs are never a match', () => {
  assert.equal(sameUser(null, PN), false);
  assert.equal(sameUser(PN, null), false);
  assert.equal(sameUser(undefined, PN), false);
  assert.equal(sameUser('', PN), false);
  assert.equal(sameUser(null, null), false);
});
