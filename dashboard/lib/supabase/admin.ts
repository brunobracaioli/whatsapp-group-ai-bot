import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from '../server-env';

/**
 * Service-role Supabase client (bypasses RLS). Server-only — never imported by a
 * client component. Every caller MUST run `requireAdmin()` first (auth → authz →
 * validate → act). RLS stays deny-all, so this is the only path to app data.
 */
export const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
