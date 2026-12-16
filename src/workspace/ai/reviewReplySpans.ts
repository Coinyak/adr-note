import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import { drugNameMatches, stripParentheticalModifiers } from '../pairEvaluation';
import type { LongEmrPipelineOutput } from './longEmrPipeline';
import { dropV1BlockedRows, extractJsonFromReply } from './longEmrPipelineSupport';

export type ParsedReview = Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;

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

function buildReviewPairs(
  output: LongEmrPipelineOutput,
  rows: ReturnType<typeof blockInvalidSpanRows>,
) {
  const survivingTerms = new Set(rows.adrRows.map((row) => String(row.term ?? '').trim()).filter(Boolean));
  const explicitPairs = (output.rows.pairEvals ?? [])
    .filter((pair) => survivingTerms.has(String(pair.term ?? '').trim()) && String(pair.drug ?? '').trim())
    .map((pair) => ({
      term: String(pair.term ?? '').trim(),
      drug: String(pair.drug ?? '').trim(),
      ...(pair.who ? { who: pair.who } : {}),
      ...(pair.kor ? { kor: pair.kor } : {}),
      ...(pair.naranjo ? { naranjo: pair.naranjo } : {}),
      ...(pair.ctcae ? { ctcae: pair.ctcae } : {}),
    }));
  if (rows.suspectRows.length <= 1) return explicitPairs;
  const linkedTerms = new Set(explicitPairs.map((pair) => pair.term));
  const inferred = rows.adrRows.flatMap((adr) => {
    const term = String(adr.term ?? '').trim();
    if (!term || linkedTerms.has(term)) return [];
    const context = `${term} ${String(adr.action ?? '').trim()}`;
    const matches = rows.suspectRows.filter((suspect) => {
      const full = String(suspect.drug ?? '').trim();
      const base = stripParentheticalModifiers(full);
      return (full && drugNameMatches(context, full)) || (base && drugNameMatches(context, base));
    });
    return matches.length === 1 && matches[0].drug.trim()
      ? [{ term, drug: matches[0].drug.trim(), who: '미평가' }]
      : [];
  });
  return [...explicitPairs, ...inferred];
}

/** 분해 파이프라인 추출 결과와 규칙 판정·쌍 연결을 `adr-update` 응답 형식으로 조립한다. */
export function buildParsedReview(output: LongEmrPipelineOutput): ParsedReview | null {
  const rows = blockInvalidSpanRows(output);
  const pairs = buildReviewPairs(output, rows);
  const causality = {
    ...(output.ruleEval ? {
      who: output.ruleEval.who,
      kor: output.ruleEval.kor,
      naranjo: output.ruleEval.naranjo,
      ctcae: output.ruleEval.ctcae,
      emrBox: output.ruleEval.emrBox,
    } : {}),
    ...(pairs.length > 0 ? { pairs } : {}),
  };
  const payload = {
    ...(output.rows.patient ? { patient: output.rows.patient } : {}),
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
    ...(output.opinion ? { opinion: output.opinion } : {}),
    ...(Object.keys(causality).length > 0 ? { causality } : {}),
  };
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
  if (!parsed.ok) return null;
  attachEvidenceSpans(parsed.data.adrRows, rows.adrRows);
  attachEvidenceSpans(parsed.data.suspectRows, rows.suspectRows);
  attachEvidenceSpans(parsed.data.concomRows, rows.concomRows);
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
