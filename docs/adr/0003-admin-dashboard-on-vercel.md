# 3. Admin dashboard as a Supabase-backed control plane on Vercel

## Status

Accepted

## Context

The owner manages the bot today through WhatsApp DM commands in the self-chat
(`/grupos`, `/ativar`, …) and by editing code. Two needs grew beyond that:

1. **Editing the agent's system prompt** — currently a hardcoded constant
   (`group-ai/prompt.ts:GROUP_AI_SYSTEM_PROMPT`), so any tone/behavior tweak means
   a code change + redeploy.
2. A more comfortable surface for the existing group actions, plus read access to
   summaries and the transcript.

Two facts shape the design:

- **The worker has no public ingress** — it runs outbound-only (`docker-compose.yml`
  publishes no `ports:`). This is a load-bearing security
  invariant (minimal attack surface). A frontend therefore cannot call the worker.
- **The worker already reads config live.** Group config is served from a 60s
  in-process cache (`ingestion/repository.ts:TARGET_CACHE_TTL_MS`) and the
  transcript is read fresh per message. So config written elsewhere is picked up
  within ≤60s with no redeploy and no cross-process signaling.

## Decision

Build a **separate Next.js app (`dashboard/`) deployed on Vercel** that uses
**Supabase as the shared control plane**: it reads and writes the same Postgres
the worker uses; the worker consumes those rows on its normal cache cycle.

- **System prompt split.** The prompt is divided in code into `LOCKED_PROMPT_RULES`
  (prompt-injection defenses + tool-usage mechanics, always appended, not editable)
  and an editable persona. The dashboard edits only the persona — globally
  (`agent_settings.global_persona`) or per group (`target_groups.custom_instructions`).
  The worker assembles `buildSystemPrompt(persona)` = persona (group → global →
  code default, length-clamped) + locked rules. A custom persona can never remove
  the structural defenses.
- **Auth = Supabase Auth (magic link) + `ADMIN_EMAILS` allowlist.** `requireAdmin()`
  runs on every page and server action (auth → authz → validate → act).
- **Service-role key stays server-side only** (`server-only` guard +
  `lib/supabase/admin.ts`); the browser only uses the anon key for login. RLS
  remains deny-all (migration 0002 + `agent_settings` in 0005), so a leaked anon
  key reads no application data.
- Migration `0005_agent_persona.sql` adds `target_groups.custom_instructions` and
  the `agent_settings` table.

### Alternatives rejected

- **Add an HTTP API to the worker.** Rejected — it breaks the "no public ingress"
  invariant and adds an auth surface to the always-on bot process.
- **Point a raw DB GUI (Supabase Studio / psql) at the tables.** Works but offers
  no task-shaped UX, no app-level authz/audit, and risks editing the wrong column
  (e.g. wiping the locked rules) — exactly what the persona split prevents.

## Consequences

- **Positive:** the worker keeps its minimal attack surface; prompt edits need no
  redeploy; the prompt-injection defenses are structurally guaranteed regardless of
  what the admin types; no new secret on the worker.
- **Negative / trade-offs:** a new internet-facing attack surface (mitigated — see
  `docs/security/threats/admin-dashboard.md`); a ~60s propagation delay by design
  (surfaced in the UI); two deployables to operate (VPS worker + Vercel dashboard);
  the dashboard hand-mirrors a few worker constants (`PERSONA_MAX_CHARS`, the locked
  rules text for read-only display, the approval patches) since it can't import the
  worker module.
- If instant propagation is ever needed, a follow-up could add Postgres
  LISTEN/NOTIFY or a tiny authenticated worker endpoint — out of scope here.
