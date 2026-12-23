/**
 * Public env — safe to read on both server and client. These are the only
 * Supabase values the browser ever sees (used solely for the Auth login flow).
 * The anon key is public by design; RLS is deny-all so it reads no app data.
 */
export const PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
export const PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';

if (!PUBLIC_SUPABASE_URL || !PUBLIC_SUPABASE_ANON_KEY) {
  // Surfaces a clear boot/build error instead of a cryptic Supabase failure.
  throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY');
}
