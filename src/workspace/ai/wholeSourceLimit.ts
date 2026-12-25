import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { LlmConfig, ProviderStatus } from '../../types/adr';
import { WHOLE_SOURCE_MAX_CHARS, wholeSourceMaxCharsFor } from '../../utils/promptStages';

const AUTH_ERROR_RE = /(?:(?:^|[\s([:])(?:http(?:\/\d\.\d)?\s*|status(?:\s*code)?\s*[:=]?\s*)(?:401|403)\b|^\s*(?:401|403)\b|unauthori[sz]ed|forbidden|invalid[\s_-]*(?:api[\s_-]*)?(?:key|token)|expired[\s_-]*(?:access[\s_-]*)?token|authentication)/i;
const SIZE_LIMIT_ERROR_RE = /\b413\b|context[\s_-]*(?:length|window|limit|size)|max(?:imum)?[\s_-]*(?:context|token|input|prompt)|(?:prompt|input|request|message|content|payload)[\s_-]*(?:is\s+)?(?:too\s+(?:long|large)|exceeds?)|token[\s_-]*limit|too\s+many\s+tokens|\b400\b[^\n]*(?:context|too\s+(?:long|large)|token|length|limit|size|payload)/i;

/**
 * 원문을 통째로 담는 사건표·의견 요청이 실제로 받는 AI의 상한에도 맞는지 보내기 직전에 확인한다.
 * 클라우드 AI가 실패해 상한이 작은 AI로 넘어가면 보내지 않고 멈추고, 작은 상한으로 처음부터 다시 만든다.
 * 표 추출과 보완은 상한과 상관없이 같은 내용을 보내므로 전환을 막지 않는다.
 */
export function linkAbortSignal(parent: AbortSignal, child?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  if (!child) return { signal: parent, cleanup: () => undefined };
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  if (parent.aborted || child.aborted) { ctrl.abort(); return { signal: ctrl.signal, cleanup: () => undefined }; }
  parent.addEventListener('abort', abort, { once: true });
  child.addEventListener('abort', abort, { once: true });
  return {
    signal: ctrl.signal,
    cleanup: () => { parent.removeEventListener('abort', abort); child.removeEventListener('abort', abort); },
  };
}

export function createWholeSourceLimit(llmConfig: LlmConfig, providerStatuses: ProviderStatus[]) {
  let chars = wholeSourceMaxCharsFor(llmConfig, providerStatuses);
  let sending = 0;
  let refused = false;
  let mapInFlight = 0;
  return {
    chars: () => chars,
    /** 이번 요청이 통째로 담은 원문 길이. 상한에 따라 내용이 달라지지 않는 요청은 0이다. */
    sending: (sourceChars: number) => { sending = sourceChars; },
    /** 병렬 사건표 호출 수를 추적해 로컬·사용자 지정 서버 전환 시 순차 재시작을 보장한다. */
    trackMap: (isMap: boolean) => {
      if (!isMap) return () => undefined;
      mapInFlight += 1;
      return () => { mapInFlight = Math.max(0, mapInFlight - 1); };
    },
    /** 상한이 작은 AI로 넘어가려다 멈췄는지. */
    refused: () => refused,
    /** 작은 AI 전환 거부 또는 클라우드의 크기 초과(HTTP 400·413) 거절이면 32,000자 상한으로 다시 나눈다. 인증·토큰 오류는 재시도하지 않는다. */
    shouldRetrySmall: (lastError?: string) => refused
      || (chars > WHOLE_SOURCE_MAX_CHARS
        && sending > WHOLE_SOURCE_MAX_CHARS
        && Boolean(lastError && !AUTH_ERROR_RE.test(lastError) && SIZE_LIMIT_ERROR_RE.test(lastError))),
    useSmall: () => { chars = WHOLE_SOURCE_MAX_CHARS; sending = 0; refused = false; mapInFlight = 0; },
    guard: (onAttempt: (attempt: LlmAttemptInfo) => void) => (attempt: LlmAttemptInfo) => {
      const attemptMax = wholeSourceMaxCharsFor({ ...llmConfig, provider: attempt.provider, model: attempt.model });
      if (sending > attemptMax || (sending === 0 && mapInFlight > 0 && chars > WHOLE_SOURCE_MAX_CHARS && attemptMax <= WHOLE_SOURCE_MAX_CHARS)) {
        refused = true;
        // 다른 AI로 더 넘기지 않도록 재시도 대상이 아닌 문구를 쓴다. 평가자가 정한 전환 순서를 지키기 위해서다.
        throw new Error('원문을 나눠서 다시 보냅니다.');
      }
      onAttempt(attempt);
    },
  };
}
