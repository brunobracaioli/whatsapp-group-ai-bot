# 2. Multi-group onboarding via owner-approved auto-discovery

## Status

Accepted

## Context

The worker runs as a single linked-device on one WhatsApp number. We want to use
**that same number in several groups** without the groups' conversations or
summaries bleeding into each other, and without the bot starting to answer in a
group the owner never approved.

Two facts shaped the decision:

1. **Memory was already isolated by `group_jid`.** Every persisted row
   (`messages`, `daily_summaries`, `weekly_summaries`) is partitioned by
   `group_jid` with per-group unique constraints, and every read is group-scoped:
   `getRecentMessages(groupJid)` / `loadGroupContext(groupJid)`, the daily/weekly
   crons loop `getEnabledGroups()` per group, and the `fetch_daily_summaries`
   tool binds `group_jid` in the executor (never a model parameter). So
   multi-group needed **no isolation change** — the gap was purely *onboarding*:
   a group only became active by manually inserting a row into `target_groups`.

2. **The owner may operate from the bot's own phone** (single-number setup:
   `BOT_OWNER_JID == WA_PHONE_NUMBER`). The weekly summary already delivers to
   that self-chat. The main risk: someone could add the bot to
   an arbitrary group and it would start replying unnoticed.

Manual DB inserts don't scale and require DB access per group; auto-enabling
every group the bot is added to defeats the control requirement.

## Decision

Introduce a `group-admin` slice (`src/features/group-admin/`, SPEC Slice F) that
onboards groups **automatically but inert by default, gated on owner approval**:

- **Auto-discovery, pending by default.** On a message from a group not in
  `target_groups`, register it as `status='pending'` (`enabled=false`,
  `ai_enabled=false`, `discovered_at=now`) and notify the owner once. Pending
  groups are **never ingested** (the ingestion gate already declines when
  `enabled=false`, so message contents are not persisted) and **never answered**.
  Registration is idempotent (`insertPendingGroup` returns `true` only on a new
  row → notify exactly once), with an additional in-process notify rate-limit to
  bound a mass-add burst.

- **Owner approval via an owner-only command channel.** Commands `/grupos`,
  `/ativar <n|jid>`, `/desativar <n|jid>`, `/rejeitar <n|jid>`, `/ajuda`.
  Approval flips `enabled`/`ai_enabled`/`status` (`active` enables both;
  `rejected`/disabled clears both). The parser (`commands.ts`) is pure and
  unit-tested; it maps text to a closed union and never executes anything.

- **The admin channel is structurally the owner's chat, never a group.** A
  command typed inside a group (`@g.us`) is ignored — a member cannot
  self-approve (prompt-injection defense; mirrors the project rule of never
  approving from channel messages).

- **Self-chat recognized via `botJids`, not the PN.** In the single-number setup
  the owner's chat is the bot's "message yourself" self-chat, which WhatsApp v7
  keys by the bot's **LID** (`…@lid`), while `BOT_OWNER_JID` is the **PN**
  (`…@s.whatsapp.net`). Because `sameUser` treats PN and LID as distinct
  namespaces, `owner-guard.ts:isOwnerCommand` recognizes the self-chat by matching
  `remoteJid` against `botJids` (which carries **both** namespaces) **before** any
  PN-based owner comparison, and accepts `fromMe=true` there. A *separate* owner
  number falls back to `sameUser(remoteJid, ownerJid)` + `fromMe=false`. The `/`
  prefix in the parser disambiguates owner commands from the bot's own self-sends
  (weekly summary, discovery notice), which are `fromMe=true` too but never start
  with `/`.

- **Per-group rate limit.** The anti-ban sliding window (ADR 0001) is keyed by
  `(group_jid, sender_jid)` so a user exhausting their budget in one group cannot
  be silenced in another.

- **Schema.** Migration `0004` adds `status` (default `'active'`, so existing and
  manually-inserted rows stay enabled) and `discovered_at`.

- **No new secret** (reuses `BOT_OWNER_JID`); master kill-switch
  `GROUP_DISCOVERY_ENABLED`.

## Consequences

- **Positive:** self-service onboarding with no manual DB edits; the bot never
  talks in an unapproved group; cross-group isolation is unchanged (and the
  approval path adds no cross-group read); no SSRF, no new secret; the pure
  parser and guard are unit-tested; mass-add is bounded (inert pending rows +
  notify dedupe/rate-limit). The same guard already supports a future
  separate-owner-number setup with no code change.

- **Trade-off — discovery is message-driven.** It fires on the first message in
  the new group, not the exact "added to group" event. Acceptable: a silent group
  is irrelevant, and the trigger message is not persisted. We deliberately avoided
  `group-participants.update` (more fragile in Baileys v7).

- **Trade-off — list index stability.** The `/grupos` index is stable only by
  `(created_at, group_jid)`; if the set changes between listing and `/ativar <n>`
  the index could shift, so commands also accept the full `group_jid`.

- **Trade-off — shared self-chat.** With `owner == bot`, the weekly summary and
  admin commands share the self-chat; disambiguated purely by the `/` prefix.

- **Trade-off — reply latency.** A reply includes the intentional 1–4s anti-ban
  jitter (`REPLY_JITTER_MIN/MAX_MS`) plus model latency. This is by design, not a
  defect.

- **Gotcha discovered in production.** The LID-keyed self-chat initially broke the
  channel: the first guard did the PN-based `sameUser(remoteJid, ownerJid)`
  early-return before the self-chat check, so the LID self-chat never matched. The
  fix (match `botJids` first) was confirmed end-to-end. **Any future owner-DM /
  self-chat feature must match the self-chat against `botJids`, never the PN-form
  `BOT_OWNER_JID`.**

- **Alternatives considered:** manual DB insert (status quo — rejected: friction,
  needs DB access); auto-approve every group (rejected: defeats owner control);
  separate owner number / true burner bot (viable and supported by the
  `fromMe=false` branch, but not required: the single-number setup is the simplest start).

- **Revisit if:** the worker scales beyond one machine (per-group rate-limit state
  would need an external store, like ADR 0001), or an exact "added" trigger is
  needed (`group-participants.update`), or a separate owner number is adopted
  (already supported).

## References

- SPEC §7 Slice F, §5 (`target_groups.status`), §6 (`GROUP_DISCOVERY_*`), §8.
- Threat model: `docs/security/threats/group-admin.md` (STRIDE).
- How-to: `docs/how-to/manage-groups.md`.
- Migration: `db/migrations/0004_group_approval.sql`.
- Related: ADR 0001 (in-process rate limiting — the window this feature re-keys).
