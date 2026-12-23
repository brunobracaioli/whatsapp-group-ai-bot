import { isOwnerCommand } from './owner-guard.js';

/** What to do with one inbound message (SPEC Slice F). */
export type AdminRoute =
  | { kind: 'ignore' }
  | { kind: 'owner-command' }
  | { kind: 'discover'; groupJid: string };

/**
 * Route an inbound message structurally: an owner DM is the admin command
 * channel, a message from a group is a discovery candidate, everything else is
 * ignored. Pure and env-free so the `fromMe` subtleties below stay unit-testable
 * without a socket or a database.
 *
 * **`fromMe` is deliberately NOT filtered for discovery.** When owner == bot
 * number (the single-number setup) every message the owner types in a group is
 * `fromMe=true`, and in a freshly-added group it is frequently the only traffic
 * — filtering it made those groups undiscoverable, so they never appeared in
 * `/grupos`. Letting it through is safe: a group already in `target_groups`
 * short-circuits inside `maybeDiscoverGroup`, and in an *unknown* group the bot
 * has never sent anything (it is not a target), so the only `fromMe` messages
 * there are the owner's own. Self-reply loops remain prevented by the group-AI
 * slice, which keeps its own `fromMe` guard.
 */
export function routeAdminMessage(params: {
  remoteJid: string | null | undefined;
  fromMe: boolean | null | undefined;
  ownerJid: string;
  /** The bot's own normalized JIDs (PN + LID), from `botJids(sock)`. */
  botJids: Set<string>;
}): AdminRoute {
  const { remoteJid } = params;
  if (!remoteJid) return { kind: 'ignore' };
  // Checked first: `isOwnerCommand` already rejects every `@g.us` chat, so the
  // admin channel and discovery can never overlap.
  if (isOwnerCommand(params)) return { kind: 'owner-command' };
  if (remoteJid.endsWith('@g.us')) return { kind: 'discover', groupJid: remoteJid };
  return { kind: 'ignore' };
}
