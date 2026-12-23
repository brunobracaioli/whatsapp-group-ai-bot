-- 0002_enable_rls_deny_all.sql — defense in depth (SPEC §5/§8).
-- Additive over 0001_init.sql.

-- Enable RLS on all tables with NO policies. The worker uses the service-role
-- key, which bypasses RLS. Any anon / publishable-key access is therefore
-- denied by default.
alter table wa_auth_state   enable row level security;
alter table target_groups   enable row level security;
alter table messages        enable row level security;
alter table daily_summaries enable row level security;
alter table weekly_summaries enable row level security;
