import type Anthropic from '@anthropic-ai/sdk';

/**
 * Reconstruct the assistant's text answer from a response `content` array —
 * ALL text blocks concatenated in order, not just the first.
 *
 * With the native server tools (`web_search`/`web_fetch`) the answer is split
 * across multiple `text` blocks, interleaved with `server_tool_use` and
 * tool-result blocks, and (with citations enabled on `web_fetch`) fragmented
 * further at citation boundaries. Returning only the first block truncated the
 * reply to its preamble — the post-fetch content was silently dropped. Joining
 * with '' faithfully reconstructs the prose: citation splits are mid-text and
 * each block already carries its own surrounding whitespace.
 *
 * Pure + SDK-type-only (no client, no env) so it unit-tests without booting the
 * Anthropic client.
 */
export function joinTextBlocks(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}
