import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import type { CausalityChecklistItem } from '../../types/adr';
import { drugNameMatches, normalizePairPart, strengthsCompatible, stripParentheticalModifiers } from '../pairEvaluation';
import type { LongEmrPipelineOutput } from './longEmrPipeline';
import { dropV1BlockedRows, extractJsonFromReply, type StepCAiPair } from './longEmrPipelineSupport';
import type { VerificationViolation } from '../../domain/verification/types';
import {
  NUMERIC_ROW_COLLECTION_BY_KIND,
  quarantineStructuredRows,
  quarantinedTextKinds,
  type NumericHoldInfo,
  type NumericHoldRow,
  type NumericRowKind,
} from '../../domain/verification/numericQuarantine';

export type ParsedReview = Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;
export type { NumericHoldInfo } from '../../domain/verification/numericQuarantine';

export type ParsedReviewWithNumericHold = ParsedReview & { numericHold?: NumericHoldInfo };

export function numericHoldOf(parsed: ParsedReview): NumericHoldInfo | undefined {
  return (parsed as ParsedReviewWithNumericHold).numericHold;
}

interface ReviewPair {
  term: string;
  drug: string;
  who?: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
}

function blockInvalidSpanRows(output: LongEmrPipelineOutput): {
  adrRows: LongEmrPipelineOutput['rows']['adrRows'];
  suspectRows: LongEmrPipelineOutput['rows']['suspectRows'];
  concomRows: LongEmrPipelineOutput['rows']['concomRows'];
} {
  const cleaned = dropV1BlockedRows(output.rows, output.violations);
  return {
    adrRows: cleaned.adrRows,
    suspectRows: cleaned.suspectRows,
    concomRows: cleaned.concomRows,
  };
}

function reviewPairKey(term: string, drug: string): string {
  return `${normalizePairPart(term)}::${normalizePairPart(drug)}`;
}

function findAiPair(
  base: ReviewPair,
  aiPairs: readonly StepCAiPair[],
  basePairs: readonly ReviewPair[],
): StepCAiPair | undefined {
  const key = reviewPairKey(base.term, base.drug);
  const exact = aiPairs.find((pair) => reviewPairKey(pair.term, pair.drug) === key);
  if (exact) return exact;
  const termKey = normalizePairPart(base.term);
  // 표 단계는 '합성약 A', 의견 단계는 '합성약 A 50mg (성분)'처럼 적을 때가 있다. 의심약이 여럿이어도 이름으로 짝을 찾는다.
  const sameDrug = aiPairs.filter((pair) => normalizePairPart(pair.term) === termKey
    && strengthsCompatible(base.drug, pair.drug)
    && (drugNameMatches(pair.drug, base.drug) || drugNameMatches(base.drug, pair.drug)));
  if (sameDrug.length !== 1) return undefined;
  const candidate = sameDrug[0];
  const matchingBase = basePairs.filter((pair) =>
    normalizePairPart(pair.term) === termKey
    && (drugNameMatches(pair.drug, candidate.drug) || drugNameMatches(candidate.drug, pair.drug)));
  if (matchingBase.length !== 1) return undefined;
  if (reviewPairKey(matchingBase[0].term, matchingBase[0].drug) !== key) return undefined;
  return candidate;
}

function mergeAiCausality(base: ReviewPair, ai: StepCAiPair | undefined): ReviewPair {
  if (!ai) return base;
  return {
    ...base,
    ...(ai.who ? { who: ai.who } : {}),
    ...(ai.kor ? { kor: ai.kor } : {}),
    ...(ai.naranjo ? { naranjo: ai.naranjo } : {}),
    ...(ai.ctcae ? { ctcae: ai.ctcae } : {}),
    ...(ai.korItems?.length ? { korItems: ai.korItems } : {}),
    ...(ai.naranjoItems?.length ? { naranjoItems: ai.naranjoItems } : {}),
  };
}

function buildReviewPairs(
  output: LongEmrPipelineOutput,
  rows: ReturnType<typeof blockInvalidSpanRows>,
): ReviewPair[] {
  const survivingTerms = new Set(rows.adrRows.map((row) => String(row.term ?? '').trim()).filter(Boolean));
  const survivingDrugs = rows.suspectRows.map((row) => String(row.drug ?? '').trim()).filter(Boolean);
  const explicitPairs: ReviewPair[] = (output.rows.pairEvals ?? [])
    .filter((pair) => survivingTerms.has(String(pair.term ?? '').trim()) && String(pair.drug ?? '').trim())
    .map((pair) => ({
      term: String(pair.term ?? '').trim(),
      drug: String(pair.drug ?? '').trim(),
      ...(pair.who ? { who: pair.who } : {}),
      ...(pair.kor ? { kor: pair.kor } : {}),
      ...(pair.naranjo ? { naranjo: pair.naranjo } : {}),
      ...(pair.ctcae ? { ctcae: pair.ctcae } : {}),
    }));
  const basePairs: ReviewPair[] = [...explicitPairs];
  if (rows.suspectRows.length > 1) {
    const linkedTerms = new Set(explicitPairs.map((pair) => pair.term));
    for (const adr of rows.adrRows) {
      const term = String(adr.term ?? '').trim();
      if (!term || linkedTerms.has(term)) continue;
      const context = `${term} ${String(adr.action ?? '').trim()}`;
      const matches = rows.suspectRows.filter((suspect) => {
        const full = String(suspect.drug ?? '').trim();
        const base = stripParentheticalModifiers(full);
        return (full && drugNameMatches(context, full)) || (base && drugNameMatches(context, base));
      });
      if (matches.length === 1 && matches[0].drug.trim()) {
        basePairs.push({ term, drug: matches[0].drug.trim(), who: '미평가' });
      }
    }
  }
  const aiPairs = output.aiPairs ?? [];
  const usedAi = new Set<StepCAiPair>();
  const merged = basePairs.map((pair) => {
    const ai = findAiPair(pair, aiPairs, basePairs);
    if (ai) usedAi.add(ai);
    return mergeAiCausality(pair, ai);
  });
  const matchesBasePair = (ai: StepCAiPair): number => {
    const termKey = normalizePairPart(ai.term);
    return basePairs.filter((pair) =>
      normalizePairPart(pair.term) === termKey
      && strengthsCompatible(pair.drug, ai.drug)
      && (drugNameMatches(pair.drug, ai.drug) || drugNameMatches(ai.drug, pair.drug))).length;
  };
  const seen = new Set(merged.map((pair) => reviewPairKey(pair.term, pair.drug)));
  for (const ai of aiPairs) {
    const term = ai.term.trim();
    const drug = ai.drug.trim();
    if (!term || !drug || !survivingTerms.has(term)) continue;
    // 이미 병합됐거나 여러 기존 쌍에 모호하게 대응하는 AI 쌍만 중복 추가에서 제외한다.
    if (usedAi.has(ai) || matchesBasePair(ai) > 1) continue;
    const drugMatches = survivingDrugs.length === 0
      || survivingDrugs.some((item) => item === drug || drugNameMatches(item, drug) || drugNameMatches(drug, item));
    if (!drugMatches) continue;
    const key = reviewPairKey(term, drug);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(mergeAiCausality({ term, drug }, ai));
  }
  return merged;
}

/** 분해 파이프라인 추출 결과와 규칙 판정·쌍 연결을 `adr-update` 응답 형식으로 조립한다. */
export function buildParsedReview(output: LongEmrPipelineOutput): ParsedReview | null {
  const rows = blockInvalidSpanRows(output);
  const opinionMissing = Boolean(output.opinionMissing);
  const pairs = opinionMissing ? [] : buildReviewPairs(output, rows);
  const aiWho = output.aiWho?.trim() || '';
  const ruleEval = output.ruleEval;
  const who = opinionMissing ? '' : (aiWho || ruleEval?.who);
  const causality = opinionMissing
    ? {}
    : {
        ...(ruleEval || who ? {
          ...(who ? { who } : {}),
          ...(ruleEval ? {
            kor: ruleEval.kor,
            naranjo: ruleEval.naranjo,
            ctcae: ruleEval.ctcae,
            emrBox: ruleEval.emrBox,
          } : {}),
        } : {}),
        ...(pairs.length > 0 ? { pairs } : {}),
      };
  const payload = {
    ...(output.rows.patient ? { patient: output.rows.patient } : {}),
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
    ...(output.rows.clearedCells ? { clearedCells: output.rows.clearedCells } : {}),
    ...(output.opinion ? { opinion: output.opinion } : {}),
    ...(output.detail ? { detail: output.detail } : {}),
    ...(Object.keys(causality).length > 0 ? { causality } : {}),
  };
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
  if (!parsed.ok) return null;
  attachEvidenceSpans(parsed.data.adrRows, rows.adrRows);
  attachEvidenceSpans(parsed.data.suspectRows, rows.suspectRows);
  attachEvidenceSpans(parsed.data.concomRows, rows.concomRows);
  if (output.numericHold) {
    (parsed as ParsedReviewWithNumericHold).numericHold = output.numericHold;
  }
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeEvidenceSpans(value: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value)) return null;
  const out: Array<Record<string, unknown>> = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const spanId = typeof item.spanId === 'string' && item.spanId.trim()
      ? item.spanId.trim()
      : typeof item.span_id === 'string' && item.span_id.trim()
        ? item.span_id.trim()
        : '';
    if (!spanId) continue;
    const ref: Record<string, unknown> = { spanId };
    if (typeof item.quote === 'string') ref.quote = item.quote;
    if (typeof item.pool === 'string') ref.pool = item.pool;
    if (typeof item.start === 'number') ref.start = item.start;
    if (typeof item.end === 'number') ref.end = item.end;
    out.push(ref);
  }
  return out.length > 0 ? out : null;
}

/** 파서가 보존한 evidenceSpans를 같은 키의 원본 행에 다시 연결한다. */
export function attachEvidenceSpans(
  parsedRows: Array<{ evidenceSpans?: unknown; term?: string; drug?: string }> | undefined,
  rawRows: ReadonlyArray<{ evidenceSpans?: unknown; term?: string; drug?: string }> | undefined,
): void {
  if (!parsedRows?.length || !rawRows?.length) return;
  const used = new Set<number>();
  for (const [index, row] of parsedRows.entries()) {
    if (!isRecord(row)) continue;
    const key = String(row.term ?? row.drug ?? '').trim();
    let match = rawRows.findIndex((raw, rawIndex) =>
      !used.has(rawIndex) && isRecord(raw)
      && String(raw.term ?? raw.drug ?? '').trim() === key,
    );
    if (match < 0 && index < rawRows.length && !used.has(index) && isRecord(rawRows[index])) match = index;
    if (match < 0) continue;
    used.add(match);
    const raw = rawRows[match];
    const spans = isRecord(raw) ? normalizeEvidenceSpans(raw.evidenceSpans) : null;
    if (spans) row.evidenceSpans = spans;
  }
}

function replyJsonObject(reply: string): Record<string, unknown> | null {
  const text = (reply || '').trim();
  if (!text) return null;
  const adr = text.match(/```adr-update\s*([\s\S]*?)```/i);
  const json = !adr ? text.match(/```json\s*([\s\S]*?)```/i) : null;
  const block = adr || json;
  if (block) {
    try {
      const parsed: unknown = JSON.parse(block[1].trim());
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  const parsed = extractJsonFromReply<Record<string, unknown>>(text);
  return isRecord(parsed) ? parsed : null;
}

/** 단문 리뷰 응답 JSON의 evidenceSpans를 파서가 보존한 표 행에 다시 연결한다. */
export function attachReplyEvidenceSpans(parsed: ParsedReview, reply: string): void {
  const raw = replyJsonObject(reply);
  if (!raw) return;
  const rawRows = (key: string) => {
    const value = raw[key];
    if (!Array.isArray(value)) return undefined;
    return value.filter(isRecord) as Array<{ evidenceSpans?: unknown; term?: string; drug?: string }>;
  };
  attachEvidenceSpans(parsed.data.adrRows, rawRows('adrRows'));
  attachEvidenceSpans(parsed.data.suspectRows, rawRows('suspectRows'));
  attachEvidenceSpans(parsed.data.concomRows, rawRows('concomRows'));
}

/**
 * V3 수치·함량·날짜 위반이 있는 행 필드만 보류하고, 위반된 검토의견·상세내용 제안은 비운다.
 * 같은 행의 정상 필드와 정상 행, 기존 문서의 확정 필드 값은 보존한다.
 */
export function sanitizeNumericParsedReview(
  parsed: ParsedReview,
  violations: readonly VerificationViolation[],
  previous?: { adrRows?: readonly unknown[]; suspectRows?: readonly unknown[]; concomRows?: readonly unknown[] },
): ParsedReviewWithNumericHold {
  const data = parsed.data;
  const priorHold = numericHoldOf(parsed);
  const cleaned = quarantineStructuredRows(
    {
      adrRows: data.adrRows ?? [],
      suspectRows: data.suspectRows ?? [],
      concomRows: data.concomRows ?? [],
    },
    violations,
    previous,
  );
  const quarantined = cleaned.rows;
  const textKinds = quarantinedTextKinds(violations);
  const nextData: typeof data = {
    ...data,
    ...(data.adrRows ? { adrRows: quarantined.adrRows } : {}),
    ...(data.suspectRows ? { suspectRows: quarantined.suspectRows } : {}),
    ...(data.concomRows ? { concomRows: quarantined.concomRows } : {}),
  };
  const heldOpinion = textKinds.has('opinion') && typeof data.opinion === 'string' ? data.opinion : undefined;
  const detailViolations = violations.filter((item) =>
    item.code === 'V3' && item.severity === 'error' && item.details?.kind === 'detail');
  const detailFieldViolated = detailViolations.some((item) =>
    !item.details?.field || item.details?.field === 'detail');
  const revisedFieldViolated = detailViolations.some((item) => item.details?.field === 'revisedDetail');
  let heldDetail: string | undefined;
  if (detailFieldViolated && typeof data.detail === 'string' && data.detail) heldDetail = data.detail;
  if (revisedFieldViolated && typeof data.revisedDetail === 'string' && data.revisedDetail && !heldDetail) {
    heldDetail = data.revisedDetail;
  }
  if (textKinds.has('opinion')) delete nextData.opinion;
  if (detailFieldViolated) delete nextData.detail;
  if (revisedFieldViolated) delete nextData.revisedDetail;
  const newRows: NumericHoldRow[] = cleaned.quarantined.map((record) => ({
    rowKind: record.rowKind,
    rowKey: record.rowKey,
    field: record.field,
    reason: record.reason ?? 'numeric',
    message: record.message ?? '',
  }));
  const rows = [...(priorHold?.rows ?? []), ...newRows].filter((row, index, list) =>
    list.findIndex((candidate) =>
      candidate.rowKind === row.rowKind
      && candidate.rowKey === row.rowKey
      && candidate.field === row.field
      && candidate.reason === row.reason) === index);
  const opinion = heldOpinion ?? priorHold?.opinion;
  const detail = heldDetail ?? priorHold?.detail;
  const sanitized = {
    ...(priorHold?.sanitized ?? {}),
    ...(data.adrRows ? { adrRows: quarantined.adrRows as unknown[] } : {}),
    ...(data.suspectRows ? { suspectRows: quarantined.suspectRows as unknown[] } : {}),
    ...(data.concomRows ? { concomRows: quarantined.concomRows as unknown[] } : {}),
  };
  const hasHold = rows.length > 0 || Boolean(opinion) || Boolean(detail);
  if (!hasHold) return { ...parsed, data: nextData };
  return {
    ...parsed,
    data: nextData,
    numericHold: {
      rows,
      ...(opinion ? { opinion } : {}),
      ...(detail ? { detail } : {}),
      sanitized,
    },
  };
}

/** 보류된 행 필드의 확인 제안 payload가 참조하는 컬렉션 이름. */
export function numericHoldCollection(kind: NumericRowKind): 'adrRows' | 'suspectRows' | 'concomRows' {
  return NUMERIC_ROW_COLLECTION_BY_KIND[kind];
}
