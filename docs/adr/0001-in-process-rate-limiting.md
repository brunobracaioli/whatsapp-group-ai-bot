# 1. In-process rate limiting instead of Upstash Redis

## Status

Accepted

## Context

The per-sender mention rate limiter (ban protection, SPEC Slice C) was backed by
Upstash Redis via the `@upstash/ratelimit` + `@upstash/redis` (REST) packages.
In production this intermittently failed with
`getaddrinfo ENOTFOUND <db>.upstash.io` (errno -3008) — flaky DNS resolution
from the host's resolver when the Upstash REST endpoint was reached over
`fetch`/undici, most often on a cold connection after the keep-alive socket had
idled out. The code retried 3× (~0.9s) and then **failed open** (allowed the
mention). Consequences: the anti-ban control was effectively disabled during
each DNS blip, and every failure added ~0.9s of latency before the reply.

Two facts make Upstash the wrong tool here:

1. **It was used in exactly one place** — the rate limiter. No heartbeat, no
   other consumer.
2. **The worker is a single, always-on process** (SPEC §2 P5, §9 — one machine,
   SPOF accepted). A networked, shared store only earns its keep when multiple
   processes/machines must share state. We do not have that problem, yet we were
   paying a network hop + DNS fragility + a fail-open dilemma to solve it.

## Decision

Replace the Upstash-backed limiter with an **in-process sliding window** (a
`Map<senderJid, timestamps[]>` in `src/features/group-ai/sliding-window.ts`,
wired by `rate-limit.ts`). Remove Upstash entirely: the `@upstash/*` packages,
`src/infra/redis.ts`, the `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`
env vars, and the corresponding production secrets.

The window is an exact sliding log (≤ `MENTION_RL_MAX` hits per
`MENTION_RL_WINDOW_S` per sender), not the weighted approximation of the previous
limiter — same intent, simpler to reason about. The pure window module takes an
injectable clock, so it is unit-tested deterministically with the native Node
test runner (no new test dependency).

## Consequences

- **Positive:** no DNS, no network, no retry latency, and the control can no
  longer fail open — the check is deterministic and runs in nanoseconds. Net
  deletion of two direct dependencies (plus a transitive), one infra file, two
  env vars, and two production secrets.
- **Trade-off:** rate-limit state lives in memory and resets on
  restart/redeploy. For a 60-second ban-protection window this is irrelevant — a
  fresh slate after a restart is harmless (arguably desirable). An attacker
  cannot trigger restarts.
- **Memory:** bounded by per-window pruning plus a `MAX_KEYS` sweep (DoS guard
  against many distinct senders); each active sender holds ≤ `MENTION_RL_MAX`
  timestamps.
- **Revisit if** the worker ever scales beyond a single machine — shared
  rate-limit state would then need an external store again.
