import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';

type CookieToSet = { name: string; value: string; options?: CookieOptions };
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '../public-env';

/**
 * Supabase client bound to the request's auth cookies (anon key). Used to read
 * the signed-in user (`auth.getUser()`) and run the login/callback flow — NOT to
 * read app data (RLS is deny-all; data access goes through the service-role
 * admin client after authz). Async because Next 15 `cookies()` is async.
 */
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  return createServerClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: CookieToSet[]) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // setAll called from a Server Component — safe to ignore; the
          // middleware refreshes the session cookie on every request.
        }
      },
    },
  });
}
