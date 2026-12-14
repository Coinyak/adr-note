import type { LlmConfig, ProviderStatus } from '../../types/adr';
import { reasoningEffortNote } from '../../utils/chatPrompt';
import { supportsNativeReasoningEffort } from '../../utils/stageEffort';

/** Native effort/thinking providers must not receive a second textual hint. */
export function reasoningEffortHint(
  llmConfig: LlmConfig,
  providerStatuses: ProviderStatus[] = [],
  hasImages = false,
): string {
  if (supportsNativeReasoningEffort(llmConfig, providerStatuses, hasImages)) return '';
  return reasoningEffortNote(llmConfig.reasoningEffort);
}
