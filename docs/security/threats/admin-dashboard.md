# Threat model — admin dashboard (control plane on Vercel, Slice G)

> STRIDE quick model for the web dashboard that manages the bot via the shared
> Supabase database (group actions + editable persona + read-only summaries /
> messages). Status: **implemented** (same PR as the feature). The dashboard is a
> separate Next.js app on Vercel; the worker has no public ingress and is not
> touched by it directly. Related: ADR `docs/adr/0003-admin-dashboard-on-vercel.md`.

## Asset & trust boundary

Protected assets: (1) the **Supabase service-role key** (full DB access — it must
never reach the browser); (2) **who can change the bot** (only allowlisted admins);
(3) the **prompt-injection defenses** (must survive any persona edit); (4) the
**private message content / PII** exposed by the messages browser. The trust
boundary is the authenticated admin session: an allowlisted Supabase user. The
public internet (login page) and the anon key are untrusted. Persona text is
admin-authored → trusted-ish, but still bounded.

## Surface

`dashboard/lib/auth.ts` (`requireAdmin` — auth + email allowlist); `dashboard/middleware.ts`
(session gate); `dashboard/lib/supabase/admin.ts` (service-role client, `server-only`);
`dashboard/lib/server-env.ts` (`server-only` env, allowlist); `dashboard/lib/queries.ts`
(all DB reads/writes); server actions in `dashboard/app/(dashboard)/**/actions.ts`
(group approval, persona save); `dashboard/lib/validation.ts` (Zod boundaries);
`dashboard/next.config.js` (security headers + CSP). Worker side:
`src/features/group-ai/prompt.ts` (`buildSystemPrompt`, locked rules) and
`src/features/group-ai/settings-repository.ts` (cached global persona read).

## STRIDE

| Categoria | Ameaça | Mitigação (implementada) |
|-----------|--------|--------------------------|
| **S**poofing | Alguém sem permissão acessa o dashboard e age como admin | Supabase Auth (magic link) + allowlist `ADMIN_EMAILS`. `requireAdmin()` (auth → authz) roda em **toda** página e server action; `middleware.ts` é um gate adicional (defense in depth). E-mail fora da allowlist → recusado mesmo com login válido. |
| **T**ampering | Uma persona editada remove as defesas anti-injection; ou um payload adultera a transição de estado do grupo | O prompt é montado no worker como `persona + LOCKED_PROMPT_RULES`: as regras de segurança/tools são **sempre** anexadas e não são editáveis pelo dashboard — uma persona maliciosa não as remove. Persona é clampada a `PERSONA_MAX_CHARS`. Toda server action valida a entrada com **Zod** (`groupJidSchema`, `approvalSchema`, `personaSchema`) antes de tocar o banco; `approval` é um union fechado mapeado para patches fixos (espelha o worker). |
| **R**epudiation | Não se sabe quem mudou o quê | `agent_settings.updated_at` registra a última edição da persona global. `requireAdmin()` retorna o e-mail do admin (atribuível); logs de servidor não incluem PII/segredos. (Audit trail completo por usuário é melhoria futura.) |
| **I**nformation disclosure | A service-role key vaza para o browser; ou a anon key lê dados; ou o transcript (PII) vaza | Service-role só no servidor — `server-only` faz o build falhar se importada no client; usada apenas em server actions/route handlers atrás de `requireAdmin()`. RLS deny-all em todas as tabelas (0002 + `agent_settings` na 0005): a anon key (login) não lê dado de aplicação. A aba de mensagens expõe conteúdo privado → atrás de auth, com aviso na UI; sem PII em logs. `robots: noindex`. |
| **D**enial of service | Leitura ilimitada (transcript gigante) ou abuso da tela de login | Mensagens são **paginadas** (`getMessages`, page size fixo + `range`); resumos têm `limit`. Login é rate-limited pelo Supabase Auth. Vercel absorve carga de borda; CSP/headers restritivos. |
| **E**levation of privilege | Um usuário comum vira admin; ou um atacante usa a anon key pra escrever | Sem rota de auto-cadastro de admin — a allowlist é uma env var do servidor (`ADMIN_EMAILS`), não um campo no banco. Mutations só via service role atrás de `requireAdmin()`. RLS deny-all impede escrita via anon key. |

## Security headers / CSP

`next.config.js` aplica em toda resposta: HSTS, `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. A **CSP** é setada
por-request no `middleware.ts` com um **nonce** fresco: `default-src 'self'`,
`script-src 'self' 'nonce-<...>' 'strict-dynamic'` (nonce em vez de `'unsafe-inline'` —
o Next carimba o nonce nos seus scripts inline; as páginas são `force-dynamic` pra isso
funcionar), `connect-src` só `'self'` + `https://*.supabase.co` (login), `object-src
'none'`, `frame-ancestors 'none'`, `base-uri/form-action 'self'`.

## Resíduos / follow-ups

- Audit log por-usuário das mudanças (hoje: `updated_at` + e-mail do ator nos logs).
- MFA: a regra global pede MFA para admins; magic link é single-factor (posse do
  e-mail). Habilitar Vercel deployment protection e/ou MFA do provedor de e-mail
  mitiga; migrar para um IdP com MFA é a evolução natural se o risco subir.
- Dependência `postcss` (transitiva do Next) é fixada via `overrides` no `package.json`
  numa versão corrigida; remova o override quando o Next trouxer uma igual ou mais nova.
