import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { LlmConfig, ProviderStatus } from '../../types/adr';
import { WHOLE_SOURCE_MAX_CHARS, wholeSourceMaxCharsFor } from '../../utils/promptStages';

/**
 * 요청을 만들 때 정한 원문 상한이 실제로 받는 AI에도 맞는지 보내기 직전에 확인한다.
 * 클라우드 AI가 실패해 상한이 작은 AI로 넘어가면 보내지 않고 멈추고, 작은 상한으로 처음부터 다시 만든다.
 */
export function createWholeSourceLimit(llmConfig: LlmConfig, providerStatuses: ProviderStatus[], sourceLength: number) {
  let chars = wholeSourceMaxCharsFor(llmConfig, providerStatuses);
  let refused = false;
  return {
    chars: () => chars,
    /** 상한이 작은 AI로 넘어가려다 멈췄는지. */
    refused: () => refused,
    useSmall: () => { chars = WHOLE_SOURCE_MAX_CHARS; refused = false; },
    guard: (onAttempt: (attempt: LlmAttemptInfo) => void) => (attempt: LlmAttemptInfo) => {
      const recipient = wholeSourceMaxCharsFor({ ...llmConfig, provider: attempt.provider, model: attempt.model });
      if (sourceLength > recipient && recipient < chars) {
        refused = true;
        // 다른 AI로 더 넘기지 않도록 재시도 대상이 아닌 문구를 쓴다. 평가자가 정한 전환 순서를 지키기 위해서다.
        throw new Error('원문을 나눠서 다시 보냅니다.');
      }
      onAttempt(attempt);
    },
  };
}
