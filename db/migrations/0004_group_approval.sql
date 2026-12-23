-- 0004_group_approval.sql — multi-group onboarding com aprovação do dono (SPEC Slice F).
-- Migrations are immutable: this is additive over 0001_init.sql
-- (0002 = enable_rls_deny_all, 0003 = audio_transcription, applied earlier).

-- Approval state for a target group. Auto-discovered groups are inserted as
-- 'pending' (with enabled=false, ai_enabled=false) by the app and only flip to
-- 'active' after the owner approves via DM. The default is 'active' so EXISTING
-- rows and any manual insert stay enabled — only
-- auto-discovery writes 'pending' explicitly.
alter table target_groups
  add column if not exists status text not null default 'active';
-- expected values: 'pending' | 'active' | 'rejected'
alter table target_groups
  drop constraint if exists target_groups_status_check;
alter table target_groups
  add constraint target_groups_status_check
  check (status in ('pending', 'active', 'rejected'));

-- When the bot first saw (auto-discovered) the group. Null for manually-managed
-- rows; used only for a stable ordering of the owner's `/grupos` list.
alter table target_groups
  add column if not exists discovered_at timestamptz;
