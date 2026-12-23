import 'server-only';

/**
 * Server-only env. The `server-only` import makes the build fail if this module
 * is ever pulled into a client bundle — a hard guard so the service-role key
 * can never leak to the browser.
 */

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const SUPABASE_URL = required('SUPABASE_URL');
// Accept the SPEC name first, fall back to Supabase's newer "secret" key name —
// mirrors the worker's config/env.ts.
export const SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY ?? '';

if (!SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY)');
}

/** Allowlisted admin emails (lower-cased), comma-separated in ADMIN_EMAILS. */
export const ADMIN_EMAILS: string[] = required('ADMIN_EMAILS')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter((e) => e.length > 0);

if (ADMIN_EMAILS.length === 0) {
  throw new Error('ADMIN_EMAILS must list at least one email');
}
