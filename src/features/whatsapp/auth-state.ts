import {
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { supabase } from '../../infra/supabase.js';
import { logger } from '../../config/logger.js';
import { withRetry } from '../../shared/retry.js';
import { loadAuthMirror, type AuthRow, type AuthRowStore } from './auth-mirror.js';

/**
 * Baileys auth state backed by the `wa_auth_state` Supabase table (SPEC §5),
 * replacing `useMultiFileAuthState`. The container is stateless (no volume),
 * so creds + signal keys live in Postgres. Reads come from an in-memory mirror
 * loaded at boot (`auth-mirror.ts`); every write still goes to the table.
 *
 * Keys are stored as `creds` and `<type>-<id>`. Values round-trip through
 * `BufferJSON` so `Buffer`/`Uint8Array` material survives the jsonb column.
 * The adapter is generic on `type`, so v7 key classes (`lid-mapping`,
 * `device-list`, `tctoken`, …) are handled without a whitelist.
 */

const TABLE = 'wa_auth_state';
const log = logger.child({ module: 'wa-auth-state' });

// Rows per request while loading the table at boot (PostgREST caps pages at 1000).
const LOAD_PAGE_SIZE = 500;

const rowStore: AuthRowStore = {
  // Boot-time only — tolerate transient egress/DNS warmup.
  loadPage: (after) =>
    withRetry(
      async () => {
        const { data, error } = await supabase
          .from(TABLE)
          .select('key, value')
          .gt('key', after)
          .order('key')
          .limit(LOAD_PAGE_SIZE);
        if (error) throw new Error(`wa_auth_state load failed: ${error.message}`, { cause: error });
        return data as AuthRow[];
      },
      { retries: 6, baseMs: 1000, maxMs: 15_000, label: 'wa_auth_state initial load' },
    ),
  write: async ({ key, value }) => {
    const { error } = await supabase
      .from(TABLE)
      .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw new Error(`wa_auth_state write failed for ${key}: ${error.message}`);
  },
  remove: async (key) => {
    const { error } = await supabase.from(TABLE).delete().eq('key', key);
    if (error) throw new Error(`wa_auth_state delete failed for ${key}: ${error.message}`);
  },
};

export interface SupabaseAuthState {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}

export async function useSupabaseAuthState(): Promise<SupabaseAuthState> {
  const mirror = await loadAuthMirror(rowStore);
  log.info({ rows: mirror.size }, 'auth state loaded');
  const stored = mirror.read('creds') as AuthenticationCreds | undefined;
  const creds: AuthenticationCreds = stored ?? initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const result: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const id of ids) {
          let value = mirror.read(`${type}-${id}`);
          if (value === undefined) continue;
          if (type === 'app-state-sync-key') {
            // App-state sync keys must be re-wrapped or sync silently breaks.
            value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>);
          }
          result[id] = value as SignalDataTypeMap[T];
        }
        return result;
      },
      set: async (data) => {
        const tasks: Promise<void>[] = [];
        for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
          const entries = data[type];
          if (!entries) continue;
          for (const id of Object.keys(entries)) {
            const value = entries[id];
            const key = `${type}-${id}`;
            tasks.push(value ? mirror.write(key, value) : mirror.remove(key));
          }
        }
        await Promise.all(tasks);
      },
    },
  };

  return {
    state,
    saveCreds: () => mirror.write('creds', state.creds),
  };
}

/**
 * Delete all auth rows. Called on `loggedOut` so the next boot starts a clean
 * pairing instead of replaying stale, unlinkable creds.
 */
export async function wipeAuthState(): Promise<void> {
  // `neq` on a non-null column matches every row (no unconditional delete API).
  const { error } = await supabase.from(TABLE).delete().neq('key', '');
  if (error) throw new Error(`wa_auth_state wipe failed: ${error.message}`);
  log.warn('wa_auth_state wiped — re-pairing required on next boot');
}
