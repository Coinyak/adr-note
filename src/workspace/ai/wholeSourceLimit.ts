import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { LlmConfig, ProviderStatus } from '../../types/adr';
import { WHOLE_SOURCE_MAX_CHARS, wholeSourceMaxCharsFor } from '../../utils/promptStages';

const SIZE_LIMIT_ERROR_RE = /\b400\b|context|token|too long|too large|length/i;

/**
 * 원문을 통째로 담는 사건표·의견 요청이 실제로 받는 AI의 상한에도 맞는지 보내기 직전에 확인한다.
 * 클라우드 AI가 실패해 상한이 작은 AI로 넘어가면 보내지 않고 멈추고, 작은 상한으로 처음부터 다시 만든다.
 * 표 추출과 보완은 상한과 상관없이 같은 내용을 보내므로 전환을 막지 않는다.
 */
export function createWholeSourceLimit(llmConfig: LlmConfig, providerStatuses: ProviderStatus[]) {
  let chars = wholeSourceMaxCharsFor(llmConfig, providerStatuses);
  let sending = 0;
  let refused = false;
  return {
    chars: () => chars,
    /** 이번 요청이 통째로 담은 원문 길이. 상한에 따라 내용이 달라지지 않는 요청은 0이다. */
    sending: (sourceChars: number) => { sending = sourceChars; },
    /** 상한이 작은 AI로 넘어가려다 멈췄는지. */
    refused: () => refused,
    /** 작은 AI 전환 거부 또는 클라우드의 크기 초과(HTTP 400) 거절이면 32,000자 상한으로 다시 나눈다. */
    shouldRetrySmall: (lastError?: string) => refused
      || (chars > WHOLE_SOURCE_MAX_CHARS && sending > WHOLE_SOURCE_MAX_CHARS && Boolean(lastError && SIZE_LIMIT_ERROR_RE.test(lastError))),
    useSmall: () => { chars = WHOLE_SOURCE_MAX_CHARS; sending = 0; refused = false; },
    guard: (onAttempt: (attempt: LlmAttemptInfo) => void) => (attempt: LlmAttemptInfo) => {
      if (sending > wholeSourceMaxCharsFor({ ...llmConfig, provider: attempt.provider, model: attempt.model })) {
        refused = true;
        // 다른 AI로 더 넘기지 않도록 재시도 대상이 아닌 문구를 쓴다. 평가자가 정한 전환 순서를 지키기 위해서다.
        throw new Error('원문을 나눠서 다시 보냅니다.');
      }
      onAttempt(attempt);
    },
  };
}
