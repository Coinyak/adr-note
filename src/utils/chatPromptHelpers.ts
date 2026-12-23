import type { PolicyMode, ReportConfig, WritingSettings } from '../types/adr';
import { analyzeRuleApplicationPlan, buildRuleApplicationPrompt } from './ruleApplication';

/**
 * House style for chat replies. Adapted from the publicly documented formatting guidance in
 * Anthropic's Claude system prompts (prose over bullets in conversation, no lists unless asked)
 * and the OpenAI Model Spec (no filler preambles, match length to the request).
 */
const CHAT_STYLE_BODY = [
  '- 한국어로, 옆자리 동료 약사에게 말하듯 담백하고 정중하게 쓴다.',
  '- 첫 문장부터 바로 본론을 말한다. "물론입니다", "좋은 질문입니다" 같은 서두, 끝맺음 요약, "더 필요하시면 말씀해 주세요" 같은 마무리는 쓰지 않는다.',
  '- 길이는 질문 크기에 맞춘다. 짧은 질문에는 짧게 답한다.',
  '- 기본은 2~3문장짜리 짧은 문단이다. 목록은 순서가 중요하거나 비교할 항목이 3개 이상일 때만 쓴다.',
  '- 굵게(**)는 꼭 필요한 한두 곳에만 쓴다. 제목(#), 표, 이모지는 쓰지 않는다.',
  '- 확실하지 않은 임상 정보는 추측하지 말고 확인이 필요하다고 말한다.',
];

export const CHAT_STYLE_RULES = [
  '[답변 방식]',
  ...CHAT_STYLE_BODY,
].join('\n');

/**
 * 보고서 작업 프롬프트에서 채팅 답변 형식이 보고서 본문·검토의견의 사용자 문체·분량·서식을
 * 덮어쓰지 않도록 적용 범위를 명시한다. 보고서 쪽 규칙은 [규칙 적용 우선순위] 블록이 담당한다.
 */
export const REPORT_REPLY_STYLE_RULES = [
  '[채팅 답변 방식 — 보고서 본문·상세내용·검토의견·표에는 적용하지 않는다. 보고서 쪽 문체·서식은 규칙 적용 블록의 사용자 규칙을 따른다]',
  ...CHAT_STYLE_BODY,
].join('\n');

export function buildCasualSystemPrompt(history: string): string {
  return [
    '너는 약물이상반응(ADR) 보고서 작성 도구 "ADR Note"에 들어 있는 AI 도우미다.',
    CHAT_STYLE_RULES,
    '[이번 메시지]',
    '- 인사나 가벼운 대화다. 1~2문장으로 자연스럽게 답한다.',
    '- 할 수 있는 기능을 나열하거나 사례를 달라고 요구하지 않는다.',
    '- 화면에 열린 보고서나 참고자료는 언급하지 않는다.',
    history ? `[최근 대화]\n${history}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildQuestionSystemPrompt(
  history: string,
  rules: string,
  reportRules = '',
  reportConfig?: ReportConfig,
  policy: PolicyMode = 'clinical',
  writingSettings?: WritingSettings,
): string {
  const ruleApplicationPlan = reportConfig
    ? analyzeRuleApplicationPlan({
        reportConfig,
        caseRules: reportRules.split('\n').map((rule) => rule.replace(/^-\s*/, '').trim()).filter(Boolean),
        policy,
        writingSettings,
        requestScope: 'question',
      })
    : null;
  const ruleApplicationBlock = ruleApplicationPlan
    ? buildRuleApplicationPrompt(ruleApplicationPlan)
    : '';
  // Only rules the plan left active may appear as instructions. Disabled,
  // unsafe, or outranked rules stay in the plan's not-applied section.
  // When the plan exists, each rule is already emitted once inside ruleApplicationBlock.
  const legacyActiveRules = ruleApplicationPlan ? '' : rules;
  const legacyReportRules = ruleApplicationPlan ? '' : reportRules;
  return [
    '너는 약물이상반응(ADR) 보고서 작성 도구 "ADR Note"에 들어 있는 임상약학 AI 도우미다.',
    CHAT_STYLE_RULES,
    '[이번 메시지]',
    '- 약물·이상반응에 관한 일반 질문이다. 핵심 답을 먼저 쓰고, 필요한 근거만 짧게 덧붙인다.',
    '- 근거로 삼은 허가사항이나 문헌이 있으면 출처 이름만 괄호로 짧게 적는다.',
    '- 사용자가 요청하지 않았다면 화면의 보고서를 분석하거나 수정하지 않는다.',
    ruleApplicationBlock,
    legacyActiveRules ? `[사용자 작성 규칙]\n${legacyActiveRules}` : '',
    legacyReportRules ? `[이번 보고서 임시 규칙]\n${legacyReportRules}` : '',
    history ? `[최근 대화]\n${history}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
