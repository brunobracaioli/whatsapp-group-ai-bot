import { supabase } from '../../infra/supabase.js';
import { logger } from '../../config/logger.js';

const log = logger.child({ module: 'group-ai-settings-repo' });

/** Key under which the global persona is stored in `agent_settings`. */
const GLOBAL_PERSONA_KEY = 'global_persona';

/**
 * Cached read of the global persona (`agent_settings.global_persona`), mirroring
 * the target-group cache in {@link ../ingestion/repository.ts}: a short TTL so a
 * dashboard edit takes effect within ≤60s without a worker redeploy, while not
 * hitting the DB on every mention. `null` means "no global persona set" → the
 * caller falls back to the code default.
 */
let cache: { at: number; value: string | null } | null = null;
const SETTINGS_CACHE_TTL_MS = 60_000;

export async function getGlobalPersona(): Promise<string | null> {
  const now = Date.now();
  if (cache && now - cache.at < SETTINGS_CACHE_TTL_MS) return cache.value;

  const { data, error } = await supabase
    .from('agent_settings')
    .select('value')
    .eq('key', GLOBAL_PERSONA_KEY)
    .maybeSingle();
  if (error) {
    // Don't break replies on a settings read failure — log and fall back to the
    // code default (returning null). Don't cache the failure.
    log.warn({ err: error.message }, 'getGlobalPersona failed — using default persona');
    return null;
  }
  const value = (data?.value ?? null) as string | null;
  cache = { at: now, value };
  return value;
}

/** Invalidate the settings cache (e.g. after an in-process config change). */
export function invalidateSettingsCache(): void {
  cache = null;
}
