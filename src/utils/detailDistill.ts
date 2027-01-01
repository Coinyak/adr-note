import type { AdrCase } from '../types/adr';
import { parseOutpatientVisits } from './emrExtract';
import { isPlaceholderText } from './casePlaceholder';
import { meddraEvidenceContextCurrent } from '../domain/meddraEvidence';

export type DetailSource = 'raw_emr' | 'user_prose';

export type DetailH1ElementId =
  | 'background'
  | 'exposure'
  | 'onset'
  | 'action'
  | 'outcome'
  | 'alternative';

export interface DetailH1CoverageItem {
  id: DetailH1ElementId;
  label: string;
  present: boolean;
  hint: string;
}

export const DETAIL_H1_ELEMENTS: ReadonlyArray<{ id: DetailH1ElementId; label: string; hint: string }> = [
  { id: 'background', label: '핵심 배경', hint: '연령·성별·기저질환·기저치' },
  { id: 'exposure', label: '의심약 투여력', hint: '약물명·용량·용법·투여 기간' },
  { id: 'onset', label: '발현 시점·증상·객관 수치', hint: '발현일·증상·검사 수치 추이' },
  { id: 'action', label: '약물 조치·대증치료', hint: '투여 중단·감량·대증 처치' },
  { id: 'outcome', label: '중단 후 경과·회복·재투여', hint: '경과·회복 여부·재투여 결과' },
  { id: 'alternative', label: '감별 요인', hint: '병용약·비약물 요인' },
];

/** ICH E2B(R3) H.1 6요소 상세내용 정리 지시. 메타 주석·해설·헤딩·스팬 ID를 금지한다. */
export const DETAIL_H1_RULES = [
  '[상세내용 H.1 정리 규칙 — ICH E2B(R3) H.1 6요소]',
  '- 상세내용은 다음 6요소를 바탕으로 순수 임상 한국어 서술로 간결하게 정리한다.',
  '  ① 핵심 배경: 연령·성별·기저질환·관련 기저치',
  '  ② 의심약 투여력: 약물명·용량·용법·투여 기간',
  '  ③ 발현 시점·증상·객관 수치 추이: 발현일·증상·검사 수치 변화',
  '  ④ 약물 조치·대증치료: 투여 중단·감량·대증 처치',
  '  ⑤ 중단 후 경과·회복·재투여: 경과·회복 여부·재투여 결과',
  '  ⑥ 감별 병용약·비약물 요인: 병용약·기저질환·비약물 원인',
  '- 시간순·발췌·검사표·줄글 등 사용자 설정 서식을 존중하고 고정 문단 수, 무관 검사값 전체 나열, 항목별 "정보 없음" 반복을 피한다.',
  '- 요약에서 생략한 사실을 부재로 단정하지 않고, 기록 간 상충은 각 출처와 함께 남긴다.',
  '- AI 해설, 마크다운 헤딩, 내부 스팬 ID(예: (S0001)), 내부 문맥 표식([negated] 등)은 쓰지 않는다.',
  '- 불확실·확인 필요·추정·부정·과거·계획·조건은 자연어로 보존하고 확정 사실로 바꾸지 않는다.',
  '- 원문에 없는 사실·날짜·수치·용량을 창작하지 않는다. [PATIENT_1], [REG_1] 같은 가명 토큰은 그대로 보존한다.',
  '- 담당의·작성자 등 의료진 실명은 쓰지 않고 필요하면 "담당의", "의료진"으로 적는다.',
  '- 번호나 소제목 없이 자연스러운 임상 문단으로 쓴다.',
].join('\n');

export function buildDetailDistillPromptBlock(): string {
  return [
    DETAIL_H1_RULES,
    '- 이번 응답의 `adr-update` JSON에 `detail` 필드를 포함해 상세내용을 위 H.1 6요소로 정리한다.',
  ].join('\n');
}

export function buildDetailDistillFieldExample(detailDistill: boolean): string {
  return detailDistill ? '  "detail": "정리된 상세내용",\n' : '';
}

const STRONG_EMR_LINE_PATTERNS: RegExp[] = [
  /^(?:외래\s*경과|응급실\s*진료기록|입원기록|퇴원요약|경과기록|진료기록)\b/,
  /^(?:S|O|A|P)\]\s*/,
  /(?:작성과|작성자|작성일자)\s*[:：]/,
];

const RAW_CHART_ARTIFACT_PATTERNS: RegExp[] = [
  /^\s*\(\d+\)\s*.+?(?:mg|mcg|mL|정|캡슐|PO|IV|IM|SC)\b/i,
  /^(?:정규\s*오더|추가\s*오더)\b/,
  /^(?:작성자|작성일자)\b/,
  /^(?:음주|흡연)\s*\(\s*\)\s*$/,
];

function hasStrongEmrSignal(line: string): boolean {
  return STRONG_EMR_LINE_PATTERNS.some((pattern) => pattern.test(line));
}

function hasRawChartArtifact(line: string): boolean {
  return RAW_CHART_ARTIFACT_PATTERNS.some((pattern) => pattern.test(line));
}

function countRawEmrSignals(detail: string): { visits: number; strong: number; artifact: number } {
  const trimmed = (detail || '').replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return { visits: 0, strong: 0, artifact: 0 };
  const visits = parseOutpatientVisits(trimmed).length;
  const lines = trimmed.split('\n').map((line) => line.trim()).filter(Boolean);
  let strong = 0;
  let artifact = 0;
  for (const line of lines) {
    if (hasStrongEmrSignal(line)) strong += 1;
    else if (hasRawChartArtifact(line)) artifact += 1;
  }
  return { visits, strong, artifact };
}

function normalizeDetailWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** AI 요약·정리본·초안이 적용된 뒤에는 rawEmr를 불변 원본으로 잠근다. */
export function isRawEmrLocked(caseItem: Pick<AdrCase, 'rawEmr' | 'detail' | 'rawEmrLocked'>): boolean {
  return Boolean(caseItem.rawEmrLocked)
    || (caseItem.rawEmr.trim() !== '' && caseItem.rawEmr !== caseItem.detail);
}

/** 원시 EMR/경과기록과 사용자가 직접 쓴 서술문을 0-LLM 결정론적으로 구분한다. */
export function classifyDetailSource(curCase: Pick<AdrCase, 'detail' | 'rawEmr'>): DetailSource {
  const { visits, strong, artifact } = countRawEmrSignals(curCase.detail);
  if (visits > 0 || strong >= 1 || artifact >= 2) return 'raw_emr';
  // 날짜·시각, 검사표, 약어만으로는 약사의 시간순/발췌 작성을 원시 EMR로 단정하지 않는다.
  return 'user_prose';
}

const META_HEADING_LINE_PATTERN = /^\s*#+\s*(?:H\.1\s*)?(?:요약|상세내용|임상\s*경과(?:\s*요약)?|경과\s*요약|배경|결론)\s*$/;
const LINE_META_PREFIX_PATTERN = /^\s*(?:\*\*(?:요약|상세내용|임상\s*경과(?:\s*요약)?|근거)\s*[:：]?\*\*\s*[:：]?|(?:요약|상세내용|임상\s*경과(?:\s*요약)?|근거)\s*[:：])\s*/;
const ESTIMATE_PREFIX_PATTERN = /^\s*(?:\*\*\s*추정\s*[:：]?\s*\*\*\s*[:：]?|추정\s*[:：])\s*/;
const ADMIN_META_NOTE_PATTERN =
  /^(?:정확한\s*(?:시각|시간|날짜|발현일|투여일)|발현(?:일|시각|시간)|투여(?:일|시각|시간)|차트\s*확인|추가\s*(?:차트\s*)?확인(?:\s*필요)?|기록\s*확인|원문\s*확인|재확인(?:\s*필요)?)$/;
const PAREN_META_LABEL_PATTERN = /\(\s*(근거|추정|확인\s*필요|참고)\s*[:：]\s*([^)]+?)\s*\)/gi;
const BRACKET_META_LABEL_PATTERN = /\[\s*(근거|추정|확인\s*필요|참고)\s*[:：]\s*((?:\[[^\]]+\]|[^[\]])+?)\s*\]/gi;
const META_BRACKET_PATTERN = /\[\s*(negated|historical|ordered_only|uncertain|추정|확인\s*필요)\s*\]/gi;
const SPAN_MARKER_PATTERN = /[(\[]\s*S\d{3,6}(?:\s*[,·/]\s*S\d{3,6})*\s*[)\]]/g;

const CONTEXT_QUALIFIER: Record<string, string> = {
  negated: '부정',
  historical: '과거력',
  ordered_only: '처방만 확인됨',
  uncertain: '불확실',
  '확인 필요': '확인 필요',
  추정: '추정',
};

const NEGATED_ENDING_RE = /(?:없(?:음|다|었음|었다|습니다)|않(?:음|다|았음|았다|습니다)|아님|아니다|부인(?:함|하였음|하였다)?|음성)\s*$/;

/** 내부 문맥 표식은 한국어 상태 표기로 바꿔 부정·과거·불확실 의미가 사라지지 않게 한다. */
function contextQualifier(_match: string, marker: string, offset: number, source: string): string {
  const normalized = marker.replace(/\s+/g, ' ').trim();
  // '오심 없음 (부정)'처럼 이중 부정으로 읽히지 않게, 이미 부정 서술어로 끝난 문장에는 겹쳐 쓰지 않는다.
  if (normalized.toLowerCase() === 'negated' && NEGATED_ENDING_RE.test(source.slice(0, offset))) return '';
  const label = CONTEXT_QUALIFIER[normalized] ?? CONTEXT_QUALIFIER[normalized.toLowerCase()] ?? normalized;
  return `(${label})`;
}

function cleanLabeledMetaWrapper(_match: string, label: string, inner: string): string {
  const normalizedLabel = label.replace(/\s+/g, ' ').trim();
  const trimmed = inner.trim();
  if (/^(?:확인\s*필요|참고)$/.test(normalizedLabel) && ADMIN_META_NOTE_PATTERN.test(trimmed)) {
    return '';
  }
  // 추정·확인 필요는 임상적 불확실성을 바꾸므로 라벨을 함께 남기고, 근거·참고는 알맹이만 남긴다.
  if (/^(?:추정|확인\s*필요)$/.test(normalizedLabel)) {
    return `(${normalizedLabel}: ${trimmed})`;
  }
  return `(${trimmed})`;
}

/**
 * 상세내용에서 내부 식별자·서식 표식만 제거하고, 임상 괄호·가명 토큰과
 * 불확실성·부정·과거·추정 의미는 자연어나 명시적 상태로 보존한다.
 * `[negated]`·`[historical]`·`[uncertain]` 표식은 한국어 상태 표기로 바꾼다.
 */
export function sanitizeClinicalDetail(text: string): string {
  if (!text) return '';
  const cleanedLines: string[] = [];
  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (META_HEADING_LINE_PATTERN.test(rawLine)) continue;
    // ※ 표시는 내부 표식일 뿐 문장의 사실(예: 미복용)은 그대로 남긴다.
    let line = rawLine.replace(/^\s*※\s*/, '');
    if (!line.trim()) continue;
    line = line.replace(/^\s*#+\s+/, '');
    const estimatePrefix = line.match(ESTIMATE_PREFIX_PATTERN);
    if (estimatePrefix) {
      const rest = line.slice(estimatePrefix[0].length).trim();
      line = rest ? `${rest} (추정)` : '추정';
    } else {
      line = line.replace(LINE_META_PREFIX_PATTERN, '');
    }
    line = line.replace(SPAN_MARKER_PATTERN, '');
    line = line.replace(PAREN_META_LABEL_PATTERN, cleanLabeledMetaWrapper);
    line = line.replace(BRACKET_META_LABEL_PATTERN, cleanLabeledMetaWrapper);
    line = line.replace(META_BRACKET_PATTERN, contextQualifier);
    line = line.replace(/\bH\.1\s*[:.]?\s*/g, '');
    line = line.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.;:!?])/g, '$1').trim();
    if (line) cleanedLines.push(line);
  }
  return cleanedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

type CoverageRows = Partial<Pick<AdrCase, 'adrRows' | 'suspectRows' | 'concomRows'>>;

function baseDrugName(drug: string): string {
  return drug.split(/[(\s]/)[0]?.trim() || drug.trim();
}

function rowNames(rows: CoverageRows, key: 'adrRows' | 'suspectRows' | 'concomRows', field: 'term' | 'drug'): string[] {
  const list = (rows[key] ?? []) as unknown as Array<Record<string, unknown>>;
  return list
    .map((row) => String(row[field] ?? '').trim())
    .filter((name) => name && !isPlaceholderText(name));
}

/** 상세내용이 ICH E2B(R3) H.1 6요소를 담고 있는지 0-LLM으로 점검한다. */
export function auditDetailH1Coverage(detail: string, rows?: CoverageRows): DetailH1CoverageItem[] {
  const text = (detail || '').trim();
  const suspectNames = rowNames(rows ?? {}, 'suspectRows', 'drug');
  const adrNames = rowNames(rows ?? {}, 'adrRows', 'term');
  const concomNames = rowNames(rows ?? {}, 'concomRows', 'drug');

  const hasBackground = /\d{1,3}\s*세|남성|여성|남자|여자|기저\s*질환|고혈압|당뇨|병력|기저치|과거력/.test(text);
  const hasExposure =
    suspectNames.some((name) => text.includes(baseDrugName(name)) || text.includes(name))
    || /(?:복용|투여|처방)(?:력|을|를|한|한\s*후| 중| 시작|력은)?[^.\n]{0,30}(?:\d|mg|정|캡슐|mL|일)/i.test(text)
    || /(?:\d+(?:\.\d+)?\s*(?:mg|mcg|g|mL|정|캡슐))[^.\n]{0,30}(?:복용|투여|처방)/i.test(text);
  const hasNumericOrLab = /\d+(?:\.\d+)?\s*(?:mg\/dL|mg\/L|U\/L|IU\/L|mmHg|°C|℃|%|\/\s*µ?L|\/\s*uL|mL\/min|bpm|회\/분)/i.test(text);
  const hasSymptom = adrNames.some((name) => text.includes(name))
    || /발진|발열|오심|구토|설사|어지|두통|통증|호흡|부종|두드러기|가려움|간수치|AST|ALT|Cr|eGFR|WBC|ANC|Hb|PLT|체온|혈압/.test(text);
  const hasDate = /\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}월\s*\d{1,2}일|\d{1,2}\/\d{1,2}/.test(text);
  const hasOnset =
    (hasSymptom && hasNumericOrLab)
    || (hasDate && hasSymptom && /발현|발생|시작|호소|내원|투여\s*후|복용\s*후/.test(text))
    || (hasDate && /발현|발생/.test(text) && hasSymptom);
  const hasAction = /중단|중지|감량|감소|증량|대증|처치|치료|수액|항히스타민|스테로이드|해열제|진통제|약물\s*조치/.test(text);
  const hasOutcome = /호전|회복|완화|소실|정상화|지속|악화|재투여|재발|경과/.test(text);
  const hasAlternative = /병용|동시\s*투여|대체\s*원인|감별|다른\s*원인|비약물|기저질환|감염|수술|음주|함께\s*복용/.test(text)
    || concomNames.some((name) => text.includes(baseDrugName(name)) || text.includes(name));

  const presence: Record<DetailH1ElementId, boolean> = {
    background: hasBackground,
    exposure: hasExposure,
    onset: hasOnset,
    action: hasAction,
    outcome: hasOutcome,
    alternative: hasAlternative,
  };
  return DETAIL_H1_ELEMENTS.map((element) => ({
    id: element.id,
    label: element.label,
    hint: element.hint,
    present: presence[element.id],
  }));
}

type DetailProtectionCase = Pick<
  AdrCase,
  'detail' | 'rawEmr' | 'rawEmrLocked' | 'originalDetail' | 'reviewedAt' | 'detailDistilledOnce' | 'fixes'
>;

function hasProtectedDetailHistory(curCase: DetailProtectionCase): boolean {
  if (curCase.reviewedAt || curCase.detailDistilledOnce) return true;
  if (!curCase.detail.trim()) return true;
  if (isRawEmrLocked(curCase)) return true;
  if (curCase.originalDetail?.trim() && curCase.originalDetail.trim() !== curCase.detail.trim()) return true;
  return Boolean(curCase.fixes?.some((fx) => fx.applied));
}

/**
 * 최초 1회 자동 교체를 허용할 수 있는 명백한 미정리 원시 EMR인지 판정한다.
 * 서술문에 작성일자·작성과 같은 단일 헤더 한 줄만 붙은 경우는 자동 교체하지 않는다.
 */
export function canAutoReplaceDetail(curCase: DetailProtectionCase): boolean {
  if (hasProtectedDetailHistory(curCase)) return false;
  const { visits, strong, artifact } = countRawEmrSignals(curCase.detail);
  return visits > 0 || strong + artifact >= 2;
}

/**
 * 최초 리뷰에서만, 아직 정리하지 않았고 사용자 초안/편집 출처가 없는 원시 EMR에 대해 상세내용 자동 정리를 시도한다.
 * 다시 리뷰(reviewedAt 존재), 원문 잠금·초안 적용본, 사용자 서술문은 절대 덮어쓰지 않는다.
 */
export function needsDetailDistill(curCase: DetailProtectionCase): boolean {
  return canAutoReplaceDetail(curCase);
}

export type DetailDistillDecision =
  | { mode: 'auto_replace'; detail: string }
  | { mode: 'propose_only'; detail: string }
  | { mode: 'preserve'; detail: '' };

/**
 * 초안 생성 필요 여부와 자동 교체/제안 권한을 한 곳에서 결정한다.
 * 제안 생성과 최종 본문 반영이 같은 결과를 재사용하며, 중복 제안과 보호 본문 덮어쓰기를 막는다.
 */
export function decideDetailDistillAction(
  sourceCase: DetailProtectionCase & Pick<AdrCase, 'pendingProposals'>,
  aiDetail: string,
): DetailDistillDecision {
  const sanitized = sanitizeClinicalDetail(aiDetail);
  const normalizedCandidate = normalizeDetailWhitespace(sanitized);
  if (!normalizedCandidate || normalizedCandidate === normalizeDetailWhitespace(sourceCase.detail)) {
    return { mode: 'preserve', detail: '' };
  }
  if (canAutoReplaceDetail(sourceCase)) {
    return { mode: 'auto_replace', detail: sanitized };
  }
  const alreadySeen = (sourceCase.pendingProposals ?? []).some((proposal) => (
    proposal.kind === 'detail'
    && normalizeDetailWhitespace(String(proposal.payload?.revisedDetail ?? '')) === normalizedCandidate
  ));
  return alreadySeen
    ? { mode: 'preserve', detail: '' }
    : { mode: 'propose_only', detail: sanitized };
}

/** 자동 반영 가능한 정리본을 반환한다. 조건을 하나라도 벗어나면 빈 문자열. */
export function resolveAutoDistilledDetail(curCase: AdrCase, aiDetail: string): string {
  const decision = decideDetailDistillAction(curCase, aiDetail);
  return decision.mode === 'auto_replace' ? decision.detail : '';
}

/** 원시 EMR/정리본·제안 적용 시 불변 원문 잠금과 1회 정리 표식을 함께 남긴다. */
export function applyProtectedDetail(
  next: AdrCase,
  previous: Pick<AdrCase, 'detail' | 'rawEmr' | 'originalDetail'>,
  nextDetail: string,
): AdrCase {
  const preservedRawEmr = previous.rawEmr.trim() ? previous.rawEmr : previous.detail;
  return {
    ...next,
    rawEmr: preservedRawEmr,
    ...(preservedRawEmr.trim() ? { rawEmrLocked: true } : {}),
    originalDetail: previous.originalDetail ?? previous.detail,
    detail: nextDetail,
    detailDistilledOnce: true,
    customDetailEdited: true,
    isBlank: false,
    fixes: next.fixes.filter((fx) => fx.applied || fx.dictAdded || Boolean(fx.orig && nextDetail.includes(fx.orig))),
  };
}

/** 원문 잠금과 최초 1회 표식을 함께 남기며 정리된 상세내용을 반영한다. */
export function withDistilledDetail(next: AdrCase, previous: AdrCase, sanitizedDetail: string): AdrCase {
  if (!sanitizedDetail) return next;
  const base = applyProtectedDetail(next, previous, sanitizedDetail);
  const nextRawEmr = base.rawEmr;
  const nextOriginalDetail = base.originalDetail;
  const meddraReviewTerms = next.meddraReviewTerms?.map((term) => {
    if (term.sourceLabel !== '상세내용') return term;
    const evidence = term.sourceContext || term.original;
    if (!evidence || meddraEvidenceContextCurrent([sanitizedDetail], evidence)) return term;
    if (nextRawEmr && meddraEvidenceContextCurrent([nextRawEmr], evidence)) {
      return { ...term, sourceLabel: '원시 EMR' };
    }
    if (nextOriginalDetail && meddraEvidenceContextCurrent([nextOriginalDetail], evidence)) {
      return { ...term, sourceLabel: '원본 본문' };
    }
    return term;
  });
  return {
    ...base,
    ...(meddraReviewTerms ? { meddraReviewTerms } : {}),
  };
}
