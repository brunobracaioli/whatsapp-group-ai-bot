import {
  initAuthCreds,
  BufferJSON,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { supabase } from '../../infra/supabase.js';
import { logger } from '../../config/logger.js';
import { withRetry } from '../../shared/retry.js';

/**
 * Baileys auth state backed by the `wa_auth_state` Supabase table (SPEC §5),
 * replacing `useMultiFileAuthState`. The container is stateless (no volume),
 * so creds + signal keys live in Postgres.
 *
 * Keys are stored as `creds` and `<type>-<id>`. Values round-trip through
 * `BufferJSON` so `Buffer`/`Uint8Array` material survives the jsonb column.
 * The adapter is generic on `type`, so v7 key classes (`lid-mapping`,
 * `device-list`, `tctoken`, …) are handled without a whitelist.
 */

const TABLE = 'wa_auth_state';
const log = logger.child({ module: 'wa-auth-state' });

async function readRow(key: string): Promise<unknown | undefined> {
  const { data, error } = await supabase.from(TABLE).select('value').eq('key', key).maybeSingle();
  if (error) throw new Error(`wa_auth_state read failed for ${key}: ${error.message}`, { cause: error });
  if (!data) return undefined;
  // `value` is stored as the BufferJSON-serialized object; revive Buffers.
  return JSON.parse(JSON.stringify(data.value), BufferJSON.reviver);
}

async function writeRow(key: string, value: unknown): Promise<void> {
  // Round-trip through the replacer so Buffers become `{type:'Buffer',data:[…]}`
  // plain JSON before they hit the jsonb column.
  const serialized = JSON.parse(JSON.stringify(value, BufferJSON.replacer));
  const { error } = await supabase
    .from(TABLE)
    .upsert({ key, value: serialized, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new Error(`wa_auth_state write failed for ${key}: ${error.message}`);
}

async function deleteRow(key: string): Promise<void> {
  const { error } = await supabase.from(TABLE).delete().eq('key', key);
  if (error) throw new Error(`wa_auth_state delete failed for ${key}: ${error.message}`);
}

export interface SupabaseAuthState {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}

export async function useSupabaseAuthState(): Promise<SupabaseAuthState> {
  // First DB call at boot — tolerate transient egress/DNS warmup.
  const stored = (await withRetry(() => readRow('creds'), {
    retries: 6,
    baseMs: 1000,
    maxMs: 15_000,
    label: 'wa_auth_state initial read',
  })) as AuthenticationCreds | undefined;
  const creds: AuthenticationCreds = stored ?? initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const result: { [id: string]: SignalDataTypeMap[T] } = {};
        await Promise.all(
          ids.map(async (id) => {
            let value = await readRow(`${type}-${id}`);
            if (value === undefined) return;
            if (type === 'app-state-sync-key') {
              // App-state sync keys must be re-wrapped or sync silently breaks.
              value = proto.Message.AppStateSyncKeyData.fromObject(
                value as Record<string, unknown>,
              );
            }
            result[id] = value as SignalDataTypeMap[T];
          }),
        );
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
            tasks.push(value ? writeRow(key, value) : deleteRow(key));
          }
        }
        await Promise.all(tasks);
      },
    },
  };

  return {
    state,
    saveCreds: () => writeRow('creds', state.creds),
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
