/**
 * Pure parser for the owner's group-admin DM commands (SPEC Slice F). Isolated
 * and env-free so it is deterministic and unit-testable (mirrors how
 * `group-ai/pdf-policy.ts` isolates the only real logic). It NEVER executes
 * anything — it maps a raw message string to a discriminated command; the
 * handler resolves the ref and performs the side effect.
 *
 * Grammar: a message that does NOT start with `/` is `none` (owner chatting —
 * ignored, no reply). A `/<verb> [ref]` maps to a command; an unknown verb or a
 * mutating verb missing its ref falls back to `help`. `ref` is the raw argument
 * (a 1-based list index OR a full group JID) — resolution is the handler's job.
 */

export type AdminCommand =
  | { kind: 'none' } // not a command — stay silent
  | { kind: 'help' }
  | { kind: 'list' }
  | { kind: 'approve'; ref: string }
  | { kind: 'disable'; ref: string }
  | { kind: 'reject'; ref: string };

// Verb → command kind. Portuguese-first, with a few obvious aliases. All matched
// case-insensitively against the first token (sans leading slash).
const LIST_VERBS = new Set(['grupos', 'groups', 'list', 'lista', 'listar']);
const HELP_VERBS = new Set(['ajuda', 'help', 'comandos', '?']);
const APPROVE_VERBS = new Set(['ativar', 'aprovar', 'enable', 'approve']);
const DISABLE_VERBS = new Set(['desativar', 'pausar', 'disable', 'pause']);
const REJECT_VERBS = new Set(['rejeitar', 'ignorar', 'reject', 'recusar']);

export function parseAdminCommand(raw: string | null | undefined): AdminCommand {
  const text = (raw ?? '').trim();
  if (!text.startsWith('/')) return { kind: 'none' };

  // Split the verb from the rest; the rest is the (optional) ref verbatim.
  const withoutSlash = text.slice(1).trim();
  const firstSpace = withoutSlash.search(/\s/);
  const verb = (firstSpace === -1 ? withoutSlash : withoutSlash.slice(0, firstSpace)).toLowerCase();
  const ref = firstSpace === -1 ? '' : withoutSlash.slice(firstSpace + 1).trim();

  if (LIST_VERBS.has(verb)) return { kind: 'list' };
  if (HELP_VERBS.has(verb)) return { kind: 'help' };

  // Mutating verbs require a ref; without one, show help rather than guess.
  if (APPROVE_VERBS.has(verb)) return ref ? { kind: 'approve', ref } : { kind: 'help' };
  if (DISABLE_VERBS.has(verb)) return ref ? { kind: 'disable', ref } : { kind: 'help' };
  if (REJECT_VERBS.has(verb)) return ref ? { kind: 'reject', ref } : { kind: 'help' };

  return { kind: 'help' };
}
