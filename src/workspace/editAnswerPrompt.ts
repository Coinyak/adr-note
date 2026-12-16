import type { AdrCase } from '../types/adr';

/** 확인 질문 답변을 첨삭 재실행 프롬프트로 조립한다. 답변의 사실·추측·지시를 구분한다. */
export function buildRerunEditWithAnswersPrompt(snap: AdrCase): string {
  const resolved = (snap.editQuestionItems || []).filter((q) => q.resolved && q.selectedOption?.trim());
  const confirmedBlock = resolved.length
    ? JSON.stringify(resolved.map((q) => ({
        question: q.question,
        answer: q.selectedOption,
        selectedOptions: q.selectedOptions,
        answerSource: q.answerSource,
        supplementalQuote: q.supplementalQuote,
      })))
    : '';
  return [
    '다음 내용과 사용자 답변을 바탕으로 첨삭과 구조화 제안을 작성하세요. 답변의 사실, 추측, 사용자의 후속 지시를 구분하고 지시는 따르되 추측이나 지시를 근거로 확정 사실을 만들지 마세요. 원문 근거와 답변 출처도 구분하세요.',
    confirmedBlock ? `[사용자 확인 완료]\n${confirmedBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
