import type { AdrCase, AdrRow, CausalityChecklistItem, ConcomRow, PolicyMode, ReportConfig, SuspectRow } from '../../types/adr';
import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { EmrCurationState, EmrIndexDocument, EmrPageIndexNode, EmrSpan, EmrSpanAnnotation, EmrSpanPool } from '../../types/emrIndex';
import { createBlankCase } from '../../data/seedCases';
import {
  hasLockedKorSpecificTestPositive,
  isPositiveRecoveryOutcome,
  isSinglePairCase,
} from '../../domain/causalityScoring';
import { drugNameMatches, normalizePairPart, strengthsCompatible } from '../pairEvaluation';
import { deriveClinicalFacts, hasExplicitRecoveryEvidence } from '../../domain/temporalFacts';
import { parseChecklistItems } from '../../utils/adrResponseParser';
import { evaluateFactsLocalFallback } from '../../domain/evalChecklist';
import {
  verifyFullTemporalGuard,
  verifyNumericFormulationGuard,
  verifySpanConTextGuard,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';

export interface StepAClinicalReasoning {
  onset?: string;
  dechallenge?: string;
  rechallenge?: string;
  alternatives?: string;
  counterEvidence?: string;
  reporterAssessment?: string;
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
  pairEvals?: StepAPairLink[];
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
  const candidates = [fenced?.[1], text].filter((value): value is string => Boolean(value));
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

/** V1 치명 오류가 확인된 표 행을 행별 인용 근거 기준으로 제거한다(같은 이름의 정상 행·다른 약 행 보존). */
export function dropV1BlockedRows(
  rows: StepAExtraction,
  violations: readonly VerificationViolation[],
): StepAExtraction {
  const errors = violations.filter((item) => item.code === 'V1' && item.severity === 'error');
  if (errors.length === 0) return rows;
  type EvidenceRef = { spanId?: string; span_id?: string; quote?: string };
  type EvidenceRow = { evidenceSpans?: EvidenceRef[]; spanRefs?: EvidenceRef[]; spanIds?: string[]; spanId?: string; term?: string; drug?: string };
  const refsOf = (row: EvidenceRow): EvidenceRef[] => {
    const refs: EvidenceRef[] = [];
    if (Array.isArray(row.evidenceSpans)) refs.push(...row.evidenceSpans);
    if (Array.isArray(row.spanRefs)) refs.push(...row.spanRefs);
    if (Array.isArray(row.spanIds)) refs.push(...row.spanIds.map((spanId) => ({ spanId })));
    if (typeof row.spanId === 'string') refs.push({ spanId: row.spanId });
    return refs.filter((ref) => typeof ref.spanId === 'string' || typeof ref.span_id === 'string' || typeof ref.quote === 'string');
  };
  const blocks = (row: EvidenceRow, key: string) => {
    const refs = refsOf(row);
    if (refs.length === 0) return false;
    const normalizedKey = key.trim();
    const rowErrors = errors.filter((item) => String(item.rowKey ?? '').trim() === normalizedKey);
    if (rowErrors.length === 0) return false;
    return refs.every((ref) => {
      const id = String(ref.spanId ?? ref.span_id ?? '');
      const quote = String(ref.quote ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
      return rowErrors.some((item) => {
        if ((item.spanId ?? '') !== id) return false;
        const errorQuote = typeof item.details?.quote === 'string'
          ? item.details.quote.normalize('NFKC').replace(/\s+/g, ' ').trim()
          : '';
        return errorQuote ? errorQuote === quote : true;
      });
    });
  };
  return {
    ...rows,
    adrRows: rows.adrRows.filter((row) => !blocks(row as EvidenceRow, String(row.term ?? '').trim())),
    suspectRows: rows.suspectRows.filter((row) => !blocks(row as EvidenceRow, String(row.drug ?? '').trim())),
    concomRows: rows.concomRows.filter((row) => !blocks(row as EvidenceRow, String(row.drug ?? '').trim())),
  };
}

export function normalizeStepAExtraction(parsed: Record<string, unknown> | null): StepAExtraction {
  const source = parsed ?? {};
  return {
    patient: source.patient && typeof source.patient === 'object' ? source.patient as Record<string, string> : undefined,
    adrRows: asRows<AdrRow>(source.adrRows),
    suspectRows: asRows<SuspectRow>(source.suspectRows),
    concomRows: asRows<ConcomRow>(source.concomRows),
    pairEvals: asRows<StepAPairLink>(source.pairEvals),
    clinicalReasoning: source.clinicalReasoning && typeof source.clinicalReasoning === 'object'
      ? source.clinicalReasoning as StepAClinicalReasoning
      : undefined,
    questions: Array.isArray(source.questions) ? source.questions : [],
  };
}

export function pageIndexPaths(nodes: readonly EmrPageIndexNode[]): string[] {
  const paths: string[] = [];
  for (const doc of nodes) {
    const docTitle = `${doc.spanId} ${doc.title}`.trim();
    if (doc.children.length === 0) paths.push(docTitle);
    for (const section of doc.children) {
      paths.push(`${docTitle} > ${section.title}`);
      for (const leaf of section.children.slice(0, 12)) {
        paths.push(`${docTitle} > ${section.title} > ${leaf.spanId} ${leaf.title}`);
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
  const selected = spans.filter((span) => {
    const pool = poolBySpan.get(span.spanId) ?? 'active';
    return pool === 'active' || pool === 'flagged';
  });
  const chosen = selected.length > 0 ? selected : [...spans];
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
): { results: VerificationResult[]; violations: VerificationViolation[] } {
  const adrRows = rows.adrRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['adrRows'];
  const suspectRows = rows.suspectRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['suspectRows'];
  const concomRows = rows.concomRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['concomRows'];
  const v1 = verifySpanConTextGuard({ adrRows, suspectRows, concomRows, spans, annotations, sourceText: rawText });
  const v2 = verifyFullTemporalGuard({ adrRows, suspectRows, concomRows, rawText });
  const v3 = verifyNumericFormulationGuard({
    rawText,
    spans,
    adrRows,
    suspectRows,
    concomRows,
    outputText: JSON.stringify({ adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows }),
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
  return typeof value === 'string' ? value.trim() : '';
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
    .replace(/\s*[\(\[]\s*S\d{3,6}(?:\s*[,·/]\s*S\d{3,6})*\s*[\)\]]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
}

function stepCPairKey(pair: Pick<StepCAiPair, 'term' | 'drug'>): string {
  return `${normalizePairPart(pair.term)}::${normalizePairPart(pair.drug)}`;
}

function checklistSlotKey(item: CausalityChecklistItem): string {
  const match = (item.label || '').trim().match(/^(?:Q\s*)?(\d+)/i);
  return match ? match[1] : (item.label || '').trim().toLowerCase();
}

/** 부분 수리 응답의 체크리스트가 일부 문항만 담아도 기존 문항을 보존한다. */
function mergeChecklistItems(
  previous?: readonly CausalityChecklistItem[],
  next?: readonly CausalityChecklistItem[],
): CausalityChecklistItem[] | undefined {
  if (!next?.length) return previous ? [...previous] : undefined;
  if (!previous?.length) return [...next];
  const bySlot = new Map(previous.map((item) => [checklistSlotKey(item), item]));
  for (const item of next) {
    const slot = checklistSlotKey(item);
    const old = bySlot.get(slot);
    if (old) {
      // 수리 응답의 빈 자리표시(na/0/빈 note)는 기존 문항을 지우지 않는다.
      const hasNewValue = item.state !== 'na'
        || (typeof item.score === 'number' && item.score !== 0)
        || Boolean(item.note?.trim());
      if (!hasNewValue) continue;
      bySlot.set(slot, {
        ...old,
        ...item,
        note: item.note?.trim() ? item.note : old.note,
      });
    } else {
      bySlot.set(slot, item);
    }
  }
  return Array.from(bySlot.values());
}

function mergePair(previous: StepCAiPair, pair: StepCAiPair, keepIdentity = false): StepCAiPair {
  const merged: StepCAiPair = {
    ...previous,
    ...pair,
    ...(keepIdentity ? { term: previous.term, drug: previous.drug } : {}),
  };
  const korItems = mergeChecklistItems(previous.korItems, pair.korItems);
  const naranjoItems = mergeChecklistItems(previous.naranjoItems, pair.naranjoItems);
  if (korItems) merged.korItems = korItems;
  if (naranjoItems) merged.naranjoItems = naranjoItems;
  return merged;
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
      merged.set(key, mergePair(previous, pair));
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
        merged.set(targetKey, mergePair(existing, pair, true));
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
  previousWho = '',
  previousOpinion = '',
): StepCReply {
  const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
  const parsedOpinion = parsed && typeof parsed.opinion === 'string' ? parsed.opinion.trim() : '';
  const parsedDetail = trimmedText(parsed?.detail);
  const causality = parsed?.causality;
  const record = causality && typeof causality === 'object' && !Array.isArray(causality)
    ? causality as Record<string, unknown>
    : null;
  const aiWho = (record ? trimmedText(record.who) : '') || previousWho;
  const aiPairs = record ? parseStepCPairs(record.pairs) : [];
  return {
    opinion: stripInternalSpanMarkers(parsedOpinion || previousOpinion || reply.trim()),
    detail: parsedDetail || previousDetail,
    aiWho,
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

/** 현재 이상반응 outcome과 연결/활성 스팬에서만 회복 근거를 계산한다(과거력·부정·예정·미투약 제외). */
export function hasRowOrSpanRecoveryEvidence(input: {
  adrRows: readonly AdrRow[];
  spans?: readonly EmrSpan[];
  annotations?: readonly EmrSpanAnnotation[];
  curation?: readonly EmrCurationState[];
  fallbackText?: string;
}): boolean {
  if (input.adrRows.some((row) => isPositiveRecoveryOutcome(String(row.outcome ?? '')))) return true;
  if (input.spans?.length) {
    const annotationBySpan = new Map((input.annotations ?? []).map((item) => [item.spanId, item]));
    const poolBySpan = new Map((input.curation ?? []).map((item) => [item.spanId, item.pool]));
    const terms = Array.from(new Set(
      input.adrRows.map((row) => String(row.term ?? '').trim()).filter(Boolean),
    ));
    const excludedByAnnotation = (span: EmrSpan): boolean => {
      const annotation = annotationBySpan.get(span.spanId);
      if (!annotation) return false;
      return annotation.polarity === 'negated'
        || annotation.temporality === 'historical'
        || annotation.temporality === 'scheduled_future'
        || annotation.adminStatus === 'not_administered';
    };
    const mentionsTerm = (text: string): boolean => {
      const lowered = text.toLowerCase();
      return terms.some((term) => lowered.includes(term.toLowerCase()));
    };
    const genericSubject = /^(?:환자|보호자|증상|상태|경과|이상반응|투약|복용|약물|중단|감량|이후|현재|patient|symptom|symptoms|condition|reaction)$/i;
    // 단일 이상반응의 주어 없는 경과 문장은 허용하되 다른 증상 주어(한·영문)가 붙은 절은 제외한다.
    const hasOtherTopicSubject = (clause: string): boolean => {
      const match = clause.match(
        /(?:^|[\s,;])([가-힣A-Za-z][가-힣A-Za-z0-9]{0,12})\s*[은는이가]\s*[^.;\n]{0,30}(?:호전|회복|해소|소실|완화|정상화|subsided|resolved|improved|normalized)/i,
      ) || clause.match(
        /^([A-Za-z][A-Za-z0-9-]{1,20})\s+(?:was\s+|has\s+)?(?:subsided|resolved|improved|normalized)\b/i,
      );
      if (!match || genericSubject.test(match[1]) || mentionsTerm(match[1])) return false;
      return true;
    };
    const showsTermRecovery = (span: EmrSpan): boolean => {
      if (excludedByAnnotation(span)) return false;
      return span.rawExcerpt
        .split(/[\n\r,;，。；]+|\.(?!\d)/)
        .map((clause) => clause.trim())
        .filter(Boolean)
        .some((clause) => {
          if (!hasExplicitRecoveryEvidence(clause)) return false;
          if (terms.length === 0 || mentionsTerm(clause)) return true;
          return terms.length === 1 && !hasOtherTopicSubject(clause);
        });
    };
    const linkedIds = new Set<string>();
    for (const row of input.adrRows) {
      for (const ref of row.evidenceSpans ?? []) {
        const spanId = ref.spanId || (ref as { span_id?: string }).span_id;
        if (spanId) linkedIds.add(spanId);
      }
    }
    if (linkedIds.size > 0 && input.spans.some((span) => linkedIds.has(span.spanId) && showsTermRecovery(span))) {
      return true;
    }
    const activeSpans = input.spans.filter((span) => {
      const pool = poolBySpan.get(span.spanId);
      return !pool || pool === 'active' || pool === 'flagged';
    });
    return activeSpans.some(showsTermRecovery);
  }
  return input.fallbackText ? hasExplicitRecoveryEvidence(input.fallbackText) : false;
}

/**
 * 10× 초장문 EMR 분해 리뷰 파이프라인:
 * (Pass1 청크 Map) → Step A 추출·추론 → V1~V3 → Targeted Repair(최대 1회) →
 * Step B 공식 문헌·규칙 → Step C RuleCompiler 의견 합성 → V4~V6.
 * 8K 이하 사례는 청크 Map 없이 패스트패스로 실행한다.
 */
