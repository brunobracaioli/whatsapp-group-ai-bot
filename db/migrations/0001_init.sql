-- 0001_init.sql — initial schema for whatsapp-group-ai-bot (SPEC §5).
-- Applied with the Supabase service-role connection. Access is service-role
-- only; RLS may stay enabled (deny-all) since the worker bypasses it.

-- Baileys auth state (creds + signal keys). Replaces useMultiFileAuthState.
create table if not exists wa_auth_state (
  key         text primary key,           -- 'creds' or '<type>-<id>'
  value       jsonb not null,             -- serialized with BufferJSON
  updated_at  timestamptz not null default now()
);

-- Observed group configuration.
create table if not exists target_groups (
  group_jid   text primary key,           -- e.g. 120363xxxxxxxxxx@g.us
  name        text,
  enabled     boolean not null default true,   -- ingest messages?
  ai_enabled  boolean not null default true,   -- answer on mention?
  deliver_to  text,                        -- jid for summary delivery (group or owner DM)
  created_at  timestamptz not null default now()
);

-- Captured messages.
create table if not exists messages (
  id           bigint generated always as identity primary key,
  group_jid    text not null,
  msg_id       text not null,             -- key.id (idempotency)
  sender_jid   text not null,             -- key.participant
  sender_name  text,                      -- pushName
  content      text not null,
  message_ts   timestamptz not null,      -- messageTimestamp
  created_at   timestamptz not null default now(),
  unique (group_jid, msg_id)
);
create index if not exists idx_messages_group_ts on messages (group_jid, message_ts);

-- Daily summaries.
create table if not exists daily_summaries (
  id           bigint generated always as identity primary key,
  group_jid    text not null,
  summary_date date not null,
  content      text not null,
  model        text,
  msg_count    int,
  created_at   timestamptz not null default now(),
  unique (group_jid, summary_date)
);

-- Weekly summaries.
create table if not exists weekly_summaries (
  id           bigint generated always as identity primary key,
  group_jid    text not null,
  week_start   date not null,
  week_end     date not null,
  content      text not null,
  model        text,
  created_at   timestamptz not null default now(),
  unique (group_jid, week_start)
);
