import type { GovernanceRequestScope } from '../../types/governance';

const CHAT_TARGET_RE = /(?:채팅|대화|질문)\s*(?:답변|응답)|(?:\bchat\b)\s*(?:answer|reply|response)/i;

const STAGE_TARGET_RULES: ReadonlyArray<{
  target: Exclude<GovernanceRequestScope, 'settings' | 'chat'>;
  label: string;
  re: RegExp;
}> = [
  { target: 'edit', label: '첨삭·교정', re: /(?:첨삭|교정)\s*(?:단계|응답|요청|에서만|에서|용)|(?:proofread(?:ing)?\s*(?:only|step|response))/i },
  { target: 'review', label: '리뷰', re: /(?:리뷰)\s*(?:단계|응답|요청|에서만|에서|용)|(?:review\s*(?:only|step|response))/i },
  { target: 'write', label: '쓰기·초안', re: /(?:쓰기|초안)\s*(?:단계|응답|요청|에서만|에서|용)|(?:writing|draft)\s*(?:only|step|response)/i },
];

/** 규칙이 현재 요청 단계·범위 밖의 대상(채팅 답변 전용·다른 단계 전용)인지 판정한다. */
export function outOfScopeReason(text: string, requestScope?: GovernanceRequestScope): string | null {
  if (CHAT_TARGET_RE.test(text) && requestScope !== 'chat' && requestScope !== 'question') {
    return '채팅 답변 전용 규칙으로 보고서 요청 범위 밖입니다.';
  }
  if (!requestScope || requestScope === 'settings') return null;
  const targets = STAGE_TARGET_RULES.filter((item) => item.re.test(text));
  if (targets.length === 0 || targets.some((item) => item.target === requestScope)) return null;
  return `${targets.map((item) => item.label).join('·')} 단계 전용 규칙으로 현재 ${requestScope} 요청 범위 밖입니다.`;
}
