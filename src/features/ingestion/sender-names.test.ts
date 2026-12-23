import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickNamesForJids, type SenderRow as Row } from './sender-names.js';

test('resolves JIDs to names, keyed by mention user-part', () => {
  const rows: Row[] = [
    { sender_jid: '987654321098765@lid', sender_name: 'João' },
    { sender_jid: '5511999999999@s.whatsapp.net', sender_name: 'Ana' },
  ];
  const out = pickNamesForJids(rows, ['987654321098765@lid', '5511999999999@s.whatsapp.net']);
  assert.equal(out.get('987654321098765'), 'João');
  assert.equal(out.get('5511999999999'), 'Ana');
});

test('matches across device suffixes (sameUser normalization)', () => {
  const rows: Row[] = [{ sender_jid: '5511999999999:7@s.whatsapp.net', sender_name: 'Ana' }];
  const out = pickNamesForJids(rows, ['5511999999999@s.whatsapp.net']);
  assert.equal(out.get('5511999999999'), 'Ana');
});

test('newest (first) non-empty name wins for a repeated author', () => {
  const rows: Row[] = [
    { sender_jid: '111@lid', sender_name: 'Novo Nome' },
    { sender_jid: '111@lid', sender_name: 'Nome Antigo' },
  ];
  const out = pickNamesForJids(rows, ['111@lid']);
  assert.equal(out.get('111'), 'Novo Nome');
});

test('an unresolved JID is simply absent from the map', () => {
  const rows: Row[] = [{ sender_jid: '111@lid', sender_name: 'Ana' }];
  const out = pickNamesForJids(rows, ['999@lid']);
  assert.equal(out.has('999'), false);
  assert.equal(out.size, 0);
});

test('rows with empty/whitespace names are skipped', () => {
  const rows: Row[] = [
    { sender_jid: '111@lid', sender_name: '   ' },
    { sender_jid: '111@lid', sender_name: 'Ana' },
  ];
  const out = pickNamesForJids(rows, ['111@lid']);
  assert.equal(out.get('111'), 'Ana');
});

test('empty JID list short-circuits to an empty map', () => {
  const rows: Row[] = [{ sender_jid: '111@lid', sender_name: 'Ana' }];
  assert.equal(pickNamesForJids(rows, []).size, 0);
});
