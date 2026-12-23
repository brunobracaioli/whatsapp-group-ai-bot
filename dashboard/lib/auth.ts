import 'server-only';
import { redirect } from 'next/navigation';
import { createSupabaseServerClient } from './supabase/server';
import { ADMIN_EMAILS } from './server-env';

export interface AdminUser {
  id: string;
  email: string;
}

/**
 * Gate for every protected page and server action: auth → authz.
 * 1. Require a signed-in Supabase user (else → /login).
 * 2. Require their email to be in the ADMIN_EMAILS allowlist (else → forbidden).
 * Returns the verified admin so callers can attribute changes.
 */
export async function requireAdmin(): Promise<AdminUser> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email) {
    redirect('/login');
  }
  if (!ADMIN_EMAILS.includes(user.email.toLowerCase())) {
    redirect('/login?error=forbidden');
  }
  return { id: user.id, email: user.email };
}
