import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSummaryRange, formatSummariesResult } from './summary-fetch.js';
import type { DailySummaryRow } from '../daily-summary/repository.js';

const MAX_DAYS = 31;

function isRange(r: ReturnType<typeof parseSummaryRange>): r is { from: string; to: string } {
  return !('error' in r);
}

test('a valid range is normalized to ISO from/to', () => {
  const r = parseSummaryRange({ start_date: '2026-04-30', end_date: '2026-05-01' }, MAX_DAYS);
  assert.ok(isRange(r));
  assert.deepEqual(r, { from: '2026-04-30', to: '2026-05-01' });
});

test('a single day is allowed (start === end)', () => {
  const r = parseSummaryRange({ start_date: '2026-05-01', end_date: '2026-05-01' }, MAX_DAYS);
  assert.ok(isRange(r));
  assert.deepEqual(r, { from: '2026-05-01', to: '2026-05-01' });
});

test('a malformed date string is rejected', () => {
  for (const input of [
    { start_date: '30/04/2026', end_date: '2026-05-01' },
    { start_date: '2026-5-1', end_date: '2026-05-01' },
    { start_date: 'ontem', end_date: 'hoje' },
    { start_date: '2026-04-30' }, // missing end_date
    'not an object',
    null,
  ]) {
    const r = parseSummaryRange(input, MAX_DAYS);
    assert.ok('error' in r, `expected error for ${JSON.stringify(input)}`);
  }
});

test('an impossible calendar date is rejected', () => {
  const r = parseSummaryRange({ start_date: '2026-02-30', end_date: '2026-03-01' }, MAX_DAYS);
  assert.ok('error' in r);
  const r2 = parseSummaryRange({ start_date: '2026-13-01', end_date: '2026-13-02' }, MAX_DAYS);
  assert.ok('error' in r2);
});

test('an inverted range (start > end) is rejected', () => {
  const r = parseSummaryRange({ start_date: '2026-05-10', end_date: '2026-05-01' }, MAX_DAYS);
  assert.ok('error' in r);
  assert.match(r.error, /invertido/);
});

test('a span over the cap is rejected with the cap named', () => {
  const r = parseSummaryRange({ start_date: '2026-01-01', end_date: '2026-03-01' }, MAX_DAYS);
  assert.ok('error' in r);
  assert.match(r.error, /31 dias/);
});

test('a span exactly at the cap is allowed', () => {
  // 2026-05-01 .. 2026-05-31 inclusive = 31 days
  const r = parseSummaryRange({ start_date: '2026-05-01', end_date: '2026-05-31' }, MAX_DAYS);
  assert.ok(isRange(r));
});

test('empty rows render a clear "nothing saved" message', () => {
  const out = formatSummariesResult([], '2026-04-30', '2026-05-01');
  assert.match(out, /Nenhum resumo diário salvo/);
  assert.match(out, /2026-04-30 a 2026-05-01/);
});

test('present days are rendered with date headers', () => {
  const rows: DailySummaryRow[] = [
    { summary_date: '2026-04-30', content: 'decisão sobre orçamento' },
    { summary_date: '2026-05-01', content: 'feriado, pouca atividade' },
  ];
  const out = formatSummariesResult(rows, '2026-04-30', '2026-05-01');
  assert.match(out, /### 2026-04-30\ndecisão sobre orçamento/);
  assert.match(out, /### 2026-05-01\nferiado, pouca atividade/);
  assert.doesNotMatch(out, /Sem resumo salvo/); // no gaps
});

test('missing days in the requested range are named', () => {
  const rows: DailySummaryRow[] = [
    { summary_date: '2026-04-29', content: 'a' },
    { summary_date: '2026-05-01', content: 'c' },
  ];
  const out = formatSummariesResult(rows, '2026-04-29', '2026-05-01');
  assert.match(out, /Sem resumo salvo para: 2026-04-30\./);
});
