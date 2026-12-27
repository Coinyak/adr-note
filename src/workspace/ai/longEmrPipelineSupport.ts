import type { AdrCase, AdrRow, CausalityChecklistItem, ConcomRow, EditQuestionItem, PairEval, PolicyMode, ReportConfig, SuspectRow } from '../../types/adr';
import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { EmrIndexDocument, EmrPageIndexNode, EmrSpan, EmrSpanAnnotation, EmrSpanPool } from '../../types/emrIndex';
import { createBlankCase } from '../../data/seedCases';
import {
  hasLockedKorSpecificTestPositive,
  isSinglePairCase,
} from '../../domain/causalityScoring';
import { UNKNOWN_FACT_SOURCES, type ClinicalFactSources } from '../../domain/clinicalFactAuthority';
import { drugNameMatches, normalizePairPart, resolveRepresentativePairFacts, strengthsCompatible } from '../pairEvaluation';
import { deriveCaseFactsWithSources, EMPTY_AUTHORITATIVE_FACTS } from '../scopedFactAuthority';
import { normalizeModelText, readRowCells, parseChecklistItems, repairJsonStrings } from '../../utils/adrResponseParser';
import { parseClearedCells, type ClearedCell } from '../../utils/clearedCells';
import { evaluateFactsLocalFallback } from '../../domain/evalChecklist';
import { rowHasAnySpanRef, rowHasSpanQuote, rowSpanSignature } from '../../domain/verification/spanGuard';
import type { RowWithSpans } from '../../domain/verification/types';
import {
  verifyFullTemporalGuard,
  verifyNumericFormulationGuard,
  verifySpanConTextGuard,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';
import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';
import { splitClock } from './eventTimeline';
import { buildPatientMeasureGrounding, validatePatientNumericFields, type ConfirmedCase } from '../../domain/verification/numericEvidence';

export interface StepAClinicalReasoning {
  onset?: string;
  dechallenge?: string;
  rechallenge?: string;
  alternatives?: string;
  mar?: string;
  limitations?: string;
  [key: string]: unknown;
}

export interface StepAPairLink {
  term: string;
  drug: string;
  who?: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
}

export interface StepAExtraction {
  patient?: Record<string, string>;
  adrRows: AdrRow[];
  suspectRows: SuspectRow[];
  concomRows: ConcomRow[];
  clearedCells?: ClearedCell[];
  pairEvals?: StepAPairLink[];
  meddraTerms?: unknown[];
  clinicalReasoning?: StepAClinicalReasoning;
  questions?: unknown[];
}

export interface PipelineRuleEval {
  who: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
  emrBox?: string;
  dataSufficiency?: string;
}

/** Step C가 검토의견과 함께 반환하는 쌍별 AI 인과성·체크리스트. */
export interface StepCAiPair {
  term: string;
  drug: string;
  who?: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
}

export interface StepCReply {
  opinion: string;
  detail: string;
  aiWho: string;
  aiPairs: StepCAiPair[];
}


export function extractJsonFromReply<T = Record<string, unknown>>(reply: string): T | null {
  const text = (reply || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json|adr-update)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], text].filter((value): value is string => Boolean(value)).flatMap((value) => [value, repairJsonStrings(value)]);
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      // 중괄호 균형 스캔으로 코드 펜스 누락 응답도 복구한다.
      const start = trimmed.indexOf('{');
      if (start < 0) continue;
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let i = start; i < trimmed.length; i += 1) {
        const ch = trimmed[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(trimmed.slice(start, i + 1)) as T;
            } catch {
              break;
            }
          }
        }
      }
    }
  }
  return null;
}

function asRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? value.filter((item): item is T => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];
}

/** V1 치명 오류가 확인된 표 행만 제거한다(동일 스냅샷·재실행 모두 멱등, 인용 누락 행·모호한 동명 정상행 보존). */
export function dropV1BlockedRows(
  rows: StepAExtraction,
  violations: readonly VerificationViolation[],
): StepAExtraction {
  const errors = violations.filter((item) => item.code === 'V1' && item.severity === 'error');
  if (errors.length === 0) return rows;
  const filterTable = <T extends object>(
    tableRows: T[],
    kind: 'adr' | 'suspect' | 'concom',
    keyField: 'term' | 'drug',
  ): T[] => {
    const keyCounts = new Map<string, number>();
    for (const row of tableRows) {
      const key = String((row as Record<string, unknown>)[keyField] ?? '').trim();
      if (key) keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    }
    return tableRows.filter((row, idx) => {
      const key = String((row as Record<string, unknown>)[keyField] ?? '').trim();
      if (!key) return true;
      const candidate = row as RowWithSpans;
      const hasRefs = rowHasAnySpanRef(candidate);
      const signature = rowSpanSignature(candidate);
      const isAmbiguousKey = (keyCounts.get(key) ?? 0) > 1;
      return !errors.some((item) => {
        const details = item.details ?? {};
        const errKind = typeof details.kind === 'string' ? details.kind : '';
        if (errKind && errKind !== kind) return false;
        const errKey = String(details.rowKey ?? item.rowKey ?? '').trim();
        if (errKey !== key) return false;
        const errSig = typeof details.rowSignature === 'string' ? details.rowSignature : '';
        if (errSig) return hasRefs && signature === errSig;
        const quote = typeof details.quote === 'string' ? details.quote.trim() : '';
        if (!hasRefs) {
          // 인용 누락만 있는 행은 경고 대상이지 삭제 대상이 아니다(완전히 무근거 구조화 지목일 때만 제거).
          return !item.spanId && !quote && errKind === kind && details.rowIndex === idx;
        }
        if (quote) {
          if (!rowHasSpanQuote(candidate, item.spanId ?? '', quote)) return false;
          if (!isAmbiguousKey) return true;
          return typeof details.rowIndex === 'number' && errKind === kind && details.rowIndex === idx;
        }
        if (!item.spanId) {
          return !isAmbiguousKey || (typeof details.rowIndex === 'number' && errKind === kind && details.rowIndex === idx);
        }
        if (!rowHasSpanQuote(candidate, item.spanId, '')) return false;
        if (!isAmbiguousKey) return true;
        return typeof details.rowIndex === 'number' && errKind === kind && details.rowIndex === idx;
      });
    });
  };
  return {
    ...rows,
    adrRows: filterTable(rows.adrRows, 'adr', 'term'),
    suspectRows: filterTable(rows.suspectRows, 'suspect', 'drug'),
    concomRows: filterTable(rows.concomRows, 'concom', 'drug'),
  };
}

const ADR_BLANK = { term: '', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' };
const DRUG_BLANK = { drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '' };
/** AI가 빠뜨리거나 글자가 아닌 형식으로 보낸 칸은 빈칸으로 둔다. 칸 하나 때문에 리뷰 전체가 멈추지 않게 한다. */
const fillRow = <T extends object>(row: T, blank: Omit<T, 'evidenceSpans'>): T => {
  const cells = readRowCells(row);
  return { ...cells, ...Object.fromEntries(Object.keys(blank).map((key) => [key, typeof cells[key] === 'string' ? cells[key] : ''])) } as T;
};

export function normalizeStepAExtraction(parsed: Record<string, unknown> | null, spans: readonly EmrSpan[] = []): StepAExtraction {
  const source = parsed ?? {};
  const extraction: StepAExtraction = {
    patient: source.patient && typeof source.patient === 'object' ? source.patient as Record<string, string> : undefined,
    adrRows: alignEvidenceRefs(asRows<AdrRow>(source.adrRows).map((row) => splitClock(fillRow(row, ADR_BLANK), 'timeNote')), spans),
    suspectRows: alignEvidenceRefs(asRows<SuspectRow>(source.suspectRows).map((row) => splitClock(fillRow(row, { ...DRUG_BLANK, rechallenge: '', lot: '' }), 'startTime')), spans),
    concomRows: alignEvidenceRefs(asRows<ConcomRow>(source.concomRows).map((row) => splitClock(fillRow(row, { ...DRUG_BLANK, note: '' }), 'startTime')), spans),
    pairEvals: asRows<StepAPairLink>(source.pairEvals),
    clinicalReasoning: source.clinicalReasoning && typeof source.clinicalReasoning === 'object'
      ? source.clinicalReasoning as StepAClinicalReasoning
      : undefined,
    questions: Array.isArray(source.questions) ? source.questions : [],
  };
  if (Array.isArray(source.meddraTerms)) extraction.meddraTerms = source.meddraTerms;
  if (Array.isArray(source.clearedCells)) extraction.clearedCells = parseClearedCells(source.clearedCells);
  return extraction;
}

export function pageIndexPaths(nodes: readonly EmrPageIndexNode[], spans: readonly EmrSpan[]): string[] {
  const sentIds = new Set(spans.map((span) => span.spanId));
  const isSent = (node: EmrPageIndexNode) => sentIds.has(node.spanId);
  const paths: string[] = [];
  for (const doc of nodes) {
    const docTitle = `${doc.spanId} ${isSent(doc) ? doc.title : ''}`.trim();
    if (doc.children.length === 0 && isSent(doc)) paths.push(docTitle);
    for (const section of doc.children) {
      const leaves = section.children.filter(isSent);
      const titled = isSent(section) ? section : leaves[0];
      if (!titled) continue;
      paths.push(`${docTitle} > ${titled.title}`);
      for (const leaf of leaves.slice(0, 12)) {
        paths.push(`${docTitle} > ${titled.title} > ${leaf.spanId} ${leaf.title}`);
      }
    }
  }
  return paths.slice(0, 80);
}

export function spansForExtraction(
  doc: EmrIndexDocument,
  spans: readonly EmrSpan[],
  annotations: readonly EmrSpanAnnotation[],
): { spans: EmrSpan[]; annotations: EmrSpanAnnotation[] } {
  const poolBySpan = new Map<string, EmrSpanPool>(doc.curation.map((item) => [item.spanId, item.pool]));
  const chosen = spans.filter((span) => poolBySpan.get(span.spanId) !== 'folded');
  const chosenIds = new Set(chosen.map((span) => span.spanId));
  return {
    spans: chosen,
    annotations: annotations.filter((item) => chosenIds.has(item.spanId)), // includes doc annotations
  };
}

export function verifyExtractionStage(
  rows: StepAExtraction,
  spans: readonly EmrSpan[],
  annotations: readonly EmrSpanAnnotation[],
  rawText: string,
  confirmed?: ConfirmedCase,
): { results: VerificationResult[]; violations: VerificationViolation[] } {
  const adrRows = rows.adrRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['adrRows'];
  const suspectRows = rows.suspectRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['suspectRows'];
  const concomRows = rows.concomRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['concomRows'];
  const v1 = verifySpanConTextGuard({ adrRows, suspectRows, concomRows, spans, annotations });
  const v2 = verifyFullTemporalGuard({ adrRows, suspectRows, concomRows });
  const v3 = verifyNumericFormulationGuard({
    rawText,
    confirmed,
    spans,
    adrRows,
    suspectRows,
    concomRows,
  });
  const results: VerificationResult[] = [v1, v2, v3];
  const violations = results.flatMap((result) => result.violations);
  return { results, violations };
}

export function buildFactsFromRows(
  rawEmr: string,
  rows: StepAExtraction,
  reportConfig: ReportConfig,
  policy: PolicyMode = 'clinical',
  editQuestionItems?: readonly EditQuestionItem[],
): {
  caseLike: AdrCase;
  facts: ClinicalFactsPayload;
  authoritativeFacts: ClinicalFactsPayload;
  sources: ClinicalFactSources;
  ruleEval: PipelineRuleEval;
} {
  const base = createBlankCase();
  const merged: AdrCase = {
    ...base,
    isBlank: false,
    rawEmr,
    detail: rawEmr,
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
    ...(editQuestionItems ? { editQuestionItems: [...editQuestionItems] } : {}),
  };
  const bundle = deriveCaseFactsWithSources(merged);
  const facts = bundle?.facts ?? { ...EMPTY_AUTHORITATIVE_FACTS, temporalState: 'missing_unverifiable' as const };
  const authoritativeFacts = bundle?.authoritativeFacts ?? EMPTY_AUTHORITATIVE_FACTS;
  const sources: ClinicalFactSources = bundle?.sources ?? UNKNOWN_FACT_SOURCES;
  const evaluated = evaluateFactsLocalFallback(facts, policy, merged);
  void reportConfig;
  return {
    caseLike: merged,
    facts,
    authoritativeFacts,
    sources,
    ruleEval: {
      who: evaluated.who,
      kor: evaluated.kor,
      naranjo: evaluated.naranjo,
      ctcae: evaluated.ctcae,
      emrBox: evaluated.emrBox,
      dataSufficiency: evaluated.dataSufficiency,
    },
  };
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? normalizeModelText(value.trim()) : '';
}

function parseStepCPairs(raw: unknown): StepCAiPair[] {
  if (!Array.isArray(raw)) return [];
  const pairs: StepCAiPair[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const term = trimmedText(item.term) || trimmedText(item.reaction) || trimmedText(item.adr);
    const drug = trimmedText(item.drug) || trimmedText(item.suspect);
    if (!term || !drug) continue;
    const pair: StepCAiPair = { term, drug };
    const who = trimmedText(item.who);
    const kor = trimmedText(item.kor);
    const naranjo = trimmedText(item.naranjo);
    const ctcae = trimmedText(item.ctcae);
    const korItems = parseChecklistItems(item.korItems);
    const naranjoItems = parseChecklistItems(item.naranjoItems);
    if (who) pair.who = who;
    if (kor) pair.kor = kor;
    if (naranjo) pair.naranjo = naranjo;
    if (ctcae) pair.ctcae = ctcae;
    if (korItems) pair.korItems = korItems;
    if (naranjoItems) pair.naranjoItems = naranjoItems;
    pairs.push(pair);
  }
  return pairs;
}

export function stripInternalSpanMarkers(text: string): string {
  return text
    .replace(/\s*[(\[]\s*S\d{3,6}(?:\s*[,·/]\s*S\d{3,6})*\s*[)\]]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
}

function stepCPairKey(pair: Pick<StepCAiPair, 'term' | 'drug'>): string {
  return `${normalizePairPart(pair.term)}::${normalizePairPart(pair.drug)}`;
}

/** 부분 수리 응답도 정규화된 (term, drug) 키로 기존 쌍·생략 필드를 보존하며 병합한다. */
function mergeStepCPairs(
  previousPairs: readonly StepCAiPair[],
  aiPairs: readonly StepCAiPair[],
): StepCAiPair[] {
  if (aiPairs.length === 0) return [...previousPairs];
  const merged = new Map<string, StepCAiPair>();
  for (const pair of previousPairs) merged.set(stepCPairKey(pair), { ...pair });
  for (const pair of aiPairs) {
    const key = stepCPairKey(pair);
    const previous = merged.get(key);
    if (previous) {
      merged.set(key, { ...previous, ...pair });
      continue;
    }
    const termKey = normalizePairPart(pair.term);
    const matches = previousPairs.filter((prev) =>
      normalizePairPart(prev.term) === termKey
      && strengthsCompatible(prev.drug, pair.drug)
      && (drugNameMatches(prev.drug, pair.drug) || drugNameMatches(pair.drug, prev.drug)));
    if (matches.length === 1) {
      const targetKey = stepCPairKey(matches[0]);
      const existing = merged.get(targetKey);
      if (existing) {
        merged.set(targetKey, { ...existing, ...pair, term: existing.term, drug: existing.drug });
        continue;
      }
    }
    merged.set(key, { ...pair });
  }
  return Array.from(merged.values());
}

/** Step C 응답에서 검토의견·상세내용·AI WHO 등급·쌍별 체크리스트를 파싱한다. 생략 시 이전 값을 유지한다. */
export function parseStepCReply(
  reply: string,
  previousPairs: readonly StepCAiPair[] = [],
  previousDetail = '',
  previous: { opinion: string; aiWho: string } = { opinion: '', aiWho: '' },
): StepCReply {
  const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
  const parsedOpinion = parsed && typeof parsed.opinion === 'string' ? normalizeModelText(parsed.opinion.trim()) : '';
  const parsedDetail = trimmedText(parsed?.detail);
  const causality = parsed?.causality;
  const record = causality && typeof causality === 'object' && !Array.isArray(causality)
    ? causality as Record<string, unknown>
    : null;
  const aiWho = record ? trimmedText(record.who) : '';
  const aiPairs = record ? parseStepCPairs(record.pairs) : [];
  // 보완 답이 표만 고쳐 보내면 의견이 빠진다. JSON 답 자체를 의견으로 쓰지 않고 앞의 의견을 남긴다. 앞의 의견도 없으면 비운다.
  const isJsonReply = Boolean(parsed) || /```|^\s*\{/.test(reply);
  const opinionWithoutField = isJsonReply ? previous.opinion : normalizeModelText(reply.trim());
  return {
    opinion: stripInternalSpanMarkers(parsedOpinion || opinionWithoutField),
    detail: parsedDetail || previousDetail,
    aiWho: aiWho || previous.aiWho,
    aiPairs: mergeStepCPairs(previousPairs, aiPairs),
  };
}

/** 단일 쌍 사례에서 사례 요약 8번(+3) 잠금을 V5 특이검사 근거에 동기화한다. */
export function applySinglePairSpecificTestLock(
  facts: ClinicalFactsPayload,
  lockedKorItems: readonly CausalityChecklistItem[] | undefined,
  rows: Pick<StepAExtraction, 'adrRows' | 'suspectRows' | 'pairEvals'>,
): ClinicalFactsPayload {
  if (isSinglePairCase(rows) && hasLockedKorSpecificTestPositive(lockedKorItems)) {
    return { ...facts, specificTestPositive: true };
  }
  return facts;
}

/** 단문/장문 V5에서 대표 쌍이 유일하면 KAERS와 같은 쌍별 권위 사실을 쓰고, 모호하면 보수적 사례 사실을 유지한다. */
export function resolvePipelineAuthoritativeFacts(params: {
  caseLike: AdrCase;
  pairs?: readonly Partial<PairEval>[];
  lockedKorItems?: readonly CausalityChecklistItem[];
  fallbackAuthoritativeFacts: ClinicalFactsPayload;
}): ClinicalFactsPayload {
  const candidates: PairEval[] = (params.pairs ?? [])
    .filter((pair) => Boolean(pair.term && (pair.who || pair.drug)))
    .map((pair, index) => ({
      id: pair.id || `pipeline_pair_${index}`,
      term: pair.term || '',
      drug: pair.drug || '',
      who: pair.who || '미평가',
      kor: pair.kor || '미평가',
      naranjo: pair.naranjo || '미평가',
      ctcae: pair.ctcae || '',
      sae: pair.sae || '',
      outcome: pair.outcome || '',
      ...(pair.korItems ? { korItems: pair.korItems } : {}),
      ...(pair.naranjoItems ? { naranjoItems: pair.naranjoItems } : {}),
    }));
  if (candidates.length === 0) return params.fallbackAuthoritativeFacts;
  const withLocks = params.lockedKorItems?.length
    ? { ...params.caseLike, evalSummary: { ...params.caseLike.evalSummary, korItems: [...params.lockedKorItems] } }
    : params.caseLike;
  return resolveRepresentativePairFacts(withLocks, candidates)?.authoritativeFacts
    ?? params.fallbackAuthoritativeFacts;
}

/** Step C에 넘길 환자 정보 사본을 만들고, 원문 근거가 없는 체중·신장은 제거한다. */
export function sanitizePatientForStepC(
  patient: Record<string, string> | undefined,
  rawEmr: string,
  meta?: ReadonlyArray<{ k: string; v: string }>,
): Record<string, string> | undefined {
  if (!patient) return undefined;
  const copy = Object.fromEntries(Object.entries(patient).filter(([, value]) => typeof value === 'string' && value.trim()));
  validatePatientNumericFields(copy, buildPatientMeasureGrounding(rawEmr, meta), rawEmr);
  return Object.keys(copy).length > 0 ? copy : undefined;
}

/** 재조회에 잡히지 않았지만 Step A가 직접 인용한 원문 스팬을 Step C에 보강한다. */
export function collectStepACitedContext(
  rows: StepAExtraction,
  spans: readonly EmrSpan[],
  seenSpanIds: ReadonlySet<string>,
): string {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const picked: EmrSpan[] = [];
  const added = new Set<string>(seenSpanIds);
  for (const row of [...rows.adrRows, ...rows.suspectRows, ...rows.concomRows]) {
    const refs = (row as { evidenceSpans?: Array<{ spanId?: string; span_id?: string }> }).evidenceSpans ?? [];
    for (const ref of refs) {
      const id = String(ref.spanId ?? ref.span_id ?? '');
      if (!id || added.has(id)) continue;
      const span = byId.get(id);
      if (!span) continue;
      added.add(id);
      picked.push(span);
      if (picked.length >= 6) break;
    }
    if (picked.length >= 6) break;
  }
  if (picked.length === 0) return '';
  return [
    '[Step A 인용 원문 스팬]',
    ...picked.map((span, idx) => {
      const excerpt = span.rawExcerpt.trim();
      return `${idx + 1}. ${span.spanId}\n${excerpt.length > 700 ? `${excerpt.slice(0, 700)}…` : excerpt}`;
    }),
  ].join('\n\n');
}

/**
 * 10× 초장문 EMR 분해 리뷰 파이프라인:
 * (Pass1 청크 Map) → Step A 추출·추론 → V1~V3 → Targeted Repair(최대 1회) →
 * Step B 공식 문헌·규칙 → Step C RuleCompiler 의견 합성 → V4~V6.
 * 8K 이하 사례는 청크 Map 없이 패스트패스로 실행한다.
 */
