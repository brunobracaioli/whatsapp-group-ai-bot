import { getRecentMessages, type StoredMessage } from '../ingestion/repository.js';
import { env } from '../../config/env.js';

/**
 * Build the recent-conversation transcript handed to Claude (SPEC Slice C).
 * Lines are `Name: content`, chronological. Shared with the summary slices so
 * transcript shape stays consistent.
 */
export function buildTranscript(messages: StoredMessage[]): string {
  return messages
    .map((m) => {
      const name = m.sender_name?.trim() || 'Unknown';
      return `${name}: ${m.content}`;
    })
    .join('\n');
}

export interface GroupContext {
  transcript: string;
  quotedFocus: string | null;
}

/** Last `CONTEXT_MSG_LIMIT` messages for a group as a transcript + optional focus. */
export async function loadGroupContext(
  groupJid: string,
  quotedFocus: string | null,
): Promise<GroupContext> {
  const messages = await getRecentMessages(groupJid, env.CONTEXT_MSG_LIMIT);
  return { transcript: buildTranscript(messages), quotedFocus };
}
