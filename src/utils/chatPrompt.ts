import type { AdrCase, ChatScope, PathBCase, ReasoningEffort, ReportConfig, UserRefItem } from '../types/adr';
import { deriveSaeStatus } from '../constants/ctcaeGuideline';
import { hasExplicitEdgeQuestion, isMeddraLookupRequest, looksLikeLongClinicalPaste } from '../domain/chatActions';
import { buildDeterministicTemporalFacts } from './clinicalInvariants';
import { deriveClinicalFacts, evaluateFactsLocalFallback, hasExplicitRecoveryEvidence } from '../domain/evalChecklist';
import { getActiveEvaluationProfile } from './reportConfig';
import { analyzeRuleApplicationPlan, buildRuleApplicationPrompt } from './ruleApplication';

export function formatBoundedReportText(
  label: string,
  text: string,
): {
  block: string;
  truncated: boolean;
  totalChars: number;
  includedChars: number;
  omittedChars: number;
} {
  const trimmed = text.trim();
  const totalChars = trimmed.length;
  if (!trimmed) {
    return { block: '', truncated: false, totalChars: 0, includedChars: 0, omittedChars: 0 };
  }
  return {
    block: `${label}:\n${trimmed}`,
    truncated: false,
    totalChars,
    includedChars: totalChars,
    omittedChars: 0,
  };
}

export function getPromptTruncationNotice(
  _curCase: AdrCase,
  _scope: ChatScope,
): string | null {
  return null;
}

export function reasoningEffortNote(effort?: ReasoningEffort): string {
  if (effort === 'low') return '[추론 강도: 낮음]\n핵심 결론만 간결하고 빠르게 답한다.';
  if (effort === 'medium') return '[추론 강도: 보통]\n주요 근거를 확인해 균형 있게 답한다.';
  if (effort === 'high') {
    return '[추론 강도: 높음]\n시간적 선후관계, 병용약 감별, 문헌 근거를 단계별로 충분히 검토한 뒤 답한다.';
  }
  return '';
}

export type ChatIntent = 'casual' | 'question' | 'report';

const CASUAL_RE =
  /^(안녕|하이|헬로|hi|hello|hey|ㅎㅇ|ㅎㅎ|ㅋㅋ|고마워|고맙|감사|ㄱㅅ|수고|굿|좋아|좋네|오케이|ok|okay|ㅇㅋ|넵|네|응|테스트|test|뭐해|누구야|너 누구|반가워)/i;

const REPORT_ACTION_RE =
  /(보고서|상세내용|검토의견|초안|첨삭|리뷰|검토해|교정|다듬|고쳐|수정|반영|작성|정리|요약|평가해|판정|인과성\s*평가|이\s*(사례|케이스|환자|보고서)|EMR|경과기록)/i;

/**
 * 문서를 실제로 만들거나 고치라는 요청. `정리·요약·설명`처럼 채팅 답변으로도
 * 끝날 수 있는 표현과 구분해, 단순 질문이 A4 작성이나 전체 리뷰로 새지 않게 한다.
 */
const DOCUMENT_WRITE_ACTION_RE =
  /(?:(?:본문|보고서|문서|상세내용|검토의견)(?:에|으로)(?:(?!적힌|쓰인|작성된|기록된|있는|담긴|나온)[^.\n]){0,20}(?:요약|정리|써|쓰|작성|반영|넣|적용|수정|다듬|고쳐|채워|만들|추가)|(?:본문|보고서|상세내용|검토의견|문서|(?:^|[^가-힣])표)(?:에서|으로|에|의|를|을|로)?(?![가-힣])[^.\n]{0,24}(?:반영|작성|써|쓰|넣|적용|수정|고쳐|다듬|채워|만들|추가)|(?:초안|보고서)[^.\n]{0,12}(?:작성|만들|써|쓰)|(?:(?:반영|적용|수정|작성)(?:해|하)|고쳐|채워|다듬어|만들어)\s*(?:줘|주세요|주십시오)|(?:첨삭|리뷰|검토|평가|판정)(?:를|을)?\s*(?:해|진행|실행|시작|돌려))/;

/** 채팅 답변을 기대하는 질문·요약 요청. 긴 임상 붙여넣기는 별도 경로를 유지한다. */
const CHAT_QUESTION_RE =
  /(?:\?|？)\s*$|(?:뭐야|뭔가요|무엇|뭐지|알려|보여\s*줘|보여줄래|설명|어떻게|왜|언제|어때|어떤|인가요|나요|는지|까요|줄래|줄\s*수\s*있|요약|정리해|확인해|체크|짚어)/;

const CLINICAL_TOPIC_RE =
  /(약|약물|의약품|부작용|이상반응|이상사례|ADR|용량|투여|상호작용|금기|MedDRA|KAERS|WHO|UMC|Naranjo|나란조|한국형|CTCAE|SAE|중대성|인과성|허가사항|문헌|증상|발현|간독성|아나필락시스|발진)/i;

/** 이전 대화를 가리키거나 작업을 이어가라는 짧은 후속 지시. */
const SHORT_FOLLOW_UP_RE =
  /(?:그거|그건|그것|그\s*부분|그럼|그러면|아까|방금|직전|이전|마지막|다시|첫\s*번째|두\s*번째|세\s*번째|적용|반영|보여|빼|제외|넣어|고쳐|수정|요약|설명|봐\s*줘|해\s*줘|해줘)/;

/** Decides how much report context the assistant should receive. */
export function classifyChatIntent(
  text: string,
  attachments: string[] = [],
  options: { hasHistory?: boolean } = {},
): ChatIntent {
  const t = (text || '').trim();
  if (attachments.length > 0) return 'report';
  if (!t) return 'casual';
  // 문서를 고치라는 명시적 요청은 질문 표현보다 우선한다.
  if (DOCUMENT_WRITE_ACTION_RE.test(t)) return 'report';
  if (isMeddraLookupRequest(t) || hasExplicitEdgeQuestion(t)) return 'question';
  // "지금까지 대화 내용 요약해줘"처럼 채팅 답변을 기대하는 요청은 문서 작업으로 보내지 않는다.
  if (!looksLikeLongClinicalPaste(t) && CHAT_QUESTION_RE.test(t)) return 'question';
  if (looksLikeLongClinicalPaste(t)) return 'report';
  if (t.length > 160) return 'report';
  if (REPORT_ACTION_RE.test(t)) return 'report';
  if (CLINICAL_TOPIC_RE.test(t)) return 'question';
  if (t.length <= 20 && CASUAL_RE.test(t)) return 'casual';
  // "그거 두 번째로 해줘"처럼 30자 이하 후속 지시를 인사말로 오인해
  // 문서 맥락 없는 잡담 프롬프트로 보내지 않는다.
  if (t.length <= 30 && SHORT_FOLLOW_UP_RE.test(t)) return 'question';
  if (t.length <= 30) {
    // 이전 대화 이력이 있는 스레드에서는 순수 인사·잡담이 아닌 짧은 후속 발화
    // ("좀 더 자세히", "이어서", "영어로" 등)를 잡담 프롬프트로 보내지 않는다.
    if (options.hasHistory) return CASUAL_RE.test(t) ? 'casual' : 'question';
    return 'casual';
  }
  return 'question';
}

/**
 * House style for chat replies. Adapted from the publicly documented formatting guidance in
 * Anthropic's Claude system prompts (prose over bullets in conversation, no lists unless asked)
 * and the OpenAI Model Spec (no filler preambles, match length to the request).
 */
export const CHAT_STYLE_RULES = [
  '[답변 방식]',
  '- 한국어로, 옆자리 동료 약사에게 말하듯 담백하고 정중하게 쓴다.',
  '- 첫 문장부터 바로 본론을 말한다. "물론입니다", "좋은 질문입니다" 같은 서두, 끝맺음 요약, "더 필요하시면 말씀해 주세요" 같은 마무리는 쓰지 않는다.',
  '- 길이는 질문 크기에 맞춘다. 짧은 질문에는 짧게 답한다.',
  '- 기본은 2~3문장짜리 짧은 문단이다. 목록은 순서가 중요하거나 비교할 항목이 3개 이상일 때만 쓴다.',
  '- 굵게(**)는 꼭 필요한 한두 곳에만 쓴다. 제목(#), 표, 이모지는 쓰지 않는다.',
  '- 확실하지 않은 임상 정보는 추측하지 말고 확인이 필요하다고 말한다.',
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
  policy: import('../types/adr').PolicyMode = 'clinical',
): string {
  const ruleApplicationPlan = reportConfig
    ? analyzeRuleApplicationPlan({
        reportConfig,
        caseRules: reportRules.split('\n').map((rule) => rule.replace(/^-\s*/, '').trim()).filter(Boolean),
        policy,
      })
    : null;
  const ruleApplicationBlock = ruleApplicationPlan
    ? buildRuleApplicationPrompt(ruleApplicationPlan)
    : '';
  // Only rules the plan left active may appear as instructions. Disabled,
  // unsafe, or outranked rules stay in the plan's not-applied section.
  const activeRules = ruleApplicationPlan
    ? ruleApplicationPlan.applied.filter((item) => item.source === 'global').map((item) => `- ${item.text}`).join('\n')
    : rules;
  const activeReportRules = ruleApplicationPlan
    ? ruleApplicationPlan.applied.filter((item) => item.source === 'case').map((item) => `- ${item.text}`).join('\n')
    : reportRules;
  return [
    '너는 약물이상반응(ADR) 보고서 작성 도구 "ADR Note"에 들어 있는 임상약학 AI 도우미다.',
    CHAT_STYLE_RULES,
    '[이번 메시지]',
    '- 약물·이상반응에 관한 일반 질문이다. 핵심 답을 먼저 쓰고, 필요한 근거만 짧게 덧붙인다.',
    '- 근거로 삼은 허가사항이나 문헌이 있으면 출처 이름만 괄호로 짧게 적는다.',
    '- 사용자가 요청하지 않았다면 화면의 보고서를 분석하거나 수정하지 않는다.',
    ruleApplicationBlock,
    activeRules ? `[사용자 작성 규칙]\n${activeRules}` : '',
    activeReportRules ? `[이번 보고서 임시 규칙]\n${activeReportRules}` : '',
    history ? `[최근 대화]\n${history}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * 선조회된 공식 문헌 근거를 리뷰 프롬프트용 텍스트로 정리한다.
 * 본문 미추출 링크 폴백은 인용 문구 생성을 막도록 명시적으로 구분한다.
 */
export function formatOfficialEvidenceBlock(evidence: AdrCase['evidence']): string {
  if (!evidence.length) return '';
  return evidence
    .map((item) => {
      const status = item.status || '';
      const isLinkOnly =
        status.includes('본문 미추출') ||
        (status.includes('직접 링크 연결됨') &&
          !/(실시간 확인됨|공신력|학술 문헌|캐시 조회|기재)/.test(status));
      if (isLinkOnly) {
        return `- [${item.role}] ${item.drug}: 공식 페이지 링크만 연결됨(허가사항 본문 미추출 — 인용 문구를 추정하지 말 것)`;
      }
      const sourceLabel = item.sourceLabel.replace(/\s*↗$/, '').trim();
      const excerpt = item.quote.trim();
      const urlSuffix = item.url ? ` [${item.url}]` : '';
      return `- [${item.role}] ${item.drug} (${sourceLabel}): ${excerpt}${urlSuffix}`;
    })
    .join('\n');
}

/**
 * 첨삭(edit)과 리뷰(review)가 공유하는 처방·표 사실 규칙.
 * 특정 제품명 예시 대신 언제 적용되는지가 분명한 일반 원칙으로 유지한다.
 */
const SHARED_FORMULATION_RULE =
  '- 제형·함량 접미사(SEMI·ER·SR·XR·JR 등)는 방출 양상·함량이 다른 별도 허가 품목이다. 같은 성분의 일반형과 변형을 동일 약으로 합치거나 "반정"처럼 분할 복용으로 해석하지 말고, 본문 처방의 정확한 품목명을 쓴다.';
const SHARED_FORMULATION_MISMATCH_RULE =
  '- 상단 약식 표기와 본문 품목명·제형·함량이 어긋나면 임의로 단정하지 말고 questions 선택지로 확인한다.';
const SHARED_ENDDATE_RULE =
  '- 외래 처방 변경일을 실제 마지막 복용일로 추정하지 않는다. 명시적 최종 복용일이 없으면 의심약 endDate는 빈 문자열로 둔다.';
const SHARED_SWITCH_DRUG_RULE =
  '- 발현 후 대체·교체한 약(switch drug)은 발현 시점 병용약이 아니므로 concomRows에서 제외하고 검토의견의 후속 조치로만 서술한다. 발현 전부터 복용하다 발현 후 중단한 기존 병용약은 concomRows에 유지한다.';
const SHARED_PAST_HISTORY_RULE =
  '- 과거력(P])의 이전 동일 계열 중단·휴지기 이력은 현재 suspectRows에 섞지 말고 검토의견의 감별 맥락으로만 쓴다.';
const SHARED_TIMING_RULE =
  '- 투약·발현 시각(HH:MM)이 있으면 발현 전 동시 투여약과 발현 후 처치·투여약을 구분한다.';

const SHARED_PRESCRIPTION_FACT_RULES = [
  SHARED_FORMULATION_RULE,
  SHARED_FORMULATION_MISMATCH_RULE,
  SHARED_ENDDATE_RULE,
  SHARED_SWITCH_DRUG_RULE,
  SHARED_PAST_HISTORY_RULE,
  SHARED_TIMING_RULE,
].join('\n');

/** 문서에 저장된 최종 평가를 짧게 요약해 채팅·첨삭·리뷰가 같은 값을 참조하게 한다. */
function buildLightEvalSummary(curCase: AdrCase): string {
  const summary = curCase.evalSummary;
  if (!summary) return '';
  const pairs = summary.pairEvals || [];
  const lines: string[] = [];
  if (summary.who && summary.who !== '미평가') lines.push(`- WHO-UMC: ${summary.who}`);
  if (summary.kor && summary.kor !== '미평가') lines.push(`- 한국형: ${summary.kor}`);
  if (summary.naranjo && summary.naranjo !== '미평가') lines.push(`- Naranjo: ${summary.naranjo}`);
  if (summary.ctcae?.trim()) lines.push(`- CTCAE·중대성: ${summary.ctcae.trim()}`);
  if (summary.emrBox?.trim() && summary.emrBox.trim() !== '-') {
    lines.push(`- EMR 라벨: ${summary.emrBox.trim()}`);
  }
  if (pairs.length > 0) {
    lines.push(`- 쌍별 평가 ${pairs.length}쌍`);
    for (const pair of pairs.slice(0, 3)) {
      const pairLine = `${pair.drug || '의심약 미상'} — ${pair.term}: ${pair.who} · ${pair.naranjo} · ${pair.ctcae}`;
      lines.push(`  · ${pairLine.length > 120 ? `${pairLine.slice(0, 119)}…` : pairLine}`);
    }
  }
  const doubts = (summary.doubts || [])
    .filter((doubt) => doubt.text.trim())
    .sort((a, b) => Number(a.resolved) - Number(b.resolved));
  if (doubts.length > 0) {
    lines.push(`- 확인 필요 항목 ${doubts.length}건`);
    for (const doubt of doubts.slice(0, 3)) {
      const doubtText = doubt.text.trim();
      const clipped = doubtText.length > 120 ? `${doubtText.slice(0, 119)}…` : doubtText;
      lines.push(`  · ${doubt.resolved ? '[확인됨] ' : ''}${clipped}`);
    }
  }
  if (lines.length === 0) return '';
  return [
    '[현재 확정 평가 요약 — 문맥 참고용]',
    ...lines,
    '- 새 근거가 없으면 위 최종 등급을 임의로 다른 값으로 바꾸지 않는다.',
  ].join('\n');
}

export function buildReportSystemPrompt(params: {
  history: string;
  scope: ChatScope;
  reportConfig: ReportConfig;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  curCase: AdrCase;
  readOnly?: boolean;
  reportRules?: string[];
  evidence?: AdrCase['evidence'];
  confirmedAnswers?: import('../types/adr').EditQuestionItem[];
  policy?: import('../types/adr').PolicyMode;
}): string {
  const { history, scope, reportConfig, userRefs, pathBCases, curCase, readOnly = false, reportRules = [], evidence = [], policy = 'clinical' } = params;
  const confirmed = (params.confirmedAnswers ?? [])
    .filter(q => (q.status === 'answered' && q.selectedOption) || q.status === 'unknown' || q.status === 'not_applicable')
    .map(q => ({
      question: q.question,
      answer: q.status === 'unknown' ? '모름' : q.status === 'not_applicable' ? q.selectedOption || '해당 없음' : q.selectedOption,
      selectedOptions: q.selectedOptions,
      targetDrug: q.targetDrug,
      targetAdr: q.targetAdr,
      slot: q.slot,
      answerSource: q.answerSource,
      supplementalQuote: q.supplementalQuote,
    }));
  const clarificationInstructions = [
    '- 먼저 제공된 원문과 표에서 사실을 추출하고, 기존 검토의견은 별도 비교 자료로만 취급한다. 처방과 실제 투여, 처치와 의심약 중단, 과거력과 현재 사건, 상충 기록을 구분한다. 추정은 추정으로 표시하고 원문에 없는 사실은 만들지 않는다.',
    '- 명시된 중단일은 종료일에 반영하고 관찰일과 발현일을 구분한다. 전환약과 제형·용량 불일치도 보존한다.',
    '- 의사결정에 의미 있게 영향을 주는 확인 질문만 questions에 담고 없으면 questions: []를 명시한다. 각 질문에 slot(withdrawal|drug_action|dechallenge|dechallenge_result|rechallenge|exposure|sae|attribution|conflict|history|onset|record_gap|alternative_cause), purpose(질문 목적), targetDrug, targetAdr, impact(safety|grade|rationale), whyItMatters, evidenceQuote, supplemental을 가능한 범위에서 적는다. 기록 또는 추론 facts는 slot, value, source, evidence를 포함하고 tags는 선택이다.',
    '- 의심약이 불명확하면 attribution 질문으로 어떤 약물이 의심되는지 직접 묻고 candidates에 개별 약물명 배열을, options에 동일한 개별 약물명 선택지를 제공한다. 여러 후보를 선택할 수 있으므로 A만/B만/모두 같은 조합 선택지는 만들지 않는다. 역할이 확인되기 전에는 해당 약물을 의심약이나 병용약으로 단정하지 않는다.',
    '- 사용자 답변의 사실과 추측, 지시를 구분하고 후속 지시는 따르되 추측이나 지시를 기록 근거로 바꾸지 않는다. 원문 근거와 답변 출처를 구분한다.',
    '- 사용자가 모름(unknown) 또는 해당 없음(not_applicable)으로 확인한 날짜·기록 공백은 다시 질문하지 않고, 해당 값이 불명 또는 해당 없음으로 확인된 것으로 다룬다.',
    '- 중대성(sae), 의심약 귀속(attribution), 기록 충돌(conflict), 과거력(history), 발현(onset), 기록 공백(record_gap)은 서로 구분하고 안전상 중요한 공백은 impact:safety로 묻는다. alternative_cause는 실제 대체원인 질문에만 사용한다. 근거가 없으면 중대성은 빈 문자열, 재투여는 모름으로 두고 비중대나 재투여하지 않음을 추정하지 않는다. 단회 투여 완료만으로 약물 중단 또는 중단 후 호전을 추론하지 않으며 활력징후만으로 특정 증상의 회복을 단정하지 않는다.',
    '- 질문은 각각 한 가지 확인 사항만 묻고 question과 options를 반드시 포함한다. 메타데이터만 있는 객체는 만들지 않는다. 응답 JSON 예시: { "questions": [{ "question": "의심약을 중단했나요?", "slot": "withdrawal", "purpose": "투여 조치", "targetDrug": "합성약 A", "targetAdr": "발진", "impact": "grade", "whyItMatters": "평가에 영향", "evidenceQuote": "합성약 A 투여 후 발진", "options": [{ "label": "중단함", "value": "중단함", "structuredValue": { "kind": "drug_action", "value": "stopped" } }] }] }. 질문이 없으면 반드시 questions: []를 반환한다.',
    '- 선택지는 label, value와 가능한 경우 structuredValue {kind,value}를 담는다. kind는 drug_action(continued|stopped|reduced), dechallenge 또는 rechallenge(yes|no), alternative_cause(disease|other_drug|procedure|other|none)이다. 본문·의견 변경 미리보기는 preview {target,field,before,after}, 표는 정확한 rowKey와 field를 포함한다. 명확한 적용 위치가 없으면 미리보기를 생략한다.',
  ].join('\n');
  const deferredQuestions = (params.confirmedAnswers ?? [])
    .filter(q => q.status === 'deferred')
    .map(q => ({
      question: q.question,
      status: '보류됨',
      slot: q.slot,
      targetDrug: q.targetDrug,
      targetAdr: q.targetAdr,
    }));
  const answerBlock = [
    confirmed.length ? `[현재 확인된 답변]\n${JSON.stringify(confirmed)}` : '',
    deferredQuestions.length
      ? `[보류된 확인 질문 — 동일 의미 질문 중복 생성 금지]\n${JSON.stringify(deferredQuestions)}`
      : '',
  ].filter(Boolean).join('\n\n');
  const opinionBlock = `[기존 검토의견 비교]\n${curCase.opinion.trim() || '(없음)'}`;
  const scopeLabel =
    scope === 'ask'
      ? '질문 (읽기 전용)'
      : scope === 'write'
        ? '쓰기 (초안 작성)'
        : scope === 'edit'
          ? '첨삭 (맞춤법·임상 표현)'
          : '리뷰 (인과성·문헌 검토)';
  const ruleApplicationPlan = analyzeRuleApplicationPlan({
    reportConfig,
    caseRules: reportRules,
    policy,
  });
  const ruleApplicationBlock = buildRuleApplicationPrompt(ruleApplicationPlan);
  const activeRuleLines = ruleApplicationPlan.applied
    .filter((item) => item.source === 'global')
    .map((item) => `- ${item.text}`)
    .join('\n');
  const activeTempRuleLines = ruleApplicationPlan.applied
    .filter((item) => item.source === 'case')
    .map((item) => `- ${item.text}`)
    .join('\n');
  const activeProfile = getActiveEvaluationProfile(
    reportConfig.evaluationProfiles,
    reportConfig.activeEvaluationProfileId,
  );
  const appliedCriteria = activeProfile
    ? (
        reportConfig.activeEvaluationCriteria !== undefined
          ? reportConfig.activeEvaluationCriteria
          : (activeProfile.criteria || '')
      ).trim()
    : '';
  const appliedProfileName = activeProfile
    ? reportConfig.activeEvaluationProfileName?.trim() || activeProfile.name
    : '';
  const appliedStyleRules = ruleApplicationPlan.applied
    .filter((item) => item.source === 'profile' && item.id !== 'profile-criteria')
    .map((item) => item.text);
  const customEvaluationBlock = [
    appliedCriteria ? `[선택한 평가 방식: ${appliedProfileName}]\n${appliedCriteria}` : '',
    appliedStyleRules.length > 0
      ? `[선택한 평가 방식 표현 규칙]\n${appliedStyleRules.map((r) => `- ${r}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const refs = userRefs
    .filter((r) => r.summary.trim())
    .map((r) => `- [${r.role}] ${r.name}: ${r.summary}`)
    .join('\n');
  const examples = pathBCases
    .map((pb) => `- ${pb.title}\n  EMR: ${pb.emr}\n  상세: ${pb.detail}\n  평가: ${pb.evalText}`)
    .join('\n');
  const isEmpty = curCase.isBlank && !curCase.detail.trim() && curCase.suspectRows.length === 0;
  const caseBlock = isEmpty
    ? '(비어 있는 새 보고서)'
    : [
        curCase.title ? `제목: ${curCase.title}` : '',
        `환자 성명: ${curCase.patientName.trim() || curCase.meta.some(m => /성명|환자명/.test(m.k) && m.v.trim()) ? '보고서에 기록됨' : '확인되지 않음'}`,
        `등록번호: ${curCase.regNo.trim() || curCase.meta.some(m => /등록번호/.test(m.k) && m.v.trim()) ? '보고서에 기록됨' : '확인되지 않음'}`,
        ...curCase.meta.filter(m => !/성명|환자명|등록번호/.test(m.k) && m.v.trim()).map(m => `${m.k}: ${m.v}`),
        curCase.sexAge ? `성별/연령: ${curCase.sexAge}` : '',
        curCase.dx ? `진단: ${curCase.dx}` : '',
        curCase.suspectRows.length ? `의심약 표: ${JSON.stringify(curCase.suspectRows)}` : '',
        curCase.concomRows.length ? `병용약 표: ${JSON.stringify(curCase.concomRows)}` : '',
        curCase.adrRows.length ? `이상반응 표: ${JSON.stringify(curCase.adrRows)}` : '',
        ((scope === 'edit' && curCase.rawEmr.trim() && curCase.rawEmr.trim() !== curCase.detail.trim()) ||
          (scope === 'review' && !curCase.detail.trim() && curCase.rawEmr.trim()))
          ? formatBoundedReportText('EMR 원문', curCase.rawEmr).block
          : '',
        curCase.detail.trim()
          ? formatBoundedReportText('상세내용', curCase.detail).block
          : '',
        scope === 'write' && curCase.opinion.trim() ? `검토의견:\n${curCase.opinion}` : '',
      ]
        .filter(Boolean)
        .join('\n');

  /** edit·review가 공유하는 날짜·표기 규칙. */
  const sharedDateFactRules = [
    `문서 기준일 ${curCase.dateSort}. 날짜의 명시 연도를 보존하고 월/일만 있으면 원문 표기를 유지한다. 미상 날짜는 빈 문자열이고 "YYYY-MM-DD" 같은 자리표시를 값으로 채우지 않는다.`,
    '투약 시작일이나 종료일이 연도와 월까지만 확인되면 YYYY-MM으로 기록하고 일을 추정하지 않는다.',
  ].join('\n');

  const lightEvalSummary = buildLightEvalSummary(curCase);
  if (readOnly) {
    return [
      '너는 약물이상반응(ADR) 보고서 작성 도구 "ADR Note"에 들어 있는 임상약학 AI 도우미다.',
      CHAT_STYLE_RULES,
      opinionBlock,
      '[이번 메시지] 이번 요청은 읽기 전용이다. 현재 보고서와 참고자료를 바탕으로 사용자의 질문에만 답변하거나 초안을 채팅에 제안한다.',
      '- 외부 검색, 파일 열기, 명령 실행, 도구 호출 없이 제공된 본문과 표만 사용한다.',
      '- 문서·표·환자 정보·검토의견·평가·규칙을 수정하거나 JSON 블록(`adr-update`)을 출력하지 않는다.',
      ruleApplicationBlock,
      refs ? `[참고자료]\n${refs}` : '',
      lightEvalSummary,
      `[현재 보고서]\n${caseBlock}`,
      history ? `[최근 대화]\n${history}` : '',
    ].filter(Boolean).join('\n\n');
  }

  if (scope === 'edit') {
    const detailStyleGuide =
      reportConfig.detailStyle === 'prose'
        ? '자연스러운 한국어 서술형 줄글 문단'
        : '시각·날짜가 드러나는 시간순 임상 경과 정리(핵심 경과 요약 + 투약·이상반응 타임라인)';
    return [
      '너는 약물이상반응(ADR) 보고서의 한국어 임상 첨삭기다.',
      clarificationInstructions,
      answerBlock,
      opinionBlock,
      '[이번 메시지] 문서 전체 맥락을 끝까지 검토해 ① 구절 첨삭(edits), ② 필요 시 EMR → ADR 보고서 본문 정리본(revisedDetail), ③ 모호한 항목의 선택지 질문(questions), ④ 표 구조화 제안을 작성한다.',
      '- 외부 검색, 파일 열기, 명령 실행, 도구 호출 없이 제공된 본문과 표만 사용한다.',
      '- 상단 요약·제목·메모의 약어/오타를 아래쪽 처방·투약·간호기록 전체와 대조한다. 본문 처방에 정확한 제품명·제형·함량(예: 서방정·세미·주사 함량 등)이 명시되어 있으면 일반 대표 제품명으로 임의 축약하지 말고 본문 처방의 정확한 전체 제품명을 우선 제안한다.',
      SHARED_PRESCRIPTION_FACT_RULES,
      '- 맞춤법·띄어쓰기·제품명 오타 교정은 type=spell, 원문에 이미 있는 사실을 더 분명하게 다듬는 표현은 type=clinical로 edits에 제안한다.',
      '- 각 orig는 상세내용에서 정확히 한 번 일치하는 짧은 구절이어야 한다. sugg는 약물·용량·시각·부정 여부·인과관계와 의미를 보존한다.',
      `- 상세내용이 날것의 EMR 경과기록 그대로이거나 보고서 문장으로 재구성할 필요가 있으면, 사용자가 선택 적용할 수 있도록 revisedDetail에 '${detailStyleGuide}' 형식으로 정돈된 상세내용 초안을 작성한다. 이미 정돈된 보고서 본문이면 revisedDetail은 생략하거나 빈 문자열로 둔다. revisedDetail에도 원문에 있는 모든 임상 사실·날짜·시각·수치·용량·부정 표현을 왜곡이나 누락·창작 없이 보존한다.`,
      '- 원문이나 표에 없는 진단·처치·효과·인과관계를 추정하지 않는다. 상단 표기와 본문 처방이 어긋나거나 제형·의심약/병용약 구분·발현 시각·회복 여부가 불명확해 선택이 필요하면 임의로 확정하지 말고 questions에 선택지(options)를 포함한 객체로 묻는다. 사용자가 클릭해 바로 반영할 수 있도록 가능한 선택지를 2~4개 구체적으로 적고, 본문/표 치환이 가능하면 replaceOrig와 target(suspect|concom|adr|patient|detail)을 함께 적는다.',
      '- 상세내용과 EMR 원문에서 확인되는 사실로 이상반응·의심약·병용약 표를 구조화한다. 기존 표가 있으면 기존 값을 유지한 전체 표를 반환하고, 새로 확인되는 행만 더한다. 날짜·용량·횟수·투여간격·중재·재투여·회복 결과는 명시된 범위에서만 쓴다. 확인되지 않은 값은 빈 문자열로 둔다.',
      '- 원문에 보고된 의심의약품이 명시되면 이를 suspectRows에 우선 반영하되, 처방 기록에 더 정확한 제형·함량이 있으면 일치시킨다. 그 외 함께 투여·복용된 약물과 이상반응 처치약은 concomRows에 기록하고 역할이 불명확하면 questions에 선택지로 묻는다. 단순한 시간적 선후관계만으로 의심약을 추가하지 않으며 같은 약물을 양쪽 표에 중복하지 않는다.',
      '- 투여 목적은 원문에 명시된 경우에만 indication에 쓴다. 증상 발생 뒤 약물을 투여했다는 사실만으로 그 증상의 치료 목적이었다고 추정하지 않는다. 확인되지 않은 환자 항목은 설명 문구를 넣지 말고 빈 문자열로 둔다.',
      '- 제목과 환자 정보도 상세내용·EMR에서 확인되는 값만 title/patient로 구조화한다. patient.dx는 기저질환이나 주진단만 넣고, 확인되지 않은 값은 빈 문자열로 둔다.',
      '- 이미 기재된 값을 없다고 말하지 않는다. 환자명·등록번호·가명 토큰은 그대로 둔다.',
      '- 수정할 것이 없으면 edits를 빈 배열로 둔다. 답변은 짧은 설명 뒤에 JSON 블록 하나만 붙인다.',
      '```adr-update',
      '{"title":"보고서 제목","patient":{"name":"","regNo":"","sexAge":"","dept":"","dx":"","height":"","reporter":""},"edits":[{"orig":"원문 구절","sugg":"수정 제안","type":"spell|clinical","desc":"간단한 사유"}],"revisedDetail":"(EMR 원문을 ADR 보고서용 상세내용으로 다듬을 필요가 있을 때만 작성, 불필요 시 생략)","questions":[{"question":"확인 질문","reason":"확인이 필요한 근거","options":[{"label":"선택지 1","value":"반영할 값 1","replaceOrig":"치환할 원문(선택)","target":"suspect|concom|adr|patient|detail"}]}],"adrRows":[{"term":"이상반응명","startDate":"YYYY-MM-DD 또는 YYYY-MM 또는 빈 문자열","endDate":"","outcome":"회복됨|회복중|회복되지 않음|회복되었으나 후유증 남음|치명적(사망)|알 수 없음","sae":"비중대|중대 (입원/연장)|중대 (의학적으로 중요)|중대 (생명위협)|중대 (사망)|중대 (장애/기능저하)|중대 (선천적 기형)","action":"..."}],"suspectRows":[{"drug":"성분/제품명 (함량·경로)","dose":"","freq":"","interval":"","startDate":"","endDate":"","indication":"","action":"투여중지|용량감소|용량증가|용량변경없음|알 수 없음|해당사항 없음","rechallenge":"재투여함 - 이상사례 재발|재투여함 - 재발 안됨|재투여함 - 결과 모름|재투여하지 않음|모름"}],"concomRows":[{"drug":"병용약명","dose":"","freq":"","interval":"","startDate":"","endDate":"","indication":"","action":"용량변경없음","note":""}],"reportSplit":{"reason":"...","events":[{"term":"...","drug":"..."}]},"symptomGroups":[{"symptoms":["..."],"diagnosis":"...","reason":"..."}]}',
      '```',
      sharedDateFactRules,
      ruleApplicationBlock,
      customEvaluationBlock,
      activeRuleLines ? `[사용자 작성 규칙]\n${activeRuleLines}` : '',
      activeTempRuleLines ? `[이번 보고서 임시 규칙]\n${activeTempRuleLines}` : '',
      refs ? `[참고자료]\n${refs}` : '',
      examples ? `[과거 작성 예시 — 문체만 참고]\n${examples}` : '',
      lightEvalSummary,
      `[현재 보고서]\n${caseBlock}`,
      history ? `[최근 대화]\n${history}` : '',
    ].filter(Boolean).join('\n\n');
  }
  const officialEvidence = scope === 'review' && evidence.length > 0 ? formatOfficialEvidenceBlock(evidence) : '';
  const temporalFacts = scope === 'review' && !readOnly ? buildDeterministicTemporalFacts(curCase) : [];
  const temporalFactsBlock =
    temporalFacts.length > 0 ? `[사전 계산된 시간관계 — 임의 역전 금지]\n${temporalFacts.join('\n')}` : '';
  const derivedFacts = scope === 'review' && !readOnly ? deriveClinicalFacts(curCase) : null;
  const deterministicEval = derivedFacts
    ? evaluateFactsLocalFallback(derivedFacts, policy ?? 'clinical', curCase)
    : null;
  const describeDerived = (value: boolean | null) => (value === null ? '미상' : value ? '있음/확인됨' : '없음/확인 안 됨');
  const explicitNonSerious = deriveSaeStatus(curCase.adrRows) === 'non-serious';
  const saeFactText = derivedFacts
    ? derivedFacts.saeHospitalization || derivedFacts.saeMedicallyImportant
      ? '중대 이상사례 근거 있음'
      : explicitNonSerious
        ? '비중대'
        : '미상 (근거 확인 필요)'
    : '';
  const derivedFactsBlock = derivedFacts
    ? [
        '[규칙 엔진 사전 확인 — 이 값과 반대로 서술하지 말 것]',
        `- 중단·감량 후 호전: ${describeDerived(derivedFacts.dechallengeImproved)}`,
        `- 본문·표의 회복 단서: ${hasExplicitRecoveryEvidence(curCase.detail) || curCase.adrRows.some((row) => row.outcome.trim() === '회복됨' || row.outcome.trim() === '회복중') ? '있음' : '없음'}`,
        `- 중대성 근거: ${saeFactText}`,
        ...(deterministicEval
          ? [
              curCase.evalSummary.pairEvals && curCase.evalSummary.pairEvals.length > 1
                ? `- 규칙 엔진 사례 요약(각 쌍은 개별 시간관계·근거를 따름): WHO-UMC ${deterministicEval.who} · 한국형 v2.0 ${deterministicEval.kor} · Naranjo ${deterministicEval.naranjo}`
                : `- 규칙 엔진 기준 인과성 요약(검토의견·표 일치 필수): WHO-UMC ${deterministicEval.who} · 한국형 v2.0 ${deterministicEval.kor} · Naranjo ${deterministicEval.naranjo}`,
            ]
          : []),
      ].join('\n')
    : '';
  const hasDetailText = Boolean(curCase.detail.trim());
  const reportStateBlock = isEmpty
    ? '[현재 보고서 상태]\n상세내용이 아직 비어 있습니다.'
    : !hasDetailText
      ? '[현재 보고서 상태]\n상세내용 본문은 아직 비어 있으며 표 또는 EMR 원문만 기록되어 있습니다.'
      : `[현재 보고서 상태]\n상세내용이 이미 ${curCase.detail.trim().length.toLocaleString()}자 작성되어 있습니다. 본문이 비어 있다고 서술하지 말고, 제공된 본문을 기준으로 검토하세요.`;
  const scopeRule = readOnly
    ? [
        '- 이번 요청은 읽기 전용이다. 현재 보고서를 참고해 요약 또는 본문 초안을 채팅에 보여 주기만 한다.',
        '- 문서·표·환자 정보·검토의견·평가·규칙을 수정하거나 적용할 JSON을 만들지 않는다.',
      ]
    : scope === 'write'
      ? ['- 보고서에 들어갈 문장은 그대로 붙여넣을 수 있는 완성된 문장으로 쓴다. 쓰기 단계에서는 제목과 상세내용만 작성하고 환자 정보·표·검토의견을 만들거나 변경하지 않는다.']
      : [
          '- 보고서에 들어갈 문장은 그대로 붙여넣을 수 있는 완성된 문장으로 쓰고, 인과성 근거(시간적 선후관계, 탈중단/재투여, 대체원인, 문헌)를 명확히 정리한다.',
          '- 중증도(CTCAE)는 NCI CTCAE v6.0(2025-07-22 발표, MedDRA v28.0 연계) 기준으로 평가한다. Grade 1(경증·관찰만 필요), Grade 2(최소·국소/비침습 중재 필요, 수단적 ADL 제한), Grade 3(중증·의학적으로 중요, 입원/입원연장, 자기관리 ADL 제한), Grade 4(생명 위협·긴급 중재), Grade 5(사망) 기준과 해당 항목의 객관적 근거(체온·검사 수치·BSA·ADL 제한·중재 강도 등)를 대조해 causality.ctcae(예: "CTCAE G2")와 causality.ctcaeReason(항목명과 객관적 판정 근거) 및 pairs[].ctcae에 채운다. 이상반응별 기준을 적용하고 근거 부족 시 해당 반응의 등급을 미평가로 두며 무엇이 부족한지 설명한다. SAE는 독립적으로 평가하고 미기재를 비중대 근거로 삼지 않는다.',
          SHARED_PRESCRIPTION_FACT_RULES,
          '- 상단 약식 표기와 본문 품목명·제형·함량의 불일치가 확인 질문 후에도 남으면 검토의견에서 함께 짚는다.',
          '- 검토의견(opinion)은 의심약마다 보고된 반응별 판정(pairs[].who와 일치), 시간관계, 중단 후 경과, 대체원인과 한계를 줄글로 쓴다. 유지 성분, 중단 약명 미상과 반응별 회복 차이를 보존한다. 문헌은 관련 근거만 인용하고 새 처방은 제안하지 않는다.',
          '- 검토의견은 판정 도구 약어 없이 등급과 근거를 자연스럽게 연결한다. JSON의 causality.who 형식은 유지한다.',
          reportConfig.ending === 'polite'
            ? '- 검토의견 문체는 자연스럽고 정중한 임상 서술문(예: ~보입니다, ~판단됩니다, ~권고합니다)으로 통일한다.'
            : '- 검토의견 문체는 지나치게 끊어지는 개조식/보고체 단편을 피하고, 자연스럽게 이어지는 임상 서술문(예: ~하였다, ~보인다, ~판단된다)으로 작성한다.',
          officialEvidence
            ? '- 검토의견에 문헌·허가사항·PMID·DOI를 인용할 때는 [조회된 공식 문헌 근거] 또는 [참고자료]에 실제 제공된 출처만 인용하고, 제공되지 않은 PMID·DOI·라벨 문구를 임의로 생성하지 않는다.'
            : '- 검토의견에 문헌·허가사항·PMID·DOI를 인용할 때는 [참고자료]에 실제 제공된 출처만 인용하고, 제공되지 않은 PMID·DOI·라벨 문구를 임의로 생성하지 않는다.',
        ];
  return [
    '너는 약물이상반응(ADR) 보고서 작성 도구 "ADR Note"에 들어 있는 임상약학 AI 도우미다.',
    CHAT_STYLE_RULES,
    ...(scope === 'review' && !readOnly ? [clarificationInstructions, answerBlock, opinionBlock] : []),
    '[이번 메시지]',
    `- 보고서 작업 요청이다. 실행 범위: ${scopeLabel}. 요청받은 범위만 수행한다.`,
    ...scopeRule,
    sharedDateFactRules,
    ruleApplicationBlock,
    'ADR과 관계없는 신기능 조정은 이상반응에 따른 투여 조치로 추정하지 않는다.',
    '원문에서 확인되는 환자명·등록번호·체중(weight)·키(height)·병동(ward)·보고일(reportDate)·보고자(reporter)를 patient에 포함한다. patient.dx는 입원 주진단(기저질환)만 넣고 이번 약물 이상반응(예: 약물 유발 CDI)은 제외한다. 새로 투여한 의심약과 상호작용 상대약을 구별한다. 상대약은 concomRows에 담고 note에 역할을 적는다. 기저 복용약과 ICU·응급에서 일시 투여한 승압제·진통제·수액·조영제도 빠짐없이 포함한다. 완전 회복과 날짜가 명시되면 회복됨과 해당 종료일을 기록하고, 호전만 기록되면 회복중으로 표시한다. 신기능·간기능·체중 등 임상 상태에 따른 용량 조정은 이상반응 조치가 아니므로 action을 "용량변경없음"으로 두고 조정 사유를 doseNote나 note에 적는다.',
    '- 이상반응이 여러 건이면 각 이상반응을 원문에 근거한 약물 각각과 짝지어 인과성을 매기고, 관련 병용약도 별도 쌍으로 포함하며, 근거가 없는 약물은 추측하지 않고, 한 등급으로 합치지 않는다. adrRows의 sae·outcome과 causality.pairs의 sae·outcome은 반드시 같은 값으로 쓴다.',
    '- 서로 다른 진단의 이상반응을 한 보고서에 여러 건 두는 것도 정상 흐름이다. 이때도 인과성·중대성은 의심약×이상반응 쌍마다 평가한다(ICH E2B(R3)). 사건별 보고서로 나누는 것이 실무상 유리하다고 판단될 때만 reportSplit으로 분리를 제안하며, 제안은 어디까지나 선택이다.',
    '- 반대로 하나의 진단이 여러 증상·징후를 설명하면(MedDRA Points to Consider, 예: 발열·오한·저혈압 → 주입관련반응, 두드러기·호흡곤란 → 아나필락시스) 진단명으로 묶어 보고하는 것이 맞으므로 symptomGroups로 묶음을 제안한다. reportSplit과 symptomGroups는 어느 쪽이든 제안일 뿐, 스스로 분리·병합하지 않고 앱이 사용자 수락 후에만 반영한다. 한쪽을 제안하면 다른 쪽은 제안하지 않는다.',
    '- 입력에 [PATIENT_1], [REG_1] 같은 가명 토큰이 포함되어 있으면 임의로 지우거나 바꾸지 말고 본문·JSON에 그대로 유지한다.',
    '- 채팅 답변에는 무엇을 바꿨는지 1~3문장으로만 설명하고, 본문 전체를 채팅에 반복하지 않는다.',
    readOnly
      ? '- 응답은 사용자가 바로 읽을 수 있는 요약 또는 초안만 쓴다. 수정용 JSON 코드 블록이나 적용 안내를 붙이지 않는다.'
      : '- 보고서 본문·표·평가를 바꿔야 하면 답변 맨 끝에 아래 형식으로 근거가 확인된 필드만 JSON으로 붙인다. reportSplit과 symptomGroups는 제안할 사항이 있을 때만 포함하고, 둘 다 해당하지 않으면 생략한다.\n```adr-update\n{\n  "title": "...",\n  "detail": "...",\n  "revisedDetail": "...",\n  "edits": [{ "orig": "원문 구절", "sugg": "수정 제안", "type": "spell|clinical", "desc": "사유" }],\n  "opinion": "...",\n  "patient": { "name": "...", "regNo": "...", "sexAge": "여/68세", "dept": "...", "dx": "주진단", "height": "154cm", "reporter": "박소연·김태훈" },\n  "adrRows": [{ "term": "이상반응명", "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD", "outcome": "회복됨|회복중|회복되지 않음|회복되었으나 후유증 남음|치명적(사망)|알 수 없음", "sae": "비중대|중대 (입원/연장)|중대 (의학적으로 중요)|중대 (생명위협)|중대 (사망)|중대 (장애/기능저하)|중대 (선천적 기형)", "action": "..." }],\n  "suspectRows": [{ "drug": "성분/제품명 (함량·경로)", "dose": "1", "freq": "1", "interval": "1", "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD", "indication": "...", "action": "투여중지|용량감소|용량증가|용량변경없음|알 수 없음|해당사항 없음", "rechallenge": "재투여함 - 이상사례 재발|재투여함 - 재발 안됨|재투여함 - 결과 모름|재투여하지 않음|모름" }],\n  "concomRows": [{ "drug": "...", "dose": "1", "freq": "1", "interval": "1", "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD", "indication": "...", "action": "용량변경없음", "note": "감별 사유" }],\n  "reportSplit": { "reason": "서로 다른 진단의 이상반응이라 사건별 보고서가 필요함", "events": [{ "term": "저혈당", "drug": "해당 의심약" }, { "term": "횡문근융해", "drug": "해당 의심약" }] },\n  "symptomGroups": [{ "symptoms": ["발열", "오한", "저혈압"], "diagnosis": "주입관련반응", "reason": "하나의 진단이 증상들을 설명함" }],\n  "causality": { "who": "Probable (상당히 확실함)", "kor": "9점 (Probable)", "naranjo": "6점 (Probable)", "ctcae": "CTCAE G2", "ctcaeReason": "CTCAE v6.0 발열(Fever) 기준 체온 39.4°C(>39.0–40.0°C) 확인(Grade 2)", "kaersBox": "...", "emrBox": "...", "pairs": [{ "term": "adrRows의 이상반응명과 동일한 문자열", "drug": "대응 의심약", "who": "Possible (가능함)", "kor": "5점 (Possible)", "naranjo": "4점 (Possible)", "ctcae": "CTCAE G2", "sae": "adrRows의 sae와 같은 값", "outcome": "adrRows의 outcome과 같은 값", "naranjoItems": [{ "label": "1. 기존 보고 여부", "state": "ok|no|na", "score": 1, "note": "근거" }] }] }\n}\n```',
    customEvaluationBlock,
    activeRuleLines ? `[사용자 작성 규칙]\n${activeRuleLines}` : '',
    activeTempRuleLines ? `[이번 보고서 임시 규칙]\n${activeTempRuleLines}` : '',
    refs ? `[참고자료]\n${refs}` : '',
    examples ? `[사용자의 과거 작성 예시 — 문체와 정리 방식만 참고]\n${examples}` : '',
    officialEvidence ? `[조회된 공식 문헌 근거]\n${officialEvidence}` : '',
    temporalFactsBlock,
    derivedFactsBlock,
    reportStateBlock,
    lightEvalSummary,
    `[현재 보고서]\n${caseBlock}`,
    history ? `[최근 대화]\n${history}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
