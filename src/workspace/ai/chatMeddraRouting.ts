import { resolveMeddraFollowUp, type MeddraFollowUp } from '../../domain/chatActions';
import type { ChatMessage } from '../../types/adr';

/** Resolves whether a chat request continues an earlier MedDRA lookup in the same thread. */
export function resolveChatMeddraFollowUp(args: {
  text: string;
  messages: readonly ChatMessage[];
  selectedThreadCaseId?: string;
  targetCaseId: string;
  existingHistory: boolean;
  edited: boolean;
  hasAttachments: boolean;
}): MeddraFollowUp | null {
  if (args.hasAttachments) return null;
  return resolveMeddraFollowUp(args.text, args.messages, {
    sameCase: Boolean(args.selectedThreadCaseId && args.selectedThreadCaseId === args.targetCaseId) && args.existingHistory,
    edited: args.edited,
  });
}
