import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

type CookieToSet = { name: string; value: string; options?: CookieOptions };

/**
 * Per-request Content-Security-Policy with a nonce. Next.js injects inline
 * bootstrap scripts; a static `script-src 'self'` blocks them. A fresh nonce +
 * `strict-dynamic` is the secure alternative to `'unsafe-inline'` — Next reads
 * the nonce from the request CSP header and stamps it onto its own scripts (only
 * for dynamically rendered routes, hence the `force-dynamic` pages).
 */
function buildCsp(nonce: string): string {
  return [
    "default-src 'self'",
    // strict-dynamic: modern browsers trust scripts loaded by the nonce'd Next
    // runtime (incl. the Turnstile loader). The challenges.cloudflare.com host is
    // a fallback for browsers that ignore strict-dynamic.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com`,
    "style-src 'self' 'unsafe-inline'", // Next injects inline styles; low risk
    "img-src 'self' data:",
    "font-src 'self'",
    // Supabase Auth (login) + Turnstile verification calls.
    "connect-src 'self' https://*.supabase.co https://challenges.cloudflare.com",
    'frame-src https://challenges.cloudflare.com', // Turnstile widget iframe
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/**
 * 1) Set a nonce'd CSP (request header so Next can read it + response header so
 *    the browser enforces it). 2) Refresh the Supabase session cookie. 3) Redirect
 *    unauthenticated visitors to /login. requireAdmin() is still the real gate.
 */
export async function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  let response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', csp);

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: CookieToSet[]) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request: { headers: requestHeaders } });
          response.headers.set('content-security-policy', csp);
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isPublic = pathname.startsWith('/login') || pathname.startsWith('/auth');
  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  // Run on everything except Next internals and static assets.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
