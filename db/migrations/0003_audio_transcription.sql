-- 0003_audio_transcription.sql — STT voice-note support (SPEC Slice B).
-- Migrations are immutable: this is additive over 0001_init.sql
-- (0002 = enable_rls_deny_all, applied earlier).

-- Distinguishes typed messages from transcribed voice notes. Existing rows and
-- text messages default to 'text'; transcribed audio is stored as 'audio' with
-- the transcript (prefixed) in `content`.
alter table messages
  add column if not exists message_type text not null default 'text';
-- expected values: 'text' | 'audio'
