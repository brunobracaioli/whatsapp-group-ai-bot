import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WAMessage } from '@whiskeysockets/baileys';
import { isReplyToBot } from './mention.js';

const BOT_PN = '5511999999999@s.whatsapp.net';
const BOT_LID = '111122223333@lid';
const botSet = new Set([BOT_PN, BOT_LID]);

/** A reply carries the quoted message's author in `contextInfo.participant`. */
function replyFrom(participant: string | null | undefined): WAMessage {
  return {
    key: { remoteJid: 'group@g.us', id: 'X' },
    message: { extendedTextMessage: { text: 'oi', contextInfo: { participant } } },
  } as unknown as WAMessage;
}

test('reply whose participant (PN) is the bot → true', () => {
  assert.equal(isReplyToBot(replyFrom(BOT_PN), botSet), true);
});

test('reply whose participant (LID) is the bot → true', () => {
  assert.equal(isReplyToBot(replyFrom(BOT_LID), botSet), true);
});

test('participant with a device suffix still matches after normalization → true', () => {
  assert.equal(isReplyToBot(replyFrom('5511999999999:12@s.whatsapp.net'), botSet), true);
});

test('reply to a different member → false', () => {
  assert.equal(isReplyToBot(replyFrom('5511888888888@s.whatsapp.net'), botSet), false);
});

test('plain message (no participant → not a reply) → false', () => {
  const msg = {
    key: { remoteJid: 'group@g.us', id: 'X' },
    message: { conversation: 'oi' },
  } as unknown as WAMessage;
  assert.equal(isReplyToBot(msg, botSet), false);
});

test('empty bot set → false', () => {
  assert.equal(isReplyToBot(replyFrom(BOT_PN), new Set()), false);
});

test('contextInfo on an imageMessage (reply-to-bot that is itself an image) → true', () => {
  const msg = {
    key: { remoteJid: 'group@g.us', id: 'X' },
    message: { imageMessage: { caption: 'olha', contextInfo: { participant: BOT_PN } } },
  } as unknown as WAMessage;
  assert.equal(isReplyToBot(msg, botSet), true);
});

test('participant empty string or null → false', () => {
  assert.equal(isReplyToBot(replyFrom(''), botSet), false);
  assert.equal(isReplyToBot(replyFrom(null), botSet), false);
});
