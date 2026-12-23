import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from '../config/env.js';

/**
 * Service-role Supabase client (SPEC §5/§8). Worker-side only — this key
 * bypasses RLS and must never be exposed to a browser/client. No session
 * persistence: the worker is stateless and short-circuits any auth refresh.
 */
export const supabase: SupabaseClient = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: { persistSession: false, autoRefreshToken: false },
  },
);
