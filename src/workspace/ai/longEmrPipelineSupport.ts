import type { AdrCase, AdrRow, CausalityChecklistItem, ConcomRow, PolicyMode, ReportConfig, SuspectRow } from '../../types/adr';
import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { EmrIndexDocument, EmrPageIndexNode, EmrSpan, EmrSpanAnnotation, EmrSpanPool } from '../../types/emrIndex';
import { createBlankCase } from '../../data/seedCases';
import {
  hasLockedKorSpecificTestPositive,
  isSinglePairCase,
} from '../../domain/causalityScoring';
import { drugNameMatches, normalizePairPart, strengthsCompatible } from '../pairEvaluation';
import { deriveClinicalFacts } from '../../domain/temporalFacts';
import { normalizeModelText, readRowCells, parseChecklistItems, repairJsonStrings } from '../../utils/adrResponseParser';
import { parseClearedCells, type ClearedCell } from '../../utils/clearedCells';
import { isPlaceholderText } from '../../utils/casePlaceholder';
import { normalizeSae } from '../../utils/kaersValues';
import { evaluateFactsLocalFallback } from '../../domain/evalChecklist';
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

/** V1 치명 오류가 확인된 표 행을 같은 키·근거 스팬 기준으로 제거한다. */
export function dropV1BlockedRows(
  rows: StepAExtraction,
  violations: readonly VerificationViolation[],
): StepAExtraction {
  const errors = violations.filter((item) => item.code === 'V1' && item.severity === 'error');
  if (errors.length === 0) return rows;
  type EvidenceRow = { evidenceSpans?: Array<{ spanId?: string; span_id?: string }>; term?: string; drug?: string };
  const blocks = (row: EvidenceRow, key: string) => errors.some((item) => item.rowKey === key && (
    !item.spanId
    || !row.evidenceSpans?.length
    || row.evidenceSpans.some((ref) => (ref.spanId ?? ref.span_id) === item.spanId)
  ));
  return {
    ...rows,
    adrRows: rows.adrRows.filter((row) => !blocks(row as EvidenceRow, String(row.term ?? '').trim())),
    suspectRows: rows.suspectRows.filter((row) => !blocks(row as EvidenceRow, String(row.drug ?? '').trim())),
    concomRows: rows.concomRows.filter((row) => !blocks(row as EvidenceRow, String(row.drug ?? '').trim())),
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

const adrTermKey = (term: unknown) => normalizeModelText(String(term ?? '').trim());
const UNCHANGED_ADR_FIELDS = ['startDate', 'endDate', 'endTime', 'timeNote', 'outcome', 'action'] as const;

function adrSpanSignature(row: AdrRow): string[] | null {
  const refs = Array.isArray(row.evidenceSpans) ? row.evidenceSpans : [];
  if (refs.length === 0) return null;
  const entries: string[] = [];
  for (const ref of refs) {
    if (!ref || typeof ref !== 'object') return null;
    const record = ref as { spanId?: unknown; span_id?: unknown; quote?: unknown };
    const spanId = String(record.spanId ?? record.span_id ?? '').trim();
    const quote = typeof record.quote === 'string' ? record.quote.trim() : '';
    if (!spanId || !quote) return null;
    entries.push(`${spanId}\u0000${quote}`);
  }
  return Array.from(new Set(entries)).sort();
}

function isSaeOrRowRepairTarget(
  violations: readonly VerificationViolation[],
  foldTerm: string,
  rowIndex: number,
): boolean {
  return violations.some((violation) => {
    if (violation.severity !== 'error') return false;
    const details = violation.details;
    const kind = typeof details?.kind === 'string' ? details.kind : '';
    if (kind && kind !== 'adr') return false;
    const vKey = adrTermKey(details?.rowKey ?? violation.rowKey ?? '').toLowerCase();
    if (vKey && vKey !== foldTerm) return false;
    if (!vKey && typeof details?.rowIndex === 'number' && details.rowIndex !== rowIndex) return false;
    const field = typeof details?.field === 'string' ? details.field.trim() : '';
    return !field || field === 'sae';
  });
}

/** Step A 수리가 무관한 오류를 고치며 유일한 동일 반응(경과·처치·날짜·근거 불변)의 유효 중대성을 비운 경우에만 보존한다. */
export function preserveStepARepairSae(
  previousRows: readonly AdrRow[],
  repairedRows: readonly AdrRow[],
  repairViolations: readonly VerificationViolation[],
  clearedCells?: readonly ClearedCell[],
  rawRepairedRows?: unknown,
): AdrRow[] {
  if (previousRows.length === 0 || repairedRows.length === 0) return [...repairedRows];
  const uniqueRows = (rows: readonly AdrRow[]) => {
    const map = new Map<string, { row: AdrRow; index: number } | null>();
    rows.forEach((row, index) => {
      const fold = adrTermKey(row.term).toLowerCase();
      if (fold) map.set(fold, map.has(fold) ? null : { row, index });
    });
    return map;
  };
  const prevByFold = uniqueRows(previousRows);
  const nextByFold = uniqueRows(repairedRows);
  const rawRows = asRows<Record<string, unknown>>(rawRepairedRows);
  const clearedSae = new Set(
    (clearedCells ?? [])
      .filter((cell) => cell.table === 'adrRows' && cell.field === 'sae')
      .map((cell) => adrTermKey(cell.row).toLowerCase())
      .filter(Boolean),
  );
  return repairedRows.map((nextRow, idx) => {
    const rawSae = rawRows[idx]?.sae;
    if (nextRow.sae.trim() !== '' || (rawSae !== undefined && typeof rawSae !== 'string')) return nextRow;
    const key = adrTermKey(nextRow.term);
    const fold = key.toLowerCase();
    if (!key || isPlaceholderText(key) || !nextByFold.get(fold) || clearedSae.has(fold)) return nextRow;
    const prevMatch = prevByFold.get(fold);
    if (!prevMatch || adrTermKey(prevMatch.row.term) !== key) return nextRow;
    if (isSaeOrRowRepairTarget(repairViolations, fold, prevMatch.index)) return nextRow;
    const validSae = normalizeSae(prevMatch.row.sae, [], '');
    if (!validSae || UNCHANGED_ADR_FIELDS.some((field) => (prevMatch.row[field] ?? '').trim() !== (nextRow[field] ?? '').trim())) {
      return nextRow;
    }
    const prevSpans = adrSpanSignature(prevMatch.row);
    const nextSpans = adrSpanSignature(nextRow);
    if (!prevSpans || !nextSpans || prevSpans.length !== nextSpans.length || !prevSpans.every((item, i) => item === nextSpans[i])) {
      return nextRow;
    }
    return { ...nextRow, sae: validSae };
  });
}

/** AI에게 보내는 목차. 제목은 문단의 첫 줄이므로, 보내지 않는 문단의 제목은 적지 않는다. */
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
): {
  caseLike: AdrCase;
  facts: ClinicalFactsPayload;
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
  };
  const facts = deriveClinicalFacts(merged) ?? {
    temporalOk: null,
    temporalState: 'missing_unverifiable' as const,
    dechallengeImproved: null,
    priorExposureAdr: null,
    concomCanExplain: null,
    nonDrugExplain: null,
    labelStatus: 'unknown',
    rechallengeRecurred: null,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: false,
    delayedAfterStop: false,
    firstDoseIrr: false,
    ctcaeGrade: 0,
    saeHospitalization: false,
    saeMedicallyImportant: false,
  };
  const evaluated = evaluateFactsLocalFallback(facts, policy, merged);
  void reportConfig;
  return {
    caseLike: merged,
    facts,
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
