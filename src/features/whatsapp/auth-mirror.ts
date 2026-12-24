import { BufferJSON } from '@whiskeysockets/baileys';

/** A stored row: `value` is the BufferJSON-serialized form of the key material. */
export interface AuthRow {
  key: string;
  value: unknown;
}

/** Storage port for the auth rows (implemented over Supabase in `auth-state.ts`). */
export interface AuthRowStore {
  /** Rows with `key > after`, ordered by key; an empty page means the end. */
  loadPage(after: string): Promise<AuthRow[]>;
  write(row: AuthRow): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface AuthMirror {
  readonly size: number;
  read(key: string): unknown;
  write(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

/**
 * Write-through, in-memory mirror of the whole auth table.
 *
 * Baileys checks one session per member device, sequentially, before the first
 * send to a group. With a remote database that is one round trip each: minutes
 * for a large group, with every later reply queued behind it. Most of those
 * lookups are misses, which a hit-only cache cannot absorb, so the mirror holds
 * every row and answers "absent" locally too.
 *
 * Only valid because exactly one worker runs against the table (SPEC §9).
 * Values are kept serialized, so each read returns a private copy: libsignal
 * mutates session records in place.
 */
export async function loadAuthMirror(store: AuthRowStore): Promise<AuthMirror> {
  const rows = new Map<string, string>();

  let after = '';
  for (;;) {
    const page = await store.loadPage(after);
    const last = page.at(-1);
    if (!last) break;
    for (const row of page) rows.set(row.key, JSON.stringify(row.value));
    after = last.key;
  }

  return {
    get size() {
      return rows.size;
    },
    read: (key) => {
      const serialized = rows.get(key);
      return serialized === undefined ? undefined : JSON.parse(serialized, BufferJSON.reviver);
    },
    // Memory first: a ratchet that already advanced must never be read back in
    // its old state, even while (or after) the database write fails.
    write: async (key, value) => {
      const serialized = JSON.stringify(value, BufferJSON.replacer);
      rows.set(key, serialized);
      await store.write({ key, value: JSON.parse(serialized) });
    },
    remove: async (key) => {
      rows.delete(key);
      await store.remove(key);
    },
  };
}
