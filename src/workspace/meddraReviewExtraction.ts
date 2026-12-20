import type { AdrCase } from '../types/adr';
import type {
  MeddraInterpretationResponse,
  MeddraLltRow,
  MeddraReviewExtractionTerm,
  MeddraSourceSegment,
} from '../types/meddra';
import type { MeddraStatus } from '../services/tauri/meddra';
import { dedupeMeddraRows } from '../domain/meddraTable';
import { meddraConfirmationBlockReason, meddraEvidenceContext, meddraTextMentionsDrug } from '../domain/meddraEvidence';
import { buildMeddraSourceSegments, buildMeddraReviewSourceInputs } from '../domain/meddraSources';
import { extractBalancedJsonObjects } from './meddraAiExpansion';
import {
  validateMeddraInterpretation,
  type ValidatedMeddraConcept,
} from './meddraInterpretation';
import type { MeddraSearcher } from './meddraAutoMatch';
import {
  attachMeddraPtTerms,
  buildRowsForQueries,
  needsCheckRow,
  unmatchedRow,
  type MeddraRowBuildContext,
} from './meddraRowBuilder';

export function buildMeddraReviewSources(curCase: AdrCase): { segments: MeddraSourceSegment[] } {
  return {
    segments: buildMeddraSourceSegments(buildMeddraReviewSourceInputs(curCase)),
  };
}

/** Parses `meddraTerms` from a review AI reply. Returns null when no object/array exists. */
export function parseReviewMeddraTermsFromReply(rawReply: string): unknown[] | null {
  const trimmed = (rawReply || '').trim();
  if (!trimmed) return null;
  const candidates: string[] = [];
  for (const match of trimmed.matchAll(/```(?:adr-update|json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  candidates.push(...extractBalancedJsonObjects(trimmed));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const raw = parsed.meddraTerms ?? parsed.meddra_terms;
      if (Array.isArray(raw)) return raw;
    } catch {
      /* malformed candidate */
    }
  }
  return null;
}

export function normalizeRawReviewTerms(rawTerms: unknown[]): MeddraInterpretationResponse {
  const items = rawTerms
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => {
      const text = (key: string) => (typeof entry[key] === 'string' ? (entry[key] as string).trim() : '');
      const rawQueries = entry.queries;
      const queries = Array.isArray(rawQueries)
        ? rawQueries.filter((value): value is string => typeof value === 'string')
        : typeof rawQueries === 'string'
          ? [rawQueries]
          : [];
      return {
        spanId: text('spanId') || text('span_id') || text('sourceId'),
        quote: text('quote') || text('evidenceQuote') || text('text'),
        role: text('role'),
        targetDrug: text('targetDrug') || text('drug'),
        decision: text('decision') || text('status'),
        queries,
        note: text('note') || text('reason'),
      };
    });
  return { items, notes: [], explicitEmpty: true };
}

export interface ReviewMeddraExtractionResult {
  terms: MeddraReviewExtractionTerm[];
  rejectedCount: number;
}

/**
 * Validates review AI `meddraTerms` against exact evidence segments and resolves their LLT
 * suggestions against the local dictionary. Model-provided numbers are never used as codes.
 */
export async function resolveReviewMeddraExtraction(args: {
  curCase: AdrCase;
  rawTerms: unknown[];
  search: MeddraSearcher;
  signal?: AbortSignal;
  segments?: readonly MeddraSourceSegment[];
  status?: MeddraStatus | null;
}): Promise<ReviewMeddraExtractionResult> {
  const { curCase, rawTerms, search, signal } = args;
  const segments = args.segments ?? buildMeddraReviewSources(curCase).segments;
  const response = normalizeRawReviewTerms(rawTerms);
  const validated = validateMeddraInterpretation(response, segments);
  const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
  const drugNames = [
    ...curCase.suspectRows.map((row) => row.drug),
    ...curCase.concomRows.map((row) => row.drug),
  ].filter((name) => name.trim());
  const prepared = validated.concepts
    .filter((concept) => concept.decision !== 'context' && concept.decision !== 'exclude' && concept.role !== 'general')
    .map((concept) => {
      const segmentText = segmentById.get(concept.spanId)?.quote ?? concept.quote;
      let decision = concept.decision;
      const notes = [concept.note].filter(Boolean) as string[];
      const blockedReason = meddraConfirmationBlockReason(concept.quote);
      if (blockedReason && decision === 'lookup') {
        decision = 'defer';
        notes.push(blockedReason);
      }
      if (concept.role === 'indication') {
        if (!concept.targetDrug) {
          if (decision === 'lookup') decision = 'defer';
          notes.push('대상 약물 확인 필요');
        } else if (!meddraTextMentionsDrug(segmentText, concept.targetDrug, drugNames)
          && !meddraTextMentionsDrug(concept.quote, concept.targetDrug, drugNames)) {
          if (decision === 'lookup') decision = 'defer';
          notes.push('대상 약물 근거 확인 필요');
        }
      }
      return {
        concept,
        decision,
        note: notes.length > 0 ? Array.from(new Set(notes)).join(' / ') : undefined,
        sourceContext: meddraEvidenceContext(segmentText, concept.quote),
      };
    });
  const dictionaryUnavailable = args.status !== undefined && (!args.status || args.status.totalCount === 0);
  if (dictionaryUnavailable) {
    const note = args.status ? 'MedDRA 사전 미임포트' : 'MedDRA 사전 미연결';
    const terms: MeddraReviewExtractionTerm[] = [];
    const seen = new Set<string>();
    for (const item of prepared) {
      const { concept } = item;
      const key = [concept.quote, concept.role, concept.targetDrug ?? '', ''].join('\u241f');
      if (seen.has(key)) continue;
      seen.add(key);
      terms.push({
        original: concept.quote,
        role: concept.role,
        decision: item.decision,
        ...(concept.targetDrug ? { targetDrug: concept.targetDrug } : {}),
        sourceLabel: concept.sourceLabel,
        sourceId: concept.spanId,
        ...(item.sourceContext ? { sourceContext: item.sourceContext } : {}),
        queries: concept.queries,
        note: item.note ?? note,
        status: 'needs-check',
      });
    }
    return { terms, rejectedCount: validated.rejectedCount };
  }
  const terms: MeddraReviewExtractionTerm[] = [];
  const builtRows: MeddraLltRow[] = [];
  const metaByRowId = new Map<string, { concept: ValidatedMeddraConcept; decision: typeof prepared[number]['decision']; note?: string; sourceContext: string }>();
  for (const [index, item] of prepared.entries()) {
    const { concept, decision, note, sourceContext } = item;
    const context: MeddraRowBuildContext = {
      original: concept.quote,
      role: concept.role,
      decision,
      targetDrug: concept.targetDrug,
      sourceLabel: concept.sourceLabel,
      idPrefix: `review:${index}`,
      search,
      signal,
      note,
    };
    let rows: MeddraLltRow[] = [];
    if (decision === 'defer' && concept.queries.length === 0) {
      rows = [needsCheckRow(context, note ?? '확인 필요')];
    } else if (decision === 'lookup' && concept.queries.length === 0) {
      rows = [unmatchedRow(context, '검색어 없음')];
    } else {
      rows = await buildRowsForQueries(concept.queries, context);
    }
    for (const row of rows) {
      builtRows.push(row);
      metaByRowId.set(row.id, { concept, decision, note, sourceContext });
    }
  }
  const dedupedRows = dedupeMeddraRows(builtRows);
  const enrichedRows = await attachMeddraPtTerms(dedupedRows, search, signal);
  const seen = new Set<string>();
  for (const row of enrichedRows) {
    const meta = metaByRowId.get(row.id);
    if (!meta) continue;
    const { concept, decision, note, sourceContext } = meta;
    const key = [row.original, concept.role, concept.targetDrug ?? '', row.code ?? ''].join('\u241f');
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push({
      original: row.original,
      role: concept.role,
      decision,
      ...(concept.targetDrug ? { targetDrug: concept.targetDrug } : {}),
      ...(row.sourceLabel ? { sourceLabel: row.sourceLabel } : {}),
      sourceId: concept.spanId,
      ...(sourceContext ? { sourceContext } : {}),
      queries: concept.queries,
      ...(row.note || note ? { note: row.note ?? note } : {}),
      ...(row.code ? { code: row.code } : {}),
      ...(row.koName ? { koName: row.koName } : {}),
      ...(row.enName ? { enName: row.enName } : {}),
      ...(row.ptCode ? { ptCode: row.ptCode } : {}),
      ...(row.ptTerm ? { ptTerm: row.ptTerm } : {}),
      status: row.status,
    });
  }
  return { terms, rejectedCount: validated.rejectedCount };
}
