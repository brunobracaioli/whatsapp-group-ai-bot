# WhatsApp Group Bot — Admin Dashboard

Web control plane (Next.js, deployed on Vercel) for the WhatsApp group AI worker.
It does **not** talk to the worker directly (the worker has no public ingress) — it
reads and writes the shared **Supabase** Postgres. The worker picks up changes live
(≤60s, via its config cache). See `../docs/adr/0003-admin-dashboard-on-vercel.md`.

## What it does
- **Grupos** — list groups; approve / pause / reject (mirrors the worker's `/grupos`,
  `/ativar`, `/desativar`, `/rejeitar` DM commands).
- **System prompt** — edit the agent **persona** (global default + per-group override).
  Security / prompt-injection rules and tool mechanics stay locked in the worker code
  and are always appended — they're shown read-only here.
- **Resumos** — read generated daily/weekly summaries.
- **Mensagens** — paginated transcript (private content; admin-only).

## Architecture / security
- **Auth:** Supabase Auth magic-link, restricted to `ADMIN_EMAILS`. `requireAdmin()`
  runs on every page and server action (auth → authz → validate → act).
- **Service-role key is server-only** (`lib/server-env.ts` + `lib/supabase/admin.ts`,
  guarded by `server-only`). The browser only uses the anon key for login. RLS stays
  deny-all, so a leaked anon key reads nothing.
- Security headers + strict CSP in `next.config.js`.

## Local dev
```bash
cp .env.example .env.local   # fill in the values (same Supabase project as the worker)
npm install
npm run dev
```

## Env vars (set in Vercel)
| var | scope | purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | public | Supabase Auth (login) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | Supabase Auth (login) |
| `SUPABASE_URL` | server | service-role DB access |
| `SUPABASE_SERVICE_ROLE_KEY` | server | service-role DB access (or `SUPABASE_SECRET_KEY`) |
| `ADMIN_EMAILS` | server | comma-separated allowlist of admins |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | public | optional Cloudflare Turnstile widget on the login page |

After deploy, add the Vercel URL to Supabase Auth **Redirect URLs**
(`https://<app>.vercel.app/auth/callback`).

## Deploy
Vercel project with **Root Directory = `dashboard`**. `npm run build`.
