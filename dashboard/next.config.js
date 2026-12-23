/** @type {import('next').NextConfig} */

// Static security headers (global security rules). The Content-Security-Policy is
// NOT here — it's set per-request in middleware.ts with a fresh nonce, because
// Next.js injects inline bootstrap scripts that a static `script-src 'self'` would
// block. A nonce (+ strict-dynamic) is the secure alternative to 'unsafe-inline'.
const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // This app lives in a subdirectory of the worker repo (its own lockfile).
  // Pin the tracing root so Next doesn't pick the repo root by mistake.
  outputFileTracingRoot: __dirname,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

module.exports = nextConfig;
