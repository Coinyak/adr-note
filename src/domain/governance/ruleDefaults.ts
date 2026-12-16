import type { ReportConfig } from '../../types/adr';
import type {
  EvaluationPromptSettings,
  GovernanceSlot,
  RuleCompilerInput,
} from '../../types/governance';

export const WRITING_FORMAT_TEXT: Record<string, string> = {
  emr_extract: 'EMR 발췌·정리',
  timeline: '시간순',
  prose: '문단형',
  custom: '사용자 지정 서식',
};
export const WRITING_LENGTH_TEXT: Record<string, string> = {
  short: '짧게',
  standard: '기본',
  detailed: '자세히',
};
export const EXTRACTION_SCOPE_TEXT: Record<string, string> = {
  core_adr_focused: '핵심 ADR 중심',
  balanced: '균형',
  comprehensive_raw: '원문 포괄 보존',
};
export const SLOT_ORDER: readonly GovernanceSlot[] = [
  'structure',
  'toneEnding',
  'length',
  'toolMention',
  'opinionSections',
  'extractionScope',
  'languageStyle',
];

export function defaultSlots(input: RuleCompilerInput): Record<GovernanceSlot, string> {
  const { reportConfig, writingSettings } = input;
  const format = writingSettings?.format ?? 'timeline';
  const detailStyle = reportConfig.detailStyle;
  const structure = format === 'prose' || (detailStyle === 'prose' && format !== 'emr_extract' && format !== 'custom')
    ? '자연스러운 한국어 서술형 줄글 문단'
    : format === 'emr_extract'
      ? 'EMR 발췌·정리 형식'
      : format === 'custom'
        ? '사용자 지정 서식'
        : '시각·날짜가 드러나는 시간순 임상 경과 정리(핵심 경과 요약 + 투약·이상반응 타임라인)';
  const ending = writingSettings?.toneEnding ?? reportConfig.ending;
  const toneEnding = ending === 'polite'
    ? '검토의견 문체는 자연스럽고 정중한 임상 서술문(예: ~보입니다, ~판단됩니다, ~권고합니다)으로 통일한다.'
    : '검토의견 문체는 지나치게 끊어지는 개조식/보고체 단편을 피하고, 자연스럽게 이어지는 임상 서술문(예: ~하였다, ~보인다, ~판단된다)으로 작성한다.';
  const length = writingSettings?.length === 'short'
    ? '핵심 사실을 빠뜨리지 않는 간결한 초안을 작성합니다.'
    : writingSettings?.length === 'detailed'
      ? '입력에서 확인된 경과와 세부 사실을 충실하게 정리합니다.'
      : '중복을 줄이고 확인된 사실을 읽기 쉽게 정리합니다.';
  const evalSettings = resolveEvaluationPromptSettings(reportConfig);
  const enabledParts = OPINION_PART_DEFS
    .filter(([key]) => evalSettings.opinionParts[key])
    .map(([, label]) => label);
  const opinionSections = enabledParts.length > 0
    ? `검토의견 구성: ${enabledParts.join(', ')} 항목을 포함하고 비활성 항목은 서술하지 않는다.`
    : '검토의견에 별도 구성 항목을 강제하지 않는다.';
  const activeToolNames = [
    evalSettings.evalTools.who ? 'WHO-UMC' : '',
    evalSettings.evalTools.kor ? '한국형' : '',
    evalSettings.evalTools.naranjo ? 'Naranjo' : '',
    evalSettings.evalTools.ctcae ? 'CTCAE' : '',
  ].filter(Boolean);
  return {
    structure,
    toneEnding,
    length,
    // 활성 평가 도구가 있으면 약어 생략 폴백 대신 도구 이름을 자연스럽게 연결한다.
    toolMention: activeToolNames.length > 0
      ? `평가 도구 이름(${activeToolNames.join('·')})을 필요한 곳에 자연스럽게 연결한다. JSON의 causality.who 형식은 유지한다.`
      : '판정 도구 약어 없이 등급과 근거를 자연스럽게 연결한다. JSON의 causality.who 형식은 유지한다.',
    opinionSections,
    extractionScope: `추출 범위: ${EXTRACTION_SCOPE_TEXT[writingSettings?.extractionScope ?? 'balanced']}`,
    languageStyle: writingSettings?.languageStyle === 'concise_report'
      ? '한국어 보고체로 핵심 위주로 서술한다.'
      : '한국어로 자연스럽게 이어지는 임상 서술문으로 작성한다.',
  };
}

export const OPINION_PART_DEFS: ReadonlyArray<readonly [keyof ReportConfig['opinionParts'], string]> = [
  ['clinical', '임상 경과·인과성 서술'],
  ['concomDiff', '병용약·대체원인 감별'],
  ['literature', '문헌·허가사항 근거'],
  ['causality', '공식 인과성 평가 결과'],
  ['severity', '중대성·CTCAE 중증도'],
  ['rechallenge', '재투여·중단 후 경과'],
];

export const EVAL_TOOL_DEFS: ReadonlyArray<readonly [keyof ReportConfig['evalTools'], string]> = [
  ['who', 'WHO-UMC 6범주'],
  ['kor', '한국형 v2.0'],
  ['naranjo', 'Naranjo'],
  ['ctcae', 'NCI CTCAE v6.0'],
];

export function resolveEvaluationPromptSettings(reportConfig: ReportConfig): EvaluationPromptSettings {
  // 평가 방식 적용·편집 시 App이 프로필 값을 reportConfig에 동기화하므로
  // 현재 reportConfig의 평가 도구·검토의견 구성 6종을 그대로 신뢰한다.
  return {
    evalTools: { ...reportConfig.evalTools },
    opinionParts: { ...reportConfig.opinionParts },
  };
}

/** 평가 도구·검토의견 구성 6종을 리뷰 AI 프롬프트에 빠짐없이 반영한다. */
export function buildEvaluationPromptBlock(
  reportConfig: ReportConfig,
  opts?: { skipOpinionParts?: boolean },
): string {
  const { evalTools, opinionParts } = resolveEvaluationPromptSettings(reportConfig);
  const enabledTools = EVAL_TOOL_DEFS.filter(([key]) => evalTools[key]).map(([, label]) => label);
  const disabledTools = EVAL_TOOL_DEFS.filter(([key]) => !evalTools[key]).map(([, label]) => label);
  const enabledParts = OPINION_PART_DEFS.filter(([key]) => opinionParts[key]).map(([, label]) => label);
  const disabledParts = OPINION_PART_DEFS.filter(([key]) => !opinionParts[key]).map(([, label]) => label);
  return [
    '[평가 도구 · 검토의견 구성 — 현재 사용자 설정]',
    enabledTools.length > 0
      ? `- 사용할 평가 도구: ${enabledTools.join(', ')}. 각 도구를 실제 근거로 평가해 해당 필드와 검토의견에 반영한다.`
      : '- 사용할 평가 도구가 지정되지 않았다. 도구를 강제하지 말고 원문 근거 중심으로 서술한다.',
    disabledTools.length > 0
      ? `- 사용하지 않는 평가 도구: ${disabledTools.join(', ')}. 해당 척도 평가를 강제하거나 미평가 사유를 임의로 지어내지 않는다.`
      : '',
    ...(opts?.skipOpinionParts
      ? []
      : [
          enabledParts.length > 0
            ? `- 검토의견에 포함할 구성: ${enabledParts.join(', ')}.`
            : '- 검토의견에 별도 구성 항목을 강제하지 않는다.',
          disabledParts.length > 0
            ? `- 검토의견에서 서술하지 않을 구성: ${disabledParts.join(', ')}.`
            : '',
        ]),
  ].filter(Boolean).join('\n');
}

