import { mentionKey } from '../whatsapp/message.js';

/**
 * In-text @mention resolution (SPEC Slice C). When a member @-mentions someone,
 * the WhatsApp message *body* literally contains `@<number>` — the raw JID
 * user-part (a phone number or an `@lid` id), never the readable name (which the
 * client resolves from `contextInfo.mentionedJid` + the address book). Left as
 * is, the model echoes the raw number. These pure helpers rewrite those tokens
 * to names; the env-coupled lookup + wiring live in `responder.ts`.
 */

// Re-exported from the shared JID utilities so callers/tests import it alongside
// `resolveMentionsInText` without reaching across slices.
export { mentionKey };

/** A mention token in the body: `@` followed by digits (phone or `@lid` user-part). */
const MENTION_TOKEN = /@(\d+)/g;

/**
 * Rewrite `@<number>` tokens in `text` using `replacements` (keyed by the
 * user-part digits → the substitution, **already sanitized** by the caller).
 * A mapped value of `''` strips the token (used for the bot's own trigger tag);
 * unmapped tokens are left verbatim (the system-prompt guard prevents echoing
 * an unresolved raw id). Pure string substitution — no I/O, fully unit-testable.
 */
export function resolveMentionsInText(text: string, replacements: Map<string, string>): string {
  if (replacements.size === 0) return text;
  const rewritten = text.replace(MENTION_TOKEN, (token, digits: string) =>
    replacements.has(digits) ? (replacements.get(digits) as string) : token,
  );
  // Collapse the double space a stripped (`''`) token can leave behind, then trim.
  return rewritten.replace(/ {2,}/g, ' ').trim();
}
