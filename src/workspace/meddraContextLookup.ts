import type { AdrCase } from '../types/adr';
import type { MeddraChatTable, MeddraInterpretationResponse, MeddraLltRow } from '../types/meddra';
import type { LocalChatAction } from '../domain/chatActions';
import { getMeddraStatusSafe, searchMeddraSafe, type MeddraStatus } from '../services/tauri/meddra';
import { extractMeddraCodes, isMeddraInstructionOnly, stripMeddraBoilerplate } from '../domain/meddraChatBoundary';
import {
  looksLikeMeddraHeaderSegment,
  meddraConfirmationBases,
  meddraConfirmationBlockReason,
  normalizeMeddraEvidenceText,
} from '../domain/meddraEvidence';
import { dedupeMeddraRows, MEDDRA_REVIEW_ROLE_ORDER, stripMeddraCodeTokens } from '../domain/meddraTable';
import type { LocalMeddraChatDeps } from './meddraLookup';
import {
  buildMeddraInterpretationPrompt,
  buildMeddraSourceSegments,
  parseMeddraInterpretation,
  validateMeddraInterpretation,
  type ValidatedMeddraConcept,
} from './meddraInterpretation';
import {
  attachMeddraPtTerms,
  buildRowsForExplicitCode,
  buildRowsForQueries,
  needsCheckRow,
  unmatchedRow,
  type MeddraRowBuildContext,
} from './meddraRowBuilder';
import { buildMeddraChatReplyText, buildMeddraChatTable } from './meddraReplyFormat';
import {
  meddraNoIndexAction,
  meddraNoTermsAction,
  meddraStatusTitle,
  meddraUnavailableAction,
  MEDDRA_UNMODIFIED_FOOTER,
} from './meddraStatusGuard';
import type { MeddraChatRecord } from '../types/adr';

export type MeddraContextInterpreter = (args: {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}) => Promise<MeddraInterpretationResponse | null>;

export interface ContextualMeddraChatDeps extends LocalMeddraChatDeps {
  interpretContextWithAi?: MeddraContextInterpreter;
  extraContext?: readonly string[];
}

export interface ContextualMeddraChatAction extends LocalChatAction {
  meddraTable?: MeddraChatTable;
}

const FALLBACK_NOTE =
  'AI 문맥 해석을 사용할 수 없어 원문별로 확인이 필요한 항목만 표시했습니다.';

function contentSegments(text: string): { id: string; quote: string; sourceLabel: string }[] {
  return buildMeddraSourceSegments([{ label: '입력', text }]).filter((segment) => {
    const stripped = stripMeddraBoilerplate(segment.quote);
    return Boolean(stripped) && !isMeddraInstructionOnly(stripped);
  });
}

function explicitCodesForPureLine(quote: string): string[] {
  const codes = extractMeddraCodes(quote);
  if (codes.length === 0) return [];
  let residue = quote;
  for (const code of codes) residue = residue.replace(code, ' ');
  residue = residue
    .replace(/[(（）)]/g, ' ')
    .replace(/(?:랑|이랑|하고|와|과|및|[,;])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!residue) return codes;
  const cleaned = stripMeddraBoilerplate(residue).replace(/\s+/g, ' ').trim();
  return !cleaned || isMeddraInstructionOnly(cleaned) ? codes : [];
}

function strippedMixedLineText(quote: string): string {
  return stripMeddraBoilerplate(
    stripMeddraCodeTokens(quote).replace(/\(\s*\)|（\s*）/g, ' '),
  ).replace(/\s+/g, ' ').trim();
}

async function buildMixedCodeRows(
  segment: { id: string; quote: string; sourceLabel: string },
  codes: readonly string[],
  search: NonNullable<LocalMeddraChatDeps['search']>,
  signal: AbortSignal | undefined,
  idPrefix: string,
  overrideDecision?: { decision: 'defer'; note?: string },
): Promise<MeddraLltRow[]> {
  const accompanyingText = strippedMixedLineText(segment.quote);
  const accompanyingBases = accompanyingText ? meddraConfirmationBases(accompanyingText) : [];
  const blockedReason = meddraConfirmationBlockReason(accompanyingText || segment.quote);
  const mergedNote = [overrideDecision?.note, blockedReason].filter(Boolean).join(' / ') || undefined;
  const isDeferred = Boolean(overrideDecision || blockedReason);
  const rows: MeddraLltRow[] = [];
  for (const [codeIdx, code] of codes.entries()) {
    if (signal?.aborted) break;
    const context: MeddraRowBuildContext = {
      original: segment.quote,
      role: 'general',
      decision: isDeferred ? 'defer' : 'lookup',
      note: mergedNote,
      idPrefix: `${idPrefix}:${codeIdx}`,
      search,
      signal,
    };
    const built = await buildRowsForExplicitCode(segment.quote, code, context);
    for (const row of built) {
      if (row.code === code && row.status === 'confirmed' && accompanyingBases.length > 0) {
        const officialNames = [row.koName, row.enName]
          .filter((name): name is string => Boolean(name?.trim()))
          .map((name) => normalizeMeddraEvidenceText(name));
        if (!officialNames.some((name) => accompanyingBases.includes(name))) {
          rows.push({
            ...row,
            status: 'needs-check',
            note: '입력 용어와 코드 공식명 불일치 — 확인 필요',
          });
          continue;
        }
      }
      rows.push(row);
    }
  }
  return rows;
}

async function buildFallbackRows(
  text: string,
  search: NonNullable<LocalMeddraChatDeps['search']>,
  signal?: AbortSignal,
): Promise<MeddraLltRow[]> {
  const segments = contentSegments(text);
  const rows: MeddraLltRow[] = [];
  let explicitIndex = 0;
  for (const [index, segment] of segments.entries()) {
    if (signal?.aborted) break;
    const original = stripMeddraBoilerplate(segment.quote).replace(/\s+/g, ' ').trim();
    if (!original || looksLikeMeddraHeaderSegment(original)) continue;
    const codes = explicitCodesForPureLine(segment.quote);
    if (codes.length > 0) {
      for (const code of codes) {
        const context: MeddraRowBuildContext = {
          original: code,
          role: 'general',
          idPrefix: `fallback-code:${explicitIndex++}`,
          search,
          signal,
        };
        rows.push(...(await buildRowsForExplicitCode(code, code, context)));
      }
      continue;
    }
    const mixedCodes = extractMeddraCodes(segment.quote);
    if (mixedCodes.length > 0) {
      rows.push(...(await buildMixedCodeRows(segment, mixedCodes, search, signal, `fallback-mixed:${explicitIndex++}`)));
      continue;
    }
    const context: MeddraRowBuildContext = {
      original,
      role: 'general',
      decision: 'defer',
      idPrefix: `fallback:${index}`,
      search,
      signal,
    };
    rows.push(needsCheckRow(context, '확인 필요'));
  }
  return dedupeMeddraRows(rows);
}

function actionFromRows(args: {
  rows: MeddraLltRow[];
  status: MeddraStatus;
  terms: string[];
  fromCurrentCase: boolean;
  notes: string[];
  metaNote?: string;
  aiInterpreted: boolean;
}): ContextualMeddraChatAction {
  const rows = dedupeMeddraRows(args.rows);
  const title = meddraStatusTitle(args.status);
  const scopePrefix = args.fromCurrentCase ? '현재 보고서의 이상반응/진단 항목을 기준으로 조회했어요.\n' : '';
  const notes = [
    ...(args.metaNote ? [args.metaNote] : []),
    ...(args.notes.length > 0 && rows.length === 0 ? args.notes : []),
  ].filter(Boolean);
  const footer = `${scopePrefix}${MEDDRA_UNMODIFIED_FOOTER}`;
  const reply = buildMeddraChatReplyText({ title, rows, footer, notes });
  const matched = rows.some((row) => Boolean(row.code) && row.note !== '유사 후보');
  const record: MeddraChatRecord = {
    outcome: matched ? 'matched' : 'no-match',
    terms: args.terms,
    fromCurrentCase: args.fromCurrentCase,
    items: rows.length > 0
      ? Array.from(new Set(rows.map((row) => row.original))).map((original) => ({
          input: original,
          matched: rows.some((row) => row.original === original && Boolean(row.code)),
        }))
      : [],
  };
  return {
    reply,
    meta: args.aiInterpreted ? '로컬 MedDRA 조회 · AI 용어 해석' : '로컬 MedDRA 조회',
    meddra: record,
    meddraTable: buildMeddraChatTable({ title, rows, footer, notes }),
  };
}

/**
 * Resolves a contextual MedDRA chat request: the model receives the full original text
 * with segment IDs and the user's request, and every returned concept is validated against
 * the exact quoted segment before the app resolves codes from the local dictionary.
 */
export async function resolveContextualMeddraChat(
  text: string,
  _curCase: AdrCase,
  deps: ContextualMeddraChatDeps = {},
): Promise<ContextualMeddraChatAction> {
  const getStatus = deps.getStatus ?? getMeddraStatusSafe;
  const search = deps.search ?? searchMeddraSafe;
  const status = await getStatus();
  if (!status) return meddraUnavailableAction();
  if (status.totalCount === 0) return meddraNoIndexAction();
  const fromCurrentCase = Boolean(deps.fromCurrentCase);
  const terms = deps.terms ? deps.terms.filter(Boolean) : [];
  const segments = buildMeddraSourceSegments([{ label: '입력', text }]);
  if (segments.length === 0) {
    return meddraNoTermsAction(status, fromCurrentCase);
  }

  if (!deps.interpretContextWithAi) {
    const rows = await buildFallbackRows(text, search, deps.signal);
    return actionFromRows({
      rows,
      status,
      terms,
      fromCurrentCase,
      notes: [],
      metaNote: FALLBACK_NOTE,
      aiInterpreted: false,
    });
  }

  const { systemPrompt, userPrompt } = buildMeddraInterpretationPrompt({
    requestText: text,
    segments,
    status,
    extraContext: deps.extraContext,
    scope: 'chat',
  });
  let response: MeddraInterpretationResponse | null = null;
  try {
    response = await deps.interpretContextWithAi({
      systemPrompt,
      userPrompt,
      signal: deps.signal,
    });
  } catch {
    response = null;
  }
  if (deps.signal?.aborted) {
    return {
      reply: 'MedDRA 조회를 중단했습니다.',
      meta: '로컬 MedDRA 조회',
    };
  }
  if (!response) {
    const rows = await buildFallbackRows(text, search, deps.signal);
    return actionFromRows({
      rows,
      status,
      terms,
      fromCurrentCase,
      notes: [],
      metaNote: FALLBACK_NOTE,
      aiInterpreted: false,
    });
  }

  const drugNames = [
    ..._curCase.suspectRows.map((row) => row.drug),
    ..._curCase.concomRows.map((row) => row.drug),
  ].filter((name) => name.trim());
  const validated = validateMeddraInterpretation(response, segments, { drugNames });
  if (response.items.length > 0 && validated.concepts.length === 0 && validated.rejectedCount > 0) {
    const fallback = await buildFallbackRows(text, search, deps.signal);
    return actionFromRows({
      rows: fallback,
      status,
      terms,
      fromCurrentCase,
      notes: [],
      metaNote: FALLBACK_NOTE,
      aiInterpreted: false,
    });
  }

  const rows: MeddraLltRow[] = [];
  const addressedSegmentIds = new Set<string>();
  for (const concept of validated.concepts) addressedSegmentIds.add(concept.spanId);
  for (const segment of validated.rejectedSegments) addressedSegmentIds.add(segment.id);
  const explicitCodeSegments = new Map<string, string[]>();
  const mixedCodeSegments = new Map<string, string[]>();
  for (const segment of segments) {
    const pureCodes = explicitCodesForPureLine(segment.quote);
    if (pureCodes.length > 0) {
      explicitCodeSegments.set(segment.id, pureCodes);
      continue;
    }
    const mixedCodes = extractMeddraCodes(segment.quote);
    if (mixedCodes.length > 0) mixedCodeSegments.set(segment.id, mixedCodes);
  }
  let explicitIndex = 0;
  for (const segment of segments) {
    const codes = explicitCodeSegments.get(segment.id);
    if (!codes) continue;
    addressedSegmentIds.add(segment.id);
    for (const code of codes) {
      if (deps.signal?.aborted) break;
      const context: MeddraRowBuildContext = {
        original: code,
        role: 'general',
        idPrefix: `explicit:${explicitIndex++}`,
        search,
        signal: deps.signal,
      };
      rows.push(...(await buildRowsForExplicitCode(code, code, context)));
    }
  }
  for (const segment of segments) {
    const codes = mixedCodeSegments.get(segment.id);
    if (!codes) continue;
    addressedSegmentIds.add(segment.id);
    const strippedNorm = normalizeMeddraEvidenceText(strippedMixedLineText(segment.quote));
    const targetedConcepts = validated.concepts.filter(
      (concept) =>
        concept.spanId === segment.id &&
        (extractMeddraCodes(concept.quote).length > 0
          || (strippedNorm && normalizeMeddraEvidenceText(concept.quote) === strippedNorm)),
    );
    if (
      targetedConcepts.length > 0 &&
      targetedConcepts.every((concept) => concept.decision === 'exclude' || concept.decision === 'context')
    ) {
      continue;
    }
    const deferConcept = targetedConcepts.find((concept) => concept.decision === 'defer');
    const overrideDecision = deferConcept
      ? { decision: 'defer' as const, note: deferConcept.note || '모델 보류 — 확인 필요' }
      : undefined;
    rows.push(...(await buildMixedCodeRows(segment, codes, search, deps.signal, `mixed:${explicitIndex++}`, overrideDecision)));
  }
  const conceptsOrder: ValidatedMeddraConcept[] = validated.concepts;
  const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
  for (const [index, concept] of conceptsOrder.entries()) {
    if (deps.signal?.aborted) break;
    if (explicitCodeSegments.has(concept.spanId)) continue;
    if (mixedCodeSegments.has(concept.spanId)) {
      const seg = segmentById.get(concept.spanId);
      const conceptNorm = normalizeMeddraEvidenceText(concept.quote);
      const strippedNorm = seg ? normalizeMeddraEvidenceText(strippedMixedLineText(seg.quote)) : '';
      if (extractMeddraCodes(concept.quote).length > 0 || (strippedNorm && conceptNorm === strippedNorm)) {
        continue;
      }
    }
    if (concept.decision === 'context' || concept.decision === 'exclude') continue;
    const role = concept.role === 'indication' ? 'general' : concept.role;
    const context: MeddraRowBuildContext = {
      original: concept.quote,
      role,
      decision: concept.decision,
      idPrefix: `ctx:${index}`,
      search,
      signal: deps.signal,
      note: concept.note,
      sourceLabel: concept.sourceLabel,
      ...(concept.targetDrug ? { targetDrug: concept.targetDrug } : {}),
    };
    if (concept.decision === 'defer' && concept.queries.length === 0) {
      rows.push(needsCheckRow(context, concept.note ?? '확인 필요'));
      continue;
    }
    if (concept.decision === 'lookup' && concept.queries.length === 0) {
      rows.push(unmatchedRow(context, '검색어 없음'));
      continue;
    }
    const built = await buildRowsForQueries(concept.queries, context);
    rows.push(...built);
  }
  for (const [index, segment] of validated.rejectedSegments.entries()) {
    const context: MeddraRowBuildContext = {
      original: segment.quote,
      role: 'general',
      decision: 'defer',
      idPrefix: `rejected:${index}`,
      search,
      signal: deps.signal,
      note: '원문 인용 검증 실패 — 확인 필요',
    };
    rows.push(needsCheckRow(context, '원문 인용 검증 실패 — 확인 필요'));
  }
  for (const [index, segment] of segments.entries()) {
    if (addressedSegmentIds.has(segment.id)) continue;
    const cleaned = stripMeddraBoilerplate(segment.quote).replace(/\s+/g, ' ').trim();
    if (!cleaned || isMeddraInstructionOnly(cleaned)) continue;
    if (looksLikeMeddraHeaderSegment(cleaned)) continue;
    if (/[?？]\s*$/.test(cleaned) || /(?:무슨|뭐|어떤|알려|설명|뜻|의미)/.test(cleaned)) continue;
    const context: MeddraRowBuildContext = {
      original: segment.quote,
      role: 'general',
      decision: 'defer',
      idPrefix: `omitted:${index}`,
      search,
      signal: deps.signal,
      note: '모델 응답에서 다루지 않음 — 확인 필요',
    };
    rows.push(needsCheckRow(context, '모델 응답에서 다루지 않음 — 확인 필요'));
  }
  const enriched = await attachMeddraPtTerms(dedupeMeddraRows(rows), search, deps.signal);
  const matchedTerms = Array.from(new Set(enriched.map((row) => row.original)));
  return actionFromRows({
    rows: enriched,
    status,
    terms: matchedTerms.length > 0 ? matchedTerms : terms,
    fromCurrentCase,
    notes: validated.notes,
    aiInterpreted: true,
  });
}

export { parseMeddraInterpretation };
export type { MeddraTermRole } from '../types/meddra';
export { MEDDRA_REVIEW_ROLE_ORDER };
