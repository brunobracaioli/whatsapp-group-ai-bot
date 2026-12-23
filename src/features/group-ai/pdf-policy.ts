/**
 * Pure policy for deciding whether a WhatsApp document is a PDF we may hand to
 * Claude (SPEC Slice C). Kept free of Baileys/env/logger imports so it is
 * unit-testable in isolation (like `sliding-window.ts`) — the IO layer
 * (`document.ts`) normalizes the Baileys `Long` fileLength to a number and
 * builds the metadata before calling in.
 *
 * Two guards live here: a mimetype ALLOWLIST (only `application/pdf` is ever
 * downloaded and sent on) and SIZE/PAGE caps (cost / DoS — STRIDE Denial of
 * Service). Both are deliberately metadata-only so an oversized or non-PDF
 * attachment is rejected BEFORE any bytes are downloaded.
 */

export const PDF_MIME = 'application/pdf';

/** `none` → not a processable PDF (absent, or not application/pdf — allowlist).
 *  `too_large` → a PDF, but over the byte or page cap. `ok` → safe to download. */
export type PdfDecision = 'ok' | 'too_large' | 'none';

export interface PdfCaps {
  maxBytes: number;
  maxPages: number;
}

/** Already-normalized document metadata (no Baileys `Long` here — see module doc). */
export interface PdfMeta {
  mimetype?: string | null;
  fileLength?: number | null;
  pageCount?: number | null;
}

/**
 * Classify a document from its metadata alone. `pageCount` is often absent on
 * WhatsApp documents → the page cap is best-effort; the byte cap is the hard
 * guarantee (and the Anthropic API itself rejects PDFs over its own page limit,
 * which the caller degrades from gracefully).
 */
export function classifyPdf(meta: PdfMeta | null | undefined, caps: PdfCaps): PdfDecision {
  if (!meta) return 'none';

  const mime = meta.mimetype?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime !== PDF_MIME) return 'none'; // allowlist: only PDF is downloaded/sent

  const bytes = meta.fileLength ?? null;
  if (bytes !== null && bytes > caps.maxBytes) return 'too_large';

  const pages = meta.pageCount ?? null;
  if (pages !== null && pages > caps.maxPages) return 'too_large';

  return 'ok';
}
