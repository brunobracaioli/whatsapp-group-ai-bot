import { z } from 'zod';

/**
 * Typed, validated environment contract (SPEC §6).
 *
 * Parsed once at import time — any missing/invalid value fails the process fast,
 * before a socket is ever opened. In dev, values come from `.env.local`
 * (loaded via `node --env-file`); in prod they come from the host's root-only `.env` (docker compose `env_file`).
 */

// Supabase recently renamed the "service_role" key to "secret" key (sb_secret_…).
// Accept the SPEC name first, fall back to the modern name so existing local
// secrets keep working without edits.
const supabaseServiceRoleKey = z
  .string()
  .min(1, 'SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) is required');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

    // --- Anthropic ---
    ANTHROPIC_API_KEY: z.string().min(1),
    AI_MODEL: z.string().min(1),
    SUMMARY_MODEL: z.string().min(1),
    WEEKLY_MODEL: z.string().min(1),

    // --- OpenAI (STT — voice-note transcription) ---
    OPENAI_API_KEY: z.string().optional(),
    // Note: z.coerce.boolean() treats any non-empty string (incl. "false") as
    // true — parse the string explicitly so STT_ENABLED=false actually disables.
    STT_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    STT_MODEL: z.string().min(1).default('gpt-4o-mini-transcribe'),
    STT_LANGUAGE: z.string().min(1).default('pt'),
    STT_MAX_AUDIO_SECONDS: z.coerce.number().int().positive().default(300),

    // --- Vision (image understanding on mention) ---
    // Reuses ANTHROPIC_API_KEY / AI_MODEL (already required); no extra key.
    // Same explicit string parse as STT_ENABLED — z.coerce.boolean() would
    // treat "false" as true.
    VISION_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    VISION_MAX_IMAGE_MB: z.coerce.number().int().positive().default(5),

    // --- Documents (PDF understanding on mention) ---
    // Reuses ANTHROPIC_API_KEY / AI_MODEL (already required); no extra key.
    // Mention-only / on-demand like vision — PDFs are never ingested. Same
    // explicit string parse as STT_ENABLED — z.coerce.boolean() treats "false"
    // as true. Caps are cost/DoS guards (Anthropic accepts up to 32MB/100 pages;
    // the defaults stay well under that to bound per-mention token spend).
    DOC_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    DOC_MAX_MB: z.coerce.number().int().positive().default(10),
    DOC_MAX_PAGES: z.coerce.number().int().positive().default(30),

    // --- Reply trigger (respond when a member replies to / quotes the bot) ---
    // Structural, no new key/cost class — only changes WHEN the existing mention
    // path fires. Same explicit string parse as STT_ENABLED (z.coerce.boolean()
    // treats "false" as true).
    REPLY_TRIGGER_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),

    // --- ElevenLabs (TTS — reply with audio when explicitly asked) ---
    // Mention-only / on-demand: the bot speaks only when the mentioning user
    // asks for it (Claude decides via the `reply_with_voice` tool). Same
    // explicit string parse as STT_ENABLED — z.coerce.boolean() treats "false"
    // as true.
    TTS_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    ELEVENLABS_API_KEY: z.string().optional(),
    ELEVENLABS_VOICE_ID: z.string().optional(),
    ELEVENLABS_MODEL_ID: z.string().min(1).default('eleven_flash_v2_5'),
    TTS_MAX_CHARS: z.coerce.number().int().positive().default(800),

    // --- Daily-summary range fetch (tool fetch_daily_summaries on mention) ---
    // Mention-only / on-demand: the model fetches already-stored dailies when a
    // member asks for a recap of a day/range. Reuses AI_MODEL; no new key. Same
    // explicit string parse as STT_ENABLED — z.coerce.boolean() treats "false"
    // as true. SUMMARY_FETCH_MAX_DAYS caps the requested span (validation/DoS).
    SUMMARY_FETCH_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    SUMMARY_FETCH_MAX_DAYS: z.coerce.number().int().positive().max(366).default(31),

    // --- Web access (native Claude web_search + web_fetch on mention) ---
    // Mention-only / on-demand: the model searches the open web or reads a
    // user-pasted link. Server-side (Anthropic runs search/fetch) → no outbound
    // HTTP from the worker, no SSRF, no new key (reuses ANTHROPIC_API_KEY).
    // WEB_SEARCH_ENABLED is the master kill-switch for BOTH tools; same explicit
    // string parse as STT_ENABLED (z.coerce.boolean() treats "false" as true).
    // Cost is metered — the MAX_USES caps + rate-limit + the flag bound it.
    WEB_SEARCH_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    WEB_SEARCH_MAX_USES: z.coerce.number().int().positive().default(5),
    WEB_FETCH_MAX_USES: z.coerce.number().int().positive().default(5),
    WEB_FETCH_MAX_CONTENT_TOKENS: z.coerce.number().int().positive().default(100_000),
    // Optional CSV of domains Claude must never search/fetch. Empty → no block
    // list (open internet). Whitespace/empties dropped; deduped.
    WEB_BLOCKED_DOMAINS: z
      .string()
      .default('')
      .transform((v) =>
        Array.from(
          new Set(
            v
              .split(',')
              .map((d) => d.trim())
              .filter((d) => d.length > 0),
          ),
        ),
      ),

    // --- Group admin (auto-discovery + owner approval) ---
    // When the bot sees an unknown group it registers it as 'pending' (no
    // ingestion, no replies) and DMs the owner (BOT_OWNER_JID) to approve. The
    // owner approves via DM commands. Reuses BOT_OWNER_JID; no new key. Same
    // explicit string parse as STT_ENABLED — z.coerce.boolean() treats "false"
    // as true. The NOTIFY caps bound a mass-add burst (anti-spam/DoS).
    GROUP_DISCOVERY_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    GROUP_DISCOVERY_NOTIFY_MAX: z.coerce.number().int().positive().default(10),
    GROUP_DISCOVERY_NOTIFY_WINDOW_S: z.coerce.number().int().positive().default(3600),

    // --- Supabase ---
    SUPABASE_URL: z.string().url(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
    SUPABASE_SECRET_KEY: z.string().optional(),

    // --- WhatsApp / Bot ---
    WA_PHONE_NUMBER: z
      .string()
      .regex(/^\d{8,15}$/, 'WA_PHONE_NUMBER must be E.164 digits without "+", e.g. 5511999999999'),
    BOT_OWNER_JID: z.string().min(1),
    TARGET_GROUP_JID: z.string().optional(),

    // --- Behaviour ---
    TZ: z.string().default('America/Sao_Paulo'),
    MENTION_RL_MAX: z.coerce.number().int().positive().default(5),
    MENTION_RL_WINDOW_S: z.coerce.number().int().positive().default(60),
    CONTEXT_MSG_LIMIT: z.coerce.number().int().positive().max(200).default(30),
    // Output-token ceiling for a group reply. This is a CEILING, not a target —
    // the model uses only what it needs, so raising it doesn't lengthen normal
    // replies, it just stops long answers (e.g. a summary of a fetched link)
    // from being cut mid-sentence (stop_reason 'max_tokens'). 2048 tokens still
    // fits comfortably in one WhatsApp message (~65k char limit).
    REPLY_MAX_TOKENS: z.coerce.number().int().positive().max(8192).default(2048),
    // Daily-summary scaling guards. SUMMARY_MAX_INPUT_TOKENS is the input-token
    // budget above which the daily summary switches from a single Claude call to
    // map-reduce (default leaves headroom under the 200k Haiku context for the
    // system prompt + output). SUMMARY_FETCH_PAGE_SIZE paginates the day's fetch
    // so the full day is read regardless of the PostgREST server-side max-rows.
    SUMMARY_MAX_INPUT_TOKENS: z.coerce.number().int().positive().default(150_000),
    SUMMARY_FETCH_PAGE_SIZE: z.coerce.number().int().positive().max(1000).default(1000),
    REPLY_JITTER_MIN_MS: z.coerce.number().int().nonnegative().default(1000),
    REPLY_JITTER_MAX_MS: z.coerce.number().int().nonnegative().default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // --- Liveness watchdog (detects a socket that died without a `close`) ---
    // The reconnect loop is close-driven, so a socket that stops delivering
    // events WITHOUT emitting `close` leaves the worker dead while the host still
    // reports the container as running. Same explicit
    // string parse as STT_ENABLED — z.coerce.boolean() treats "false" as true.
    // Silence is only suspicion; an active probe decides, so a quiet group
    // never causes a restart.
    WATCHDOG_ENABLED: z
      .string()
      .default('true')
      .transform((v) => {
        const s = v.trim().toLowerCase();
        return s === 'true' || s === '1' || s === 'yes';
      }),
    WATCHDOG_CHECK_INTERVAL_S: z.coerce.number().int().positive().default(60),
    WATCHDOG_STALE_AFTER_S: z.coerce.number().int().positive().default(900),
    WATCHDOG_PROBE_TIMEOUT_S: z.coerce.number().int().positive().default(20),
    WATCHDOG_MAX_PROBE_FAILURES: z.coerce.number().int().positive().default(3),
  })
  .transform((raw, ctx) => {
    const serviceRoleKey = raw.SUPABASE_SERVICE_ROLE_KEY ?? raw.SUPABASE_SECRET_KEY;
    const parsedServiceRole = supabaseServiceRoleKey.safeParse(serviceRoleKey);
    if (!parsedServiceRole.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) is required',
        path: ['SUPABASE_SERVICE_ROLE_KEY'],
      });
      return z.NEVER;
    }
    // A stale window at or below the check interval would fire the probe on
    // essentially every tick — pointless load and log noise.
    if (raw.WATCHDOG_STALE_AFTER_S <= raw.WATCHDOG_CHECK_INTERVAL_S) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'WATCHDOG_STALE_AFTER_S must be > WATCHDOG_CHECK_INTERVAL_S',
        path: ['WATCHDOG_STALE_AFTER_S'],
      });
      return z.NEVER;
    }
    if (raw.REPLY_JITTER_MAX_MS < raw.REPLY_JITTER_MIN_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'REPLY_JITTER_MAX_MS must be >= REPLY_JITTER_MIN_MS',
        path: ['REPLY_JITTER_MAX_MS'],
      });
      return z.NEVER;
    }
    // STT requires an OpenAI key — fail fast rather than silently dropping audio.
    if (raw.STT_ENABLED && !raw.OPENAI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'OPENAI_API_KEY is required when STT_ENABLED=true (set STT_ENABLED=false to disable)',
        path: ['OPENAI_API_KEY'],
      });
      return z.NEVER;
    }
    // TTS needs both an ElevenLabs key and a voice — fail fast rather than
    // silently never speaking.
    if (raw.TTS_ENABLED && (!raw.ELEVENLABS_API_KEY || !raw.ELEVENLABS_VOICE_ID)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are required when TTS_ENABLED=true (set TTS_ENABLED=false to disable)',
        path: ['ELEVENLABS_API_KEY'],
      });
      return z.NEVER;
    }
    return { ...raw, SUPABASE_SERVICE_ROLE_KEY: parsedServiceRole.data };
  });

function loadEnv() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // Print field-level issues without leaking secret *values*.
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    // eslint-disable-next-line no-console -- pre-logger boot failure
    console.error(`Invalid environment configuration:\n${issues}`);
    process.exit(1);
  }
  return parsed.data;
}

export type Env = z.infer<typeof envSchema>;
export const env: Env = loadEnv();
