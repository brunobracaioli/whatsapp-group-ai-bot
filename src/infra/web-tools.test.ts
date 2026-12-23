import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { buildWebTools, needsWebFetchBeta, WEB_FETCH_BETA } from './web-tools.js';

/** Narrow a tool to the search shape by its discriminant. */
function findSearch(tools: Anthropic.ToolUnion[]): Anthropic.WebSearchTool20250305 | undefined {
  return tools.find(
    (t): t is Anthropic.WebSearchTool20250305 =>
      'type' in t && t.type === 'web_search_20250305',
  );
}

function findFetch(tools: Anthropic.ToolUnion[]): Anthropic.WebFetchTool20250910 | undefined {
  return tools.find(
    (t): t is Anthropic.WebFetchTool20250910 =>
      'type' in t && t.type === 'web_fetch_20250910',
  );
}

test('buildWebTools: undefined config registers no tools (feature off)', () => {
  assert.deepEqual(buildWebTools(undefined), []);
  assert.deepEqual(buildWebTools(), []);
});

test('buildWebTools: enabled registers both native web tools', () => {
  const tools = buildWebTools({
    searchMaxUses: 5,
    fetchMaxUses: 5,
    fetchMaxContentTokens: 100_000,
    blockedDomains: [],
  });
  assert.equal(tools.length, 2);

  const search = findSearch(tools);
  const fetch = findFetch(tools);
  assert.ok(search, 'web_search tool present');
  assert.ok(fetch, 'web_fetch tool present');
  assert.equal(search.name, 'web_search');
  assert.equal(fetch.name, 'web_fetch');
});

test('buildWebTools: caps are wired onto the tools', () => {
  const tools = buildWebTools({
    searchMaxUses: 3,
    fetchMaxUses: 7,
    fetchMaxContentTokens: 42_000,
    blockedDomains: [],
  });
  const search = findSearch(tools);
  const fetch = findFetch(tools);
  assert.equal(search?.max_uses, 3);
  assert.equal(fetch?.max_uses, 7);
  assert.equal(fetch?.max_content_tokens, 42_000);
  // Citations enabled so the model can attribute sources.
  assert.equal(fetch?.citations?.enabled, true);
});

test('buildWebTools: non-empty blocked domains apply to both tools', () => {
  const tools = buildWebTools({
    searchMaxUses: 5,
    fetchMaxUses: 5,
    fetchMaxContentTokens: 100_000,
    blockedDomains: ['evil.example', 'spam.test'],
  });
  const search = findSearch(tools);
  const fetch = findFetch(tools);
  assert.deepEqual(search?.blocked_domains, ['evil.example', 'spam.test']);
  assert.deepEqual(fetch?.blocked_domains, ['evil.example', 'spam.test']);
});

test('buildWebTools: empty blocked domains leaves the list unset (open web)', () => {
  const tools = buildWebTools({ blockedDomains: [] });
  const search = findSearch(tools);
  const fetch = findFetch(tools);
  assert.equal(search?.blocked_domains, undefined);
  assert.equal(fetch?.blocked_domains, undefined);
});

test('needsWebFetchBeta: true when web_fetch present, false otherwise', () => {
  assert.equal(needsWebFetchBeta(buildWebTools({ fetchMaxUses: 5 })), true);
  assert.equal(needsWebFetchBeta([]), false);
  // The beta string is the documented header value.
  assert.equal(WEB_FETCH_BETA, 'web-fetch-2025-09-10');
});
