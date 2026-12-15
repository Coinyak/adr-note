import type { ChatChoicePrompt } from '../types/adr';

const VAGUE_CLEANUP_TARGET = /(?:이거|이걸|이\s*건|이\s*내용|이\s*자료|이\s*사례|이\s*문서|이\s*보고서)/;
const CLEANUP_ACTION = /(?:정리|요약|초안|다듬|작성)/;
const EXPLICIT_CHAT_OR_DOCUMENT_TARGET =
  /(?:채팅(?:에서|에만|으로)|대화(?:에서|에만|로)|세\s*줄|두\s*줄|한\s*줄|시간\s*순|목록으로|표로|본문(?:으로|에)|보고서\s*본문|첨삭|리뷰|빈칸|규칙)/;

/** Creates one local clarification card when a short cleanup request has no clear destination. */
export function buildAmbiguousChatChoice(text: string, attachmentLabels: string[] = []): ChatChoicePrompt | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 80) return null;
  if (!VAGUE_CLEANUP_TARGET.test(normalized) || !CLEANUP_ACTION.test(normalized)) return null;
  if (EXPLICIT_CHAT_OR_DOCUMENT_TARGET.test(normalized)) return null;

  const reference = attachmentLabels.length > 0 ? '현재 보고서와 첨부 내용' : '현재 보고서 내용';
  return {
    question: '어디에 쓸 내용으로 정리할까요?',
    originalRequest: normalized,
    attachmentLabels: [...attachmentLabels],
    options: [
      {
        id: 'summary',
        label: '채팅에서 세 줄로 요약',
        request: `${reference}을 채팅에서 세 줄로 요약해줘. 보고서와 규칙은 수정하지 마.`,
      },
      {
        id: 'draft',
        label: '현재 보고서의 본문 초안 제안',
        request: '현재 보고서를 바탕으로 본문 초안을 채팅에 제안해줘. 보고서는 수정하지 마.',
      },
      { id: 'custom', label: '직접 입력' },
    ],
  };
}

/**
 * 확인 질문 입력창에서 온 짧은 문장이 답변 자체가 아니라 AI에게 판단을 맡기는 요청인지 본다.
 * 입력 위치가 이미 질문 카드이므로 어미·주어를 전부 열거하는 대신, 판단 동사와 요청 표현이
 * 함께 있고 사실을 진술하는 답변(예: "담당의가 평가함")이 아닐 때만 요청으로 인정한다.
 */
export function isClarificationJudgmentRequest(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 160) return false;
  // 완료·불가·담당자 진술은 사용자의 답변이므로 AI 판단 요청으로 바꾸지 않는다.
  if (
    /(?:판단|평가|검토)\s*(?:함|했음|하였음|됨|완료|어려움|불가|보류|못\s*함|안\s*함|하지\s*않)/.test(normalized) ||
    /(?:담당의|의사|전문의|약사|사용자|제가|내가)\s*(?:가|는|께서)?\s*(?:판단|평가|검토)/.test(normalized)
  ) {
    return false;
  }
  // 규칙·문체 변경은 판단 요청이 아니다. 다만 "지침을 보고 판단해줘"처럼
  // 지침을 근거로 판단을 요청하는 문장은 허용한다.
  if (
    /(?:규칙|지침|문체|어조|말투|존댓말|반말)/.test(normalized) &&
    !/(?:보고|따라|근거로|기준으로)\s*(?:판단|평가|검토)/.test(normalized)
  ) {
    return false;
  }
  // "이 질문 어떻게 답해야 해?"는 답변을 정해 달라는 요청이다.
  if (/(?:어떻게|어찌)\s*(?:답|응답|작성|입력|처리)/.test(normalized)) return true;
  if (/(?:답|답변|응답)\s*(?:을|은|를)?\s*(?:어떻게|뭐|무엇)/.test(normalized)) return true;
  if (!/(?:판단|평가|검토)/.test(normalized)) return false;
  return /(?:해\s*줘|해줘|해\s*주세요|해주세요|해\s*주십시오|해주십시오|해\s*봐|해봐|해\s*볼래|해볼래|해\s*줄래|해줄래|부탁|맡겨|맡기|알아서|네가|너가|니가|ai가|ai는|ai에게)/i.test(normalized);
}
