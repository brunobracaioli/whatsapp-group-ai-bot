-- 0005_agent_persona.sql — DB-driven, editable agent PERSONA (SPEC Slice G).
-- Migrations are immutable: this is additive over 0001..0004.
--
-- The system prompt is split in code into a LOCKED part (security /
-- prompt-injection rules + tool-usage mechanics, never user-editable) and an
-- editable PERSONA (who the bot is + tone). The persona can be set globally
-- (agent_settings.global_persona) or overridden per group
-- (target_groups.custom_instructions). The worker reads these live (its 60s
-- target-group cache + a sibling settings cache), so an edit from the admin
-- dashboard takes effect on the next mention without a redeploy.

-- Per-group persona override. NULL → fall back to the global persona, then to
-- the code default (DEFAULT_PERSONA). Existing rows stay NULL → behaviour
-- unchanged.
alter table target_groups
  add column if not exists custom_instructions text;

-- Global key/value settings (currently only key='global_persona'). Kept generic
-- so future global toggles can live here without another migration.
create table if not exists agent_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

-- Defense in depth: RLS on, NO policies (mirrors 0002_enable_rls_deny_all.sql).
-- The worker and the dashboard both use the service-role key, which bypasses
-- RLS; any anon / publishable-key access is denied by default.
alter table agent_settings enable row level security;
