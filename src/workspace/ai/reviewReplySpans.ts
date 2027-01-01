import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import type { CausalityChecklistItem } from '../../types/adr';
import { splitDrugRoles } from '../../utils/drugRoleRows';
import {
  classifyDrugMatch,
  compareDrugStrengths,
  drugNameMatches,
  matchDrugPairs,
  preferMoreSpecificDrug,
  resolveUniqueDrugMatch,
  stripParentheticalModifiers,
} from '../../utils/drugNameMatch';
import { createDrugStructureScope, type DrugStructureScope } from '../../utils/drugStructure';
import { normalizePairPart } from '../pairEvaluation';
import { hasStepCPairContent, stepCPairCovers } from '../pairRecordIdentity';
import type { LongEmrPipelineOutput } from './longEmrPipeline';
import { extractJsonFromReply, type StepCAiPair } from './longEmrPipelineSupport';
import type { GradeRecheckEvent } from './gradeRecheck';
import type { VerificationViolation } from '../../domain/verification/types';
import {
  NUMERIC_ROW_COLLECTION_BY_KIND,
  quarantineStructuredRows,
  type NumericHoldInfo,
  type NumericHoldRow,
  type NumericRowKind,
} from '../../domain/verification/numericQuarantine';

export type ParsedReview = Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;
export type { NumericHoldInfo } from '../../domain/verification/numericQuarantine';

export type ParsedReviewWithNumericHold = ParsedReview & {
  numericHold?: NumericHoldInfo;
  /** 분해 파이프라인에서 AI가 who를 생략해 규칙 등급을 대신 넣은 경우. */
  caseWhoFromRule?: boolean;
  /** 등급 재확인 단계에서 발생한 구조화된 안내 사건. */
  recheckEvents?: GradeRecheckEvent[];
};

export function numericHoldOf(parsed: ParsedReview): NumericHoldInfo | undefined {
  return (parsed as ParsedReviewWithNumericHold).numericHold;
}

export function recheckEventsOf(parsed: ParsedReview): GradeRecheckEvent[] | undefined {
  return (parsed as ParsedReviewWithNumericHold).recheckEvents;
}

export function isCaseWhoFromRule(parsed: ParsedReview): boolean {
  return Boolean((parsed as ParsedReviewWithNumericHold).caseWhoFromRule);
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
  aiFirstWho?: string;
}

function resolveMergedDrugName(
  baseDrug: string,
  aiDrug: string,
  tableDrugs: readonly string[],
  scope: DrugStructureScope,
): string {
  const pickTableDrug = (target: string) => {
    const matched = resolveUniqueDrugMatch(tableDrugs, target, (drug) => drug, scope);
    const exact = matched.filter((drug) => scope.classify(drug, target) === 'exact');
    const distinctExact = new Set(exact.map((drug) => scope.read(drug).canonical));
    return distinctExact.size === 1 ? exact[0] : '';
  };
  const preferred = preferMoreSpecificDrug(baseDrug, aiDrug);
  const other = preferred === baseDrug ? aiDrug : baseDrug;
  return pickTableDrug(preferred) || (compareDrugStrengths(baseDrug, aiDrug) === 'only_b' ? aiDrug : pickTableDrug(other) || preferred);
}

function mergeAiCausality(
  base: ReviewPair,
  ai: StepCAiPair | undefined,
  tableDrugs: readonly string[] = [],
  scope: DrugStructureScope = createDrugStructureScope(),
): ReviewPair {
  if (!ai) return base;
  return {
    ...base,
    drug: resolveMergedDrugName(base.drug, ai.drug, tableDrugs, scope),
    ...(ai.who ? { who: ai.who } : {}),
    ...(ai.kor ? { kor: ai.kor } : {}),
    ...(ai.naranjo ? { naranjo: ai.naranjo } : {}),
    ...(ai.ctcae ? { ctcae: ai.ctcae } : {}),
    ...(ai.korItems?.length ? { korItems: ai.korItems } : {}),
    ...(ai.naranjoItems?.length ? { naranjoItems: ai.naranjoItems } : {}),
    ...(ai.aiFirstWho ? { aiFirstWho: ai.aiFirstWho } : {}),
  };
}

function buildReviewPairs(
  output: LongEmrPipelineOutput,
  rows: Pick<LongEmrPipelineOutput['rows'], 'adrRows' | 'suspectRows' | 'concomRows'>,
): ReviewPair[] {
  const survivingTerms = new Set(rows.adrRows.map((row) => String(row.term ?? '').trim()).filter(Boolean));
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
  const scope = createDrugStructureScope();
  const aiPairs = output.aiPairs ?? [];
  const tableDrugs = [...rows.suspectRows, ...rows.concomRows].map((row) => String(row.drug ?? '').trim()).filter(Boolean);
  const matched = matchDrugPairs(basePairs, aiPairs, normalizePairPart, {
    scope,
    disambiguate: { side: 'right', tableDrugs },
  });
  const usedAi = new Set<StepCAiPair>();
  const merged: ReviewPair[] = [];
  for (let i = 0; i < basePairs.length; i += 1) {
    const pair = basePairs[i];
    const aiIdx = matched.get(i);
    if (aiIdx !== undefined) {
      const ai = aiPairs[aiIdx];
      usedAi.add(ai);
      merged.push(mergeAiCausality(pair, ai, tableDrugs, scope));
      continue;
    }
    const isEmptyShell = !hasStepCPairContent(pair);
    const splitInAi = isEmptyShell && new Set(
      aiPairs
        .filter((candidate) =>
          normalizePairPart(candidate.term) === normalizePairPart(pair.term)
          && scope.classify(pair.drug, candidate.drug) === 'compatible')
        .map((candidate) => scope.key(candidate.drug)),
    ).size >= 2;
    const coveredByExactAi = isEmptyShell && aiPairs.some((candidate) =>
      normalizePairPart(candidate.term) === normalizePairPart(pair.term)
      && scope.classify(pair.drug, candidate.drug) === 'exact'
      && hasStepCPairContent(candidate));
    if (!splitInAi && !coveredByExactAi) merged.push(pair);
  }
  // 표와 이름이 맞지 않거나 같은 약에 대해 서로 다른 유효 판단을 담은 AI 쌍도 모두 보존한다.
  for (const ai of aiPairs) {
    const term = ai.term.trim();
    const drug = ai.drug.trim();
    if (!term || !drug || usedAi.has(ai)) continue;
    const duplicate = merged.some((existing) =>
      normalizePairPart(existing.term) === normalizePairPart(term)
      && scope.classify(existing.drug, drug) === 'exact'
      && stepCPairCovers(existing, ai));
    if (duplicate) continue;
    merged.push(mergeAiCausality({ term, drug }, ai, tableDrugs, scope));
  }
  return merged;
}

/** 분해 파이프라인 추출 결과와 규칙 판정·쌍 연결을 `adr-update` 응답 형식으로 조립한다. */
export function buildParsedReview(output: LongEmrPipelineOutput): ParsedReview | null {
  const rows = output.rows;
  const opinionMissing = Boolean(output.opinionMissing);
  const pairs = opinionMissing ? [] : buildReviewPairs(output, rows);
  const aiWho = output.aiWho?.trim() || '';
  const aiCtcae = typeof output.aiCtcae === 'string' && output.aiCtcae.trim() && output.aiCtcae.trim() !== '미평가'
    ? output.aiCtcae.trim()
    : '';
  const ruleEval = output.ruleEval;
  const who = opinionMissing ? '' : (aiWho || ruleEval?.who);
  const causality = opinionMissing
    ? {}
    : {
        ...(ruleEval || who || aiCtcae ? {
          ...(who ? { who } : {}),
          ...(ruleEval ? {
            kor: ruleEval.kor,
            naranjo: ruleEval.naranjo,
            emrBox: ruleEval.emrBox,
          } : {}),
          ...(aiCtcae || ruleEval?.ctcae ? { ctcae: aiCtcae || ruleEval?.ctcae } : {}),
          ...(aiCtcae && output.aiCtcaeReason?.trim() ? { ctcaeReason: output.aiCtcaeReason.trim() } : {}),
        } : {}),
        ...(pairs.length > 0 ? { pairs } : {}),
      };
  const payload = {
    ...(output.rows.title ? { title: output.rows.title } : {}),
    ...(output.rows.patient ? { patient: output.rows.patient } : {}),
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
    ...(Array.isArray(output.rows.questions) ? { questions: output.rows.questions } : {}),
    ...(output.rows.clearedCells ? { clearedCells: output.rows.clearedCells } : {}),
    ...(output.opinion ? { opinion: output.opinion } : {}),
    ...(output.detail ? { detail: output.detail } : {}),
    ...(Object.keys(causality).length > 0 ? { causality } : {}),
  };
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
  if (!parsed.ok) return null;
  // 파서는 AI 답에 적힌 처음 등급을 읽지 않으므로 앱이 남긴 값을 여기서 옮긴다.
  const parsedPairs = parsed.data.causality?.pairs ?? [];
  const usedFirst = new Set<number>();
  parsedPairs.forEach((pair, index) => {
    let sourceIdx = -1;
    if (pairs.length === parsedPairs.length && normalizePairPart(pairs[index].term) === normalizePairPart(pair.term)) {
      sourceIdx = index;
    } else {
      sourceIdx = pairs.findIndex((item, i) =>
        !usedFirst.has(i)
        && normalizePairPart(item.term) === normalizePairPart(pair.term)
        && item.drug === pair.drug);
      if (sourceIdx < 0) {
        sourceIdx = pairs.findIndex((item, i) =>
          !usedFirst.has(i)
          && normalizePairPart(item.term) === normalizePairPart(pair.term)
          && classifyDrugMatch(item.drug, pair.drug) === 'exact');
      }
    }
    if (sourceIdx >= 0) {
      usedFirst.add(sourceIdx);
      if (pairs[sourceIdx].aiFirstWho) pair.aiFirstWho = pairs[sourceIdx].aiFirstWho;
    }
  });
  attachEvidenceSpans(parsed.data.adrRows, rows.adrRows);
  attachEvidenceSpans(parsed.data.suspectRows, rows.suspectRows);
  attachEvidenceSpans(parsed.data.concomRows, rows.concomRows);
  if (output.numericHold) {
    (parsed as ParsedReviewWithNumericHold).numericHold = output.numericHold;
  }
  if (!opinionMissing && !aiWho && ruleEval?.who) {
    (parsed as ParsedReviewWithNumericHold).caseWhoFromRule = true;
  }
  if (output.opinionWarnings?.length) {
    const withWarnings: ParsedReviewWithNumericHold = { ...parsed, warnings: [...parsed.warnings, ...output.opinionWarnings] };
    if (output.opinionEvents?.length) withWarnings.recheckEvents = output.opinionEvents;
    return withWarnings;
  }
  if (output.opinionEvents?.length) {
    (parsed as ParsedReviewWithNumericHold).recheckEvents = output.opinionEvents;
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
  const answer = replyJsonObject(reply);
  if (!answer) return;
  const raw = splitDrugRoles(answer);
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
 * V3 위반이 있는 칸 중 평가자가 값을 적어 둔 칸만 남기고, AI 값은 지우지 않고 확인 카드용으로 기록한다.
 * 검토의견·상세내용은 바꾸지 않는다. 위반은 검증 요약과 리뷰 안내에 남는다.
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
  const nextData: typeof data = {
    ...data,
    ...(data.adrRows ? { adrRows: quarantined.adrRows } : {}),
    ...(data.suspectRows ? { suspectRows: quarantined.suspectRows } : {}),
    ...(data.concomRows ? { concomRows: quarantined.concomRows } : {}),
  };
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
  const sanitized = {
    ...(priorHold?.sanitized ?? {}),
    ...(data.adrRows ? { adrRows: quarantined.adrRows as unknown[] } : {}),
    ...(data.suspectRows ? { suspectRows: quarantined.suspectRows as unknown[] } : {}),
    ...(data.concomRows ? { concomRows: quarantined.concomRows as unknown[] } : {}),
  };
  if (rows.length === 0) return { ...parsed, data: nextData };
  return {
    ...parsed,
    data: nextData,
    numericHold: {
      rows,
      sanitized,
    },
  };
}

/** 보류된 행 필드의 확인 제안 payload가 참조하는 컬렉션 이름. */
export function numericHoldCollection(kind: NumericRowKind): 'adrRows' | 'suspectRows' | 'concomRows' {
  return NUMERIC_ROW_COLLECTION_BY_KIND[kind];
}
