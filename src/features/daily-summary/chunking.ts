import type { StoredMessage } from '../ingestion/repository.js';

/**
 * Pure transcript-sizing helpers for the daily summary (SPEC Slice D).
 *
 * Kept dependency-free (type-only import, no `env`/SDK) so it is unit-testable
 * in isolation — same rationale as `group-ai/mention.ts` and `pdf-policy.ts`.
 */

// A coarse char→token heuristic. Anthropic does not expose a local tokenizer;
// ~4 chars/token is a safe over-estimate for Portuguese prose, which is what we
// want here (better to under-fill a chunk than to overflow the context window).
const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// Mirrors `buildTranscript` line shape (`Name: content`) so per-message token
// accounting matches the rendered transcript. Duplicated (not imported) to keep
// this module env-free.
function renderLine(m: StoredMessage): string {
  const name = m.sender_name?.trim() || 'Unknown';
  return `${name}: ${m.content}`;
}

/**
 * Split messages into chronological chunks whose rendered transcript each stays
 * within `budgetTokens`. Greedy accumulation: a message that would overflow the
 * current chunk starts a new one. Guarantees: order preserved, every input
 * message present exactly once, no empty chunk. A single message larger than the
 * budget gets its own (over-budget) chunk rather than being dropped or split.
 */
export function chunkMessages(messages: StoredMessage[], budgetTokens: number): StoredMessage[][] {
  const chunks: StoredMessage[][] = [];
  let current: StoredMessage[] = [];
  let currentTokens = 0;

  for (const m of messages) {
    const lineTokens = estimateTokens(renderLine(m)) + 1; // +1 ≈ the '\n' join
    if (current.length > 0 && currentTokens + lineTokens > budgetTokens) {
      chunks.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(m);
    currentTokens += lineTokens;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
