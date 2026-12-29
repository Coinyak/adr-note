import type { LiteratureItem, LlmConfig, PolicyMode, ProviderStatus, ReportConfig, UserRefItem, WritingSettings } from '../types/adr';
import type { EmrSpan } from '../types/emrIndex';
import { compileRules, buildEvaluationPromptBlock, resolveEvaluationPromptSettings } from '../domain/governance/ruleCompiler';
import {
  CAUSALITY_CHECKLIST_RULE,
  CAUSALITY_SCALE_GUIDANCE_RULE,
  EXPOSURE_FIELD,
} from '../domain/causalityScoring';
import { isLinkOnlyLiteratureItem } from './drugQuery';
import { buildCtcaeEvaluationRule, SERIOUSNESS_CRITERIA_RULE } from '../constants/ctcaeGuideline';
import { REVIEW_DRUG_TABLE_RULES } from '../constants/drugTableRules';
import { LLT_NAME_RULE } from '../constants/meddraTermRules';
import { KAERS_VALUE_RULE } from '../constants/kaers';
import { CLEARED_CELLS_RULE } from './clearedCells';
import { DETAIL_H1_RULES } from './detailDistill';
import { DRUG_LIST_FIELD, DRUG_LIST_RULE } from './drugRoleRows';
import { buildUserRefsPromptBlock } from './userRefsPrompt';
import { isOllamaCloudTag, resolveEffectiveProviderConfig } from './stageEffort';

export const FAST_PATH_MAX_CHARS = 8_000;
/** 의견 단계에 원문을 통째로 보여 줄 길이. 로컬 AI의 문맥 상한(32K 토큰)에 의견 단계 지시문까지 들어가도록 잡는다. */
export const WHOLE_SOURCE_MAX_CHARS = 32_000;
/** 문맥이 긴 클라우드 AI에 쓰는 상한. 합성 차트로 확인한 길이까지만 둔다. 표 추출 단계에는 이미 원문 전체가 들어간다. */
export const WHOLE_SOURCE_MAX_CHARS_REMOTE = 60_000;
export const CHUNK_TARGET_CHARS = 12_000;

/** 실제로 부를 AI에 맞는 원문 상한. 로컬 모델, 문맥 길이를 모르는 사용자 지정 서버, 아직 정해지지 않은 자동 선택은 작은 값을 쓴다. */
export function wholeSourceMaxCharsFor(llmConfig: LlmConfig, providerStatuses: ProviderStatus[] = []): number {
  const { provider, model } = resolveEffectiveProviderConfig(llmConfig, providerStatuses);
  const small = provider === 'auto' || provider === 'customOpenAi' || (provider === 'ollamaLocal' && !isOllamaCloudTag(model ?? ''));
  return small ? WHOLE_SOURCE_MAX_CHARS : WHOLE_SOURCE_MAX_CHARS_REMOTE;
}

export interface EmrChunk {
  chunkId: string;
  index: number;
  charStart: number;
  charEnd: number;
  text: string;
}

/** 원문을 무손실로 12K자 이하 청크로 분할한다. concat(chunks.map(c=>c.text)) === rawText. */
export function splitEmrIntoChunks(rawText: string, targetChars = CHUNK_TARGET_CHARS): EmrChunk[] {
  if (!rawText) return [];
  const chunks: EmrChunk[] = [];
  let pos = 0;
  let index = 0;
  while (pos < rawText.length) {
    let end = Math.min(rawText.length, pos + targetChars);
    if (end < rawText.length) {
      const newline = rawText.lastIndexOf('\n', end - 1);
      if (newline > pos + Math.floor(targetChars * 0.5)) end = newline + 1;
      else {
        const period = Math.max(rawText.lastIndexOf('. ', end - 2), rawText.lastIndexOf('다. ', end - 2));
        if (period > pos + Math.floor(targetChars * 0.5) && period + 2 <= end) end = period + 2;
      }
    }
    chunks.push({
      chunkId: `C${String(index + 1).padStart(3, '0')}`,
      index,
      charStart: pos,
      charEnd: end,
      text: rawText.slice(pos, end),
    });
    pos = end;
    index += 1;
  }
  return chunks;
}

export function choosePipelineMode(rawText: string): 'fast' | 'decomposed' {
  return rawText.length <= FAST_PATH_MAX_CHARS ? 'fast' : 'decomposed';
}

export function formatSpanBlock(
  spans: readonly EmrSpan[],
  maxCharsPerSpan = 900,
): string {
  return spans
    .map((span) => {
      const excerpt = span.rawExcerpt.length > maxCharsPerSpan
        ? `${span.rawExcerpt.slice(0, maxCharsPerSpan)}…`
        : span.rawExcerpt;
      return `[${span.spanId}] ${excerpt}`;
    })
    .join('\n\n');
}

/** 표를 쓰기 전에 사건의 시각만 따로 찾게 한다. 표와 한 번에 시키면 사건표를 건너뛰는 모델이 있다. */
export function buildTimelinePrompt(chunk: EmrChunk, totalChunks: number, sourceHead = ''): string {
  return [
    '당신은 환자 기록에서 사건의 시각을 찾는 정리자다. 판단이나 해석은 쓰지 않는다.',
    totalChunks > 1 ? `전체 기록의 ${chunk.index + 1}/${totalChunks} 부분이다. 이 부분에 적힌 사건만 적는다.` : '',
    chunk.index > 0 && sourceHead ? `[전체 기록의 맨 앞 — 참고용]\n${sourceHead}` : '',
    '- 보고된 이상반응과 관련될 수 있는 사건을 빠짐없이 적는다: 증상의 첫 기록과 변화, 보고된 약과 다른 약의 첫 투여와 중단, 수술·마취·실혈·검사·활력징후·수혈·처치의 핵심 수치와 변화.',
    '- 변화 없는 반복 정상 간호·활력징후 기록은 생략하고, 증상·투약·처치·이상 수치의 시작과 변화 위주로 적는다.',
    '- time은 "YYYY-MM-DD HH:MM"으로 적는다. 시각이 없으면 날짜만 적고, 둘 다 모르면 비운다.',
    '- 없다고 적힌 증상, 과거 일, 예정이거나 실제로 쓰지 않은 약은 event에 그렇다고 밝혀 적는다.',
    '- quote는 기록에 연속으로 적힌 한 구절(한 줄 이내)을 중간 생략(..., …) 없이 그대로 옮긴다. 가명 토큰([PATIENT_n], [MASK_n] 등)도 그대로 둔다.',
    '- 다음 JSON만 반환: {"timeline":[{"time":"","event":"짧은 사실","quote":"원문 인용"}]}',
    '--- 기록 ---',
    chunk.text,
  ].filter(Boolean).join('\n');
}

/** Step A: 순수 임상 추출·추론. 스타일·표현 지시 없이 원문 스팬 근거만 요구한다. */
export function buildStepAPrompt(params: {
  spans: readonly EmrSpan[];
  extractionScope?: 'core_adr_focused' | 'balanced' | 'comprehensive_raw';
  extractionScopeText?: string;
  timeline?: string;
  pageIndexPaths?: string[];
  confirmedAnswers?: string;
  reviewInstruction?: string;
  includeClinicalReasoning?: boolean;
}): string {
  const scope = params.extractionScopeText?.trim() || params.extractionScope || 'balanced';
  const includeReasoning = params.includeClinicalReasoning !== false;
  return [
    '당신은 임상약물감시 추출기다. 원문만 근거로 자유롭게 임상 추론을 수행한다.',
    `추출 범위: ${scope}. 원문에 없는 사실·날짜·수치·용량·약물 역할을 창작하지 않는다.`,
    '[원문 스팬 — 대괄호는 스팬 ID]',
    formatSpanBlock(params.spans, Infinity),
    params.timeline ? `[시각순 사건표 — 참고용, 원문 스팬 대조 필수]\n${params.timeline}` : '',
    ...(params.pageIndexPaths?.length
      ? ['[PageIndex 목차 경로]', ...params.pageIndexPaths.map((line) => `- ${line}`)]
      : []),
    params.confirmedAnswers ? `[사용자 확인 완료]\n${params.confirmedAnswers}` : '',
    params.reviewInstruction?.trim() ? `[사용자 리뷰 지시]\n${params.reviewInstruction.trim()}` : '',
    '[추론 원칙]',
    '- 시간적 선후관계, 중단 후 호전, 재투여, 병용약·비약물 대체원인을 원문 문맥에서 독립적으로 판단한다.',
    '- 부정된 증상, 과거력·가족력, 예정이거나 실제로 쓰지 않은 약은 활성 이상반응·실제 투약으로 올리지 않는다. 같은 문단에 여러 약과 증상이 섞여 있으므로 각각의 문맥으로 판단한다.',
    '- 의심약이나 이상반응이 여러 건이면 각 이상반응과 짝지어진 의심약을 pairEvals: [{"term":"","drug":""}]에 연결한다(단, 무관하거나 미확인인 경우는 생략).',
    '- 약과 이상반응 행마다 evidenceSpans: [{"spanId":"S0001","quote":"원문 인용"}]을 반드시 붙인다.',
    '- MedDRA 표준 용어 후보를 meddraTerms: [{"spanId":"S0001","quote":"원문 스팬 안의 실제 인용","role":"diagnosis|history|indication|adverse_reaction|context","decision":"lookup|defer|context|exclude","queries":["공식 MedDRA LLT 검색어"],"llt":["영문 LLT명"],"targetDrug":"","note":""}]에 담아라.',
    '- 구조화되지 않은 확정 진단·과거력·투여목적·이상반응도 원문에서 찾아라. 부정·가족력·의증·검사 결과는 확정 진단이나 현재 이상반응으로 승격하지 말고 defer/context/exclude로 표시하라. 투여목적은 원문에 명시됐거나 원문의 진단명·처방 맥락과 분명히 맞을 때만 targetDrug로 적고 약물 이름만 보고 추정하지 마라.',
    '- title에는 간결한 보고서 제목을 적고, 원문에서 확인되는 환자명·등록번호·성별/나이·진료과·병동(ward)·주진단(dx, 기저질환/주진단만 넣고 이번 이상반응 제외)·키(height)·체중(weight)·보고일(reportDate)·보고자(reporter)를 patient에 포함한다. 확인되지 않은 값은 빈 문자열로 둔다.',
    '- meddraTerms의 quote는 해당 spanId 스팬 원문에 실제로 있는 문자열을 그대로 복사하고 8자리 숫자 코드는 쓰지 마라. 단순 정상 소견·중복 문맥은 생략하고 실제 조회(lookup)·보류(defer) 후보 위주로 간결하게 담는다.',
    LLT_NAME_RULE,
    REVIEW_DRUG_TABLE_RULES,
    DRUG_LIST_RULE,
    SERIOUSNESS_CRITERIA_RULE,
    KAERS_VALUE_RULE,
    CLEARED_CELLS_RULE,
    includeReasoning
      ? '- 불확실한 내용은 clinicalReasoning과 questions에 남기고 임의로 확정하지 않는다. 다만 EMR·처방·문헌에서 추론 가능한 사항과 평가자 주관 해석 차이는 questions로 묻지 말고, 원문에 객관적 사실이 완전히 빠져 안전성(SAE) 또는 인과성 등급이 결정적으로 달라질 때만 최대 2건으로 남긴다.'
      : '- 불확실한 내용은 임의로 확정하지 않는다. 다만 EMR·처방·문헌에서 추론 가능한 사항과 평가자 주관 해석 차이는 questions로 묻지 말고, 원문에 객관적 사실이 완전히 빠져 안전성(SAE) 또는 인과성 등급이 결정적으로 달라질 때만 최대 2건으로 남긴다.',
    '반드시 아래 JSON 객체 하나만 반환한다:',
    `{"patient":{"name":"","regNo":"","sexAge":"","dept":"","ward":"","dx":"","height":"","weight":"","reportDate":"","reporter":""},"title":"","adrRows":[{"term":"","startDate":"","endDate":"","outcome":"","sae":"","action":"","evidenceSpans":[{"spanId":"S0001","quote":""}]}],${DRUG_LIST_FIELD},"clearedCells":[],"pairEvals":[{"term":"","drug":""}],"meddraTerms":[],${includeReasoning ? '"clinicalReasoning":{"onset":"","dechallenge":"","rechallenge":"","alternatives":"","mar":"","limitations":""},' : ''}"questions":[]}`,
  ].filter(Boolean).join('\n\n');
}

export function buildStepBContext(params: {
  evidence?: readonly LiteratureItem[];
}): string {
  const lines: string[] = ['[Step B — 공식 문헌 선조회 결과(LLM 호출 없음)]'];
  if (params.evidence?.length) {
    lines.push('[공식 문헌 근거]');
    for (const item of params.evidence) {
      if (isLinkOnlyLiteratureItem(item)) {
        lines.push(`- [${item.role}] ${item.drug}: 공식 페이지 링크만 연결됨(허가사항 본문 미추출 — 인용 문구를 추정하지 말 것)${item.url ? ` [${item.url}]` : ''}`);
      } else {
        lines.push(`- [${item.role}] ${item.drug} (${item.sourceLabel}): ${item.quote}${item.url ? ` [${item.url}]` : ''}`);
      }
    }
  } else {
    lines.push('- 선조회된 공식 문헌 근거 없음. PMID/DOI/라벨 문구를 창작하지 않는다.');
  }
  return lines.join('\n');
}

/** Step C: 검증 완료 표·시각순 사건표·공식 문헌·RuleCompiler 출력으로 검토의견만 합성한다. 한 번에 들어가는 원문은 함께 보여 주고, 더 길면 재조회한 구간만 준다. */
export function buildStepCPrompt(params: {
  rows: { adrRows?: unknown[]; suspectRows?: unknown[]; concomRows?: unknown[] };
  patient?: Record<string, string>;
  pairEvals?: readonly { term?: string; drug?: string }[];
  officialContext: string;
  reportConfig: ReportConfig;
  writingSettings?: WritingSettings;
  caseRules?: readonly string[];
  policy?: PolicyMode;
  repullContext?: string;
  /** 표를 만들 때 보낸 원문. 한 번에 보여 줄 길이를 넘으면 넣지 않는다. */
  sourceText?: string;
  timeline?: string;
  clinicalReasoning?: Record<string, unknown>;
  opinionPartsOverride?: string;
  reviewInstruction?: string;
  detailDistill?: boolean;
  /** 요청 시점에 선택된 사용자 참고자료 사본. 단문·분해·대체 경로가 같은 값을 쓴다. */
  userRefs?: readonly UserRefItem[];
}): string {
  const compiled = compileRules({
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
    requestScope: 'review',
  });
  const skipOpinionParts = Boolean(
    compiled.slots.find((slot) => slot.slot === 'opinionSections')?.overridden
    || params.opinionPartsOverride,
  );
  const includeCtcae = resolveEvaluationPromptSettings(params.reportConfig).evalTools.ctcae;
  const refsBlock = buildUserRefsPromptBlock(params.userRefs);
  const reasoningLines = !params.sourceText && params.clinicalReasoning
    ? Object.entries(params.clinicalReasoning)
        .filter(([, value]) => typeof value === 'string' && value.trim())
        .map(([key, value]) => `- ${key}: ${String(value).trim()}`)
    : [];
  return [
    '당신은 ADR 보고서 검토의견 합성기다. 아래 검증된 자료만으로 검토의견을 작성한다.',
    params.timeline ? `[시각순 사건표 — AI가 원문에서 찾은 인용. 빠진 사건이 있을 수 있음]\n${params.timeline}` : '',
    params.sourceText ? `[원문 전체]\n${params.sourceText}` : '',
    `[검증된 표]\n${JSON.stringify(params.rows)}`,
    params.patient && Object.keys(params.patient).length
      ? `[환자·진단 추출 정보 — 원문과 다르면 원문 우선]\n${JSON.stringify(params.patient)}`
      : '',
    params.pairEvals?.length
      ? `[Step A 쌍 연결]\n${params.pairEvals.map((pair) => `- ${String(pair.term ?? '').trim()} ↔ ${String(pair.drug ?? '').trim()}`).join('\n')}`
      : '',
    reasoningLines.length ? `[Step A 임상 근거 메모 — 참고용, 원문·사건표와 다르면 원문 우선]\n${reasoningLines.join('\n')}` : '',
    params.officialContext,
    params.repullContext && !params.sourceText ? `[온디맨드 원문 재조회]\n${params.repullContext}` : '',
    compiled.promptBlock,
    buildEvaluationPromptBlock(params.reportConfig, { skipOpinionParts }),
    params.opinionPartsOverride ? `[검토의견 구성 사용자 지정]\n${params.opinionPartsOverride}` : '',
    params.reviewInstruction?.trim() ? `[사용자 리뷰 지시]\n${params.reviewInstruction.trim()}` : '',
    refsBlock,
    params.detailDistill ? DETAIL_H1_RULES : '',
    '[작성 규칙]',
    params.sourceText
      ? '- 환자 사실은 제공된 원문과 검증 표를 근거로 한다. 사건표가 원문과 다르면 원문을 따른다. 공식 문헌과 [참고자료]는 각 역할 범위에서 활용하되 자료에 없는 인용이나 주장은 만들지 않는다.'
      : '- 환자 사실은 제공된 검증 표·사건표·스팬 근거로만 서술한다. 공식 문헌과 [참고자료]는 각 역할 범위에서 활용하되 자료에 없는 인용이나 주장은 만들지 않는다.',
    '- 표와 어긋나는 등급·중대성·결과를 쓰지 않는다.',
    '- 부정·과거력·예정·미투약을 활성 사실로 서술하지 않는다.',
    '- 검토의견 본문에는 (S0001), [S0001] 같은 내부 원문 스팬 ID를 절대 적지 않는다.',
    '- 검토의견은 활성화된 구성 항목과 사용자 지정 설정에서 요구하는 핵심 임상 근거를 빠뜨리지 않되 중복 서술 없이 간결하게 작성한다.',
    '- 검토의견은 보고서에 그대로 실리는 최종 임상 서술로 쓴다. "표를 유지한다" 같은 내부 검수 문구나 의료진·작성자 실명은 쓰지 않는다(필요하면 "담당의", "의료진"으로 적는다).',
    '- 검증 표와 공식 문헌에 근거해 WHO-UMC 등급을 판단해 who에 적는다.',
    '- 한국형 v2.0 4번은 병용약물 단독 설명 불가 또는 상호작용(+2)/병용약 단독 설명(-3)/정보 부족(0), Naranjo Q5는 단독 대체원인 없음(+2)/단독 유발 가능 상대약·질환(-1)/불명확(0)으로 구분한다. 한국형 총점이 12점 이상이어도 재투여 양성 등 결정적 근거가 없으면 WHO-UMC는 Probable을 유지한다.',
    CAUSALITY_CHECKLIST_RULE,
    CAUSALITY_SCALE_GUIDANCE_RULE,
    includeCtcae ? buildCtcaeEvaluationRule('') : '',
    '- [Step A 쌍 연결]과 검증된 표의 모든 (이상반응, 의심약) 쌍마다 pairs[]를 빠짐없이 작성한다. 쌍 연결이 비어 있으면 표의 이상반응과 의심약 관계를 근거로 연결한다.',
    '- 점검 문항(korItems, naranjoItems)을 먼저 채우고, 그 답에 맞는 등급을 고른 뒤, 마지막에 같은 판단으로 검토의견을 쓴다.',
    `반환 형식(이 순서대로): {"pairs":[{"term":"이상반응","drug":"의심약",${EXPOSURE_FIELD},${includeCtcae ? '"ctcae":"CTCAE G1~G5 또는 빈 문자열",' : ''}"korItems":[{"label":"1. 시간적 선후관계","state":"ok|no|na","score":3,"note":"한 줄 근거"}],"naranjoItems":[{"label":"1. 기존 보고 여부","state":"ok|no|na","score":1,"note":"한 줄 근거"}],"who":"아래 who와 같은 형식의 등급"}],"who":"Certain (확실함)|Probable (상당히 확실함)|Possible (가능함)|Unlikely (가능성 적음)|Conditional (평가곤란)|Unassessable (평가불가) 중 하나를 그대로"${includeCtcae ? ',"ctcae":"CTCAE G1~G5 또는 빈 문자열","ctcaeReason":"항목명과 객관적 판정 근거"' : ''}${params.detailDistill ? ',"detail":"H.1 6요소로 정리한 상세내용"' : ''},"opinion":"검토의견"}`,
  ].filter(Boolean).join('\n\n');
}
