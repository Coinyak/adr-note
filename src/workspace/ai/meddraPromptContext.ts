import type { AdrCase, ChatMessage } from '../../types/adr';
import { buildMeddraPromptContext } from '../meddraPromptContext';

/** Builds the local MedDRA prompt context with the context window appropriate to the request. */
export async function getMeddraPromptContext(args: {
  text: string;
  curCase: AdrCase;
  messages: readonly ChatMessage[];
  earlier: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  return buildMeddraPromptContext(args.text, args.curCase, args.signal, {
    recentMessages: args.earlier ? args.messages : args.messages.slice(-8),
  });
}
