import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mentionKey, resolveMentionsInText } from './mentions-text.js';

test('mentionKey extracts the user-part, dropping namespace and device suffix', () => {
  assert.equal(mentionKey('987654321098765@lid'), '987654321098765');
  assert.equal(mentionKey('5511999999999@s.whatsapp.net'), '5511999999999');
  assert.equal(mentionKey('5511999999999:3@s.whatsapp.net'), '5511999999999');
});

test('a mapped token is replaced with the name', () => {
  const out = resolveMentionsInText(
    'avisa o @987654321098765 que não vai rolar',
    new Map([['987654321098765', 'João']]),
  );
  assert.equal(out, 'avisa o João que não vai rolar');
});

test('the bot tag (mapped to "") is stripped without leaving a double space', () => {
  const out = resolveMentionsInText('@555000111 e aí, tá on?', new Map([['555000111', '']]));
  assert.equal(out, 'e aí, tá on?');
});

test('an unmapped token is left verbatim (guard handles echo)', () => {
  const out = resolveMentionsInText('fala com @123456789', new Map([['999', 'Ana']]));
  assert.equal(out, 'fala com @123456789');
});

test('multiple and repeated tokens are all resolved', () => {
  const out = resolveMentionsInText(
    '@111 e @222, depois @111 de novo',
    new Map([
      ['111', 'Ana'],
      ['222', 'Pedro'],
    ]),
  );
  assert.equal(out, 'Ana e Pedro, depois Ana de novo');
});

test('an empty replacement map returns the text unchanged', () => {
  const text = 'nada pra trocar @123';
  assert.equal(resolveMentionsInText(text, new Map()), text);
});

test('bot tag stripped + third party resolved in the same message', () => {
  const out = resolveMentionsInText(
    '@555000111 avisa o @987654321098765 que não vai rolar',
    new Map([
      ['555000111', ''],
      ['987654321098765', 'João'],
    ]),
  );
  assert.equal(out, 'avisa o João que não vai rolar');
});
