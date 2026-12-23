import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOwnerCommand } from './owner-guard.js';

const BOT = '5511900000000@s.whatsapp.net';
const BOT_JIDS = new Set([BOT]);

// --- Self-chat setup: owner number IS the bot number (single-number setup) ---

test('self-chat: accepts the owner command typed from the bot device (fromMe)', () => {
  assert.equal(
    isOwnerCommand({ remoteJid: BOT, fromMe: true, ownerJid: BOT, botJids: BOT_JIDS }),
    true,
  );
});

test('self-chat: a non-fromMe message in the bot chat is not an owner command', () => {
  assert.equal(
    isOwnerCommand({ remoteJid: BOT, fromMe: false, ownerJid: BOT, botJids: BOT_JIDS }),
    false,
  );
});

test('self-chat keyed by LID is accepted even though BOT_OWNER_JID is the PN', () => {
  // Regression: WhatsApp v7 keys the "message yourself" chat by the bot's LID,
  // while BOT_OWNER_JID is the PN — sameUser(remoteJid, ownerJid) is false, but
  // botJids carries the LID so the self-chat must still be recognized.
  const botLid = '199999999999999@lid';
  const ownerPn = '5511900000000@s.whatsapp.net';
  assert.equal(
    isOwnerCommand({
      remoteJid: botLid,
      fromMe: true,
      ownerJid: ownerPn,
      botJids: new Set([ownerPn, botLid]),
    }),
    true,
  );
});

test('self-chat: matches even with a device suffix on the chat jid', () => {
  assert.equal(
    isOwnerCommand({
      remoteJid: '5511900000000:7@s.whatsapp.net',
      fromMe: true,
      ownerJid: BOT,
      botJids: BOT_JIDS,
    }),
    true,
  );
});

// --- Separate owner number setup: owner != bot ---

const OWNER = '5511999999999@s.whatsapp.net';

test('separate owner: accepts a genuine inbound DM (not fromMe)', () => {
  assert.equal(
    isOwnerCommand({ remoteJid: OWNER, fromMe: false, ownerJid: OWNER, botJids: BOT_JIDS }),
    true,
  );
});

test('separate owner: rejects a fromMe message (the bot must not act on its own)', () => {
  assert.equal(
    isOwnerCommand({ remoteJid: OWNER, fromMe: true, ownerJid: OWNER, botJids: BOT_JIDS }),
    false,
  );
});

test('separate owner: rejects a DM from anyone but the owner', () => {
  assert.equal(
    isOwnerCommand({
      remoteJid: '5511888888888@s.whatsapp.net',
      fromMe: false,
      ownerJid: OWNER,
      botJids: BOT_JIDS,
    }),
    false,
  );
});

// --- Universal rejections ---

test('rejects a command typed inside a group (prompt-injection vector)', () => {
  // Even fromMe (the bot replying) or owner-authored, a @g.us chat is never admin.
  assert.equal(
    isOwnerCommand({
      remoteJid: '120363000000000000@g.us',
      fromMe: true,
      ownerJid: BOT,
      botJids: BOT_JIDS,
    }),
    false,
  );
});

test('rejects a missing remoteJid', () => {
  assert.equal(isOwnerCommand({ remoteJid: null, fromMe: true, ownerJid: BOT, botJids: BOT_JIDS }), false);
  assert.equal(
    isOwnerCommand({ remoteJid: undefined, fromMe: false, ownerJid: OWNER, botJids: BOT_JIDS }),
    false,
  );
});

test('does not match across PN/LID namespaces', () => {
  assert.equal(
    isOwnerCommand({
      remoteJid: '5511999999999@lid',
      fromMe: false,
      ownerJid: OWNER,
      botJids: BOT_JIDS,
    }),
    false,
  );
});
