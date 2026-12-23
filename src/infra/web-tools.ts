import type Anthropic from '@anthropic-ai/sdk';

/**
 * Pure builder for Claude's NATIVE server-side web tools (SPEC Slice C).
 *
 * `web_search` and `web_fetch` are *server tools*: we only declare them in the
 * request's `tools` array — Anthropic runs the search and downloads the pages
 * server-side and returns the result in the same turn. So (unlike the client
 * tool `fetch_daily_summaries`) there is no executor, no `tool_result` to feed
 * back, and crucially no outbound HTTP from our worker → no SSRF surface.
 *
 * This module is env-free and pure so the tool assembly (caps, blocked domains,
 * beta gating) is unit-tested without touching the SDK client (mirrors how
 * `pdf-policy.ts` isolates pure caps logic).
 */

/** Beta header value required by the `web_fetch_20250910` tool. */
export const WEB_FETCH_BETA = 'web-fetch-2025-09-10';

export interface WebToolsConfig {
  /** Max `web_search` calls per API request (cost/DoS bound). */
  searchMaxUses?: number;
  /** Max `web_fetch` calls per API request (cost/DoS bound). */
  fetchMaxUses?: number;
  /** Cap on fetched page text injected into context (cost/latency bound). */
  fetchMaxContentTokens?: number;
  /** Domains Claude must never search or fetch (block-list; empty → open web). */
  blockedDomains?: string[];
}

/**
 * Build the native web tool definitions. Returns `[]` when `cfg` is omitted so
 * the caller (`generateGroupReply`) registers nothing and behaviour is unchanged
 * with the feature off. A non-empty `blockedDomains` is applied to both tools
 * (Anthropic forbids combining allow- and block-lists, so we use block-only to
 * keep the internet open).
 */
export function buildWebTools(cfg?: WebToolsConfig): Anthropic.ToolUnion[] {
  if (!cfg) return [];

  const blocked =
    cfg.blockedDomains && cfg.blockedDomains.length > 0 ? cfg.blockedDomains : undefined;

  const search: Anthropic.WebSearchTool20250305 = {
    type: 'web_search_20250305',
    name: 'web_search',
    ...(cfg.searchMaxUses !== undefined ? { max_uses: cfg.searchMaxUses } : {}),
    ...(blocked ? { blocked_domains: blocked } : {}),
  };

  const fetch: Anthropic.WebFetchTool20250910 = {
    type: 'web_fetch_20250910',
    name: 'web_fetch',
    ...(cfg.fetchMaxUses !== undefined ? { max_uses: cfg.fetchMaxUses } : {}),
    ...(cfg.fetchMaxContentTokens !== undefined
      ? { max_content_tokens: cfg.fetchMaxContentTokens }
      : {}),
    ...(blocked ? { blocked_domains: blocked } : {}),
    citations: { enabled: true },
  };

  return [search, fetch];
}

/**
 * Whether any tool in the set is the beta `web_fetch_20250910` — drives the
 * `anthropic-beta: web-fetch-2025-09-10` request header. `web_search` is GA and
 * needs no header.
 */
export function needsWebFetchBeta(tools: Anthropic.ToolUnion[]): boolean {
  return tools.some((t) => 'type' in t && t.type === 'web_fetch_20250910');
}
