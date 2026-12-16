import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import { extractJsonFromReply } from './longEmrPipelineSupport';

export type ParsedReview = Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;

/** 파서가 보존한 evidenceSpans를 같은 키의 원본 행에 다시 연결한다. */
export function attachEvidenceSpans(
  parsedRows: Array<{ evidenceSpans?: unknown }> | undefined,
  rawRows: ReadonlyArray<{ evidenceSpans?: unknown; term?: string; drug?: string }> | undefined,
): void {
  if (!parsedRows?.length || !rawRows?.length) return;
  const used = new Set<number>();
  for (const [index, row] of parsedRows.entries()) {
    const key = String((row as { term?: string; drug?: string }).term ?? (row as { drug?: string }).drug ?? '').trim();
    let match = rawRows.findIndex((raw, rawIndex) =>
      !used.has(rawIndex) && String(raw.term ?? raw.drug ?? '').trim() === key,
    );
    if (match < 0 && index < rawRows.length && !used.has(index)) match = index;
    if (match < 0) continue;
    used.add(match);
    const spans = rawRows[match].evidenceSpans;
    if (Array.isArray(spans) && spans.length > 0) row.evidenceSpans = spans;
  }
}

/** 단문 리뷰 응답 JSON의 evidenceSpans를 파서가 보존한 표 행에 다시 연결한다. */
export function attachReplyEvidenceSpans(parsed: ParsedReview, reply: string): void {
  const raw = extractJsonFromReply<Record<string, unknown>>(reply);
  if (!raw) return;
  const rawRows = (key: string) => Array.isArray(raw[key]) ? raw[key] as Array<{ evidenceSpans?: unknown; term?: string; drug?: string }> : undefined;
  attachEvidenceSpans(parsed.data.adrRows, rawRows('adrRows'));
  attachEvidenceSpans(parsed.data.suspectRows, rawRows('suspectRows'));
  attachEvidenceSpans(parsed.data.concomRows, rawRows('concomRows'));
}
