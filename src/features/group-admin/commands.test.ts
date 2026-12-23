import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAdminCommand } from './commands.js';

test('non-command text is "none" (owner chatting → ignored)', () => {
  assert.deepEqual(parseAdminCommand('oi, tudo bem?'), { kind: 'none' });
  assert.deepEqual(parseAdminCommand(''), { kind: 'none' });
  assert.deepEqual(parseAdminCommand(null), { kind: 'none' });
  assert.deepEqual(parseAdminCommand(undefined), { kind: 'none' });
});

test('/grupos (and aliases) → list', () => {
  assert.deepEqual(parseAdminCommand('/grupos'), { kind: 'list' });
  assert.deepEqual(parseAdminCommand('/GRUPOS'), { kind: 'list' });
  assert.deepEqual(parseAdminCommand('  /lista  '), { kind: 'list' });
  assert.deepEqual(parseAdminCommand('/groups'), { kind: 'list' });
});

test('/ajuda (and aliases) → help', () => {
  assert.deepEqual(parseAdminCommand('/ajuda'), { kind: 'help' });
  assert.deepEqual(parseAdminCommand('/help'), { kind: 'help' });
});

test('/ativar <ref> → approve with ref (index or jid)', () => {
  assert.deepEqual(parseAdminCommand('/ativar 2'), { kind: 'approve', ref: '2' });
  assert.deepEqual(parseAdminCommand('/aprovar 10'), { kind: 'approve', ref: '10' });
  assert.deepEqual(parseAdminCommand('/ativar 120363000@g.us'), {
    kind: 'approve',
    ref: '120363000@g.us',
  });
});

test('/desativar and /rejeitar carry their ref', () => {
  assert.deepEqual(parseAdminCommand('/desativar 1'), { kind: 'disable', ref: '1' });
  assert.deepEqual(parseAdminCommand('/pausar 3'), { kind: 'disable', ref: '3' });
  assert.deepEqual(parseAdminCommand('/rejeitar 4'), { kind: 'reject', ref: '4' });
  assert.deepEqual(parseAdminCommand('/ignorar 5'), { kind: 'reject', ref: '5' });
});

test('a mutating verb without a ref falls back to help (never guesses)', () => {
  assert.deepEqual(parseAdminCommand('/ativar'), { kind: 'help' });
  assert.deepEqual(parseAdminCommand('/desativar   '), { kind: 'help' });
  assert.deepEqual(parseAdminCommand('/rejeitar'), { kind: 'help' });
});

test('unknown slash command → help', () => {
  assert.deepEqual(parseAdminCommand('/foobar'), { kind: 'help' });
  assert.deepEqual(parseAdminCommand('/'), { kind: 'help' });
});

test('case-insensitive verb, ref preserved verbatim', () => {
  assert.deepEqual(parseAdminCommand('/AtIvAr  AbC@g.us'), { kind: 'approve', ref: 'AbC@g.us' });
});
