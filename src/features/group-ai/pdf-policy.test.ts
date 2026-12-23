import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPdf, type PdfCaps } from './pdf-policy.js';

const caps: PdfCaps = { maxBytes: 10 * 1024 * 1024, maxPages: 30 };

test('a PDF within both caps is ok', () => {
  assert.equal(
    classifyPdf({ mimetype: 'application/pdf', fileLength: 1_000_000, pageCount: 5 }, caps),
    'ok',
  );
});

test('a PDF over the byte cap is too_large', () => {
  assert.equal(
    classifyPdf({ mimetype: 'application/pdf', fileLength: 20 * 1024 * 1024, pageCount: 2 }, caps),
    'too_large',
  );
});

test('a PDF over the page cap is too_large', () => {
  assert.equal(
    classifyPdf({ mimetype: 'application/pdf', fileLength: 100, pageCount: 31 }, caps),
    'too_large',
  );
});

test('a non-PDF mimetype is none (allowlist)', () => {
  assert.equal(
    classifyPdf(
      {
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        fileLength: 100,
      },
      caps,
    ),
    'none',
  );
});

test('mimetype with charset parameter is still recognised', () => {
  assert.equal(
    classifyPdf({ mimetype: 'application/pdf; charset=binary', fileLength: 100 }, caps),
    'ok',
  );
});

test('absent metadata is none', () => {
  assert.equal(classifyPdf(null, caps), 'none');
  assert.equal(classifyPdf(undefined, caps), 'none');
  assert.equal(classifyPdf({ mimetype: null }, caps), 'none');
});

test('a PDF with no pageCount falls back to the byte cap only', () => {
  // pageCount absent → page cap cannot apply; within the byte cap → ok.
  assert.equal(classifyPdf({ mimetype: 'application/pdf', fileLength: 500 }, caps), 'ok');
  // …and still too_large when the bytes exceed the cap.
  assert.equal(
    classifyPdf({ mimetype: 'application/pdf', fileLength: 11 * 1024 * 1024 }, caps),
    'too_large',
  );
});
