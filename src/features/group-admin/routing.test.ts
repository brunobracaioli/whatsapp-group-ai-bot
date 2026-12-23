import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeAdminMessage } from './routing.js';

const BOT = '5511900000000@s.whatsapp.net';
const BOT_LID = '100000000000001@lid';
const BOT_JIDS = new Set([BOT, BOT_LID]);
const GROUP = '120363000000000000@g.us';

// --- Discovery: the regression this module exists for ---

test('discovers a group from the owner own message (fromMe, owner == bot number)', () => {
  // Regression: the `fromMe` guard used to return before discovery, so in the
  // single-number setup a group where only the owner spoke was never registered
  // and never showed up in /grupos.
  assert.deepEqual(routeAdminMessage({ remoteJid: GROUP, fromMe: true, ownerJid: BOT, botJids: BOT_JIDS }), {
    kind: 'discover',
    groupJid: GROUP,
  });
});

test('discovers a group from a third-party message', () => {
  assert.deepEqual(routeAdminMessage({ remoteJid: GROUP, fromMe: false, ownerJid: BOT, botJids: BOT_JIDS }), {
    kind: 'discover',
    groupJid: GROUP,
  });
});

// --- Admin channel takes precedence and never overlaps discovery ---

test('routes the self-chat (LID-keyed) to the owner command channel', () => {
  assert.deepEqual(
    routeAdminMessage({ remoteJid: BOT_LID, fromMe: true, ownerJid: BOT, botJids: BOT_JIDS }),
    { kind: 'owner-command' },
  );
});

test('a group is never the admin channel, even fromMe (prompt-injection vector)', () => {
  // It becomes a discovery candidate, never a command — a member cannot self-approve.
  const route = routeAdminMessage({ remoteJid: GROUP, fromMe: true, ownerJid: BOT, botJids: BOT_JIDS });
  assert.notEqual(route.kind, 'owner-command');
});

test('separate owner number: a genuine inbound DM is the command channel', () => {
  const owner = '5511999999999@s.whatsapp.net';
  assert.deepEqual(
    routeAdminMessage({ remoteJid: owner, fromMe: false, ownerJid: owner, botJids: BOT_JIDS }),
    { kind: 'owner-command' },
  );
});

// --- Ignored ---

test('ignores a DM from a non-owner', () => {
  assert.deepEqual(
    routeAdminMessage({
      remoteJid: '5511888888888@s.whatsapp.net',
      fromMe: false,
      ownerJid: '5511999999999@s.whatsapp.net',
      botJids: BOT_JIDS,
    }),
    { kind: 'ignore' },
  );
});

test('ignores a missing remoteJid', () => {
  assert.deepEqual(routeAdminMessage({ remoteJid: null, fromMe: true, ownerJid: BOT, botJids: BOT_JIDS }), {
    kind: 'ignore',
  });
});
