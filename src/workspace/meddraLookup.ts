import type { AdrCase, ChatMessage, MeddraChatRecord } from '../types/adr';
import type { MeddraChatTable, MeddraLltRow } from '../types/meddra';
import {
  getMeddraStatusSafe,
  searchMeddraSafe,
  type MeddraSearchHit,
  type MeddraStatus,
} from '../services/tauri/meddra';
import { extractMeddraCodes, extractMeddraLookupTerms, type LocalChatAction } from '../domain/chatActions';
import { dedupeMeddraRows } from '../domain/meddraTable';
import { lookupMeddraItemForChat, type MeddraSearcher } from './meddraQueryLookup';
import type { BilingualMeddraHit, ChatMeddraLookupItem } from './meddraTypes';
import { findStemMeddraCandidates } from './meddraStem';
import {
  buildMeddraAiExpansionPrompt,
  parseMeddraAiExpansion,
  type MeddraAiExpansionConcept,
  type MeddraAiExpansionSuggestion,
  type MeddraAiExpander,
} from './meddraAiExpansion';
import {
  attachMeddraPtTerms,
  buildRowsForLookupItem,
  buildRowsForQueries,
  buildRowsForExplicitCode,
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
import { lookupMeddraForTerms, enrichCaseMeddra, enrichAdrRowsWithMeddra, pickAutoMeddraHit, type AutoMeddraMatch } from './meddraAutoMatch';
export {
  formatMeddraVerificationNote,
  verifyMeddraCodesInReply,
  type MeddraReplyCodeCheck,
} from './meddraVerification';

export { lookupMeddraForTerms, enrichCaseMeddra, enrichAdrRowsWithMeddra, pickAutoMeddraHit };
export { lookupMeddraItemForChat };
export { buildMeddraAiExpansionPrompt, parseMeddraAiExpansion };
export type { AutoMeddraMatch, BilingualMeddraHit, ChatMeddraLookupItem, MeddraAiExpansionConcept, MeddraAiExpansionSuggestion, MeddraAiExpander };
export type { MeddraSearcher };

export interface LocalMeddraChatDeps {
  getStatus?: () => Promise<MeddraStatus | null>;
  search?: MeddraSearcher;
  expandUnmatchedWithAi?: MeddraAiExpander;
  signal?: AbortSignal;
  /** 후속 질문 라우터가 확인한 검색어. 있으면 메시지 본문 재추출 대신 이 값을 쓴다. */
  terms?: string[];
  fromCurrentCase?: boolean;
  recentMessages?: readonly ChatMessage[];
}

export interface LocalMeddraChatAction extends LocalChatAction {
  meddraTable?: MeddraChatTable;
}

function normalizeSuggestionKey(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function rowsHaveDictionaryHit(rows: readonly MeddraLltRow[]): boolean {
  return rows.some((row) => Boolean(row.code) && row.note !== '유사 후보' && row.note !== '철자 보정 후보');
}

/**
 * Resolves a direct MedDRA lookup against the local SQLite `meddra_llt` table without calling
 * web search or modifying the active report. Local rows always preserve the user's original
 * phrase in the first column; unmatched shorthand may use the low-effort Stage-2 expander.
 */
export async function resolveLocalMeddraChat(
  text: string,
  curCase: AdrCase,
  deps: LocalMeddraChatDeps = {},
): Promise<LocalMeddraChatAction> {
  const getStatus = deps.getStatus ?? getMeddraStatusSafe;
  const search = deps.search ?? searchMeddraSafe;
  const status = await getStatus();
  if (!status) return meddraUnavailableAction();
  if (status.totalCount === 0) return meddraNoIndexAction();

  const extracted = deps.terms
    ? { terms: deps.terms.filter(Boolean), fromCurrentCase: Boolean(deps.fromCurrentCase) }
    : extractMeddraLookupTerms(text, curCase);
  const { terms, fromCurrentCase } = extracted;
  if (terms.length === 0) return meddraNoTermsAction(status, fromCurrentCase);

  const signal = deps.signal;
  const results: ChatMeddraLookupItem[] = [];
  const rowsByTerm = new Map<string, MeddraLltRow[]>();
  const matchedInputs = new Set<string>();

  for (const [index, term] of terms.entries()) {
    if (signal?.aborted) break;
    const trimmed = term.trim();
    const idPrefix = `local:${index}`;
    if (/^\d{8}$/.test(trimmed)) {
      const built = await buildRowsForExplicitCode(trimmed, trimmed, {
        original: trimmed,
        role: 'general',
        idPrefix,
        search,
        signal,
      });
      rowsByTerm.set(term, built);
      if (built.some((row) => Boolean(row.code))) matchedInputs.add(term);
      results.push({ input: term, candidates: [] });
      continue;
    }
    const item = await lookupMeddraItemForChat(term, search, signal);
    results.push(item);
    if (item.exact) matchedInputs.add(term);
    rowsByTerm.set(
      term,
      buildRowsForLookupItem(item, { original: term, role: 'general', idPrefix, search, signal }),
    );
  }

  const unmatched = results.filter(
    (item) =>
      !item.exact &&
      !item.ambiguousCandidates &&
      extractMeddraCodes(item.input).length === 0,
  );
  const aiHandledInputs = new Set<string>();
  let usedAiInterpretation = false;

  if (unmatched.length > 0 && deps.expandUnmatchedWithAi && !signal?.aborted) {
    try {
      const suggestions = await deps.expandUnmatchedWithAi(
        unmatched.map((item) => ({ input: item.input, candidates: item.candidates })),
        status,
        signal,
      );
      if (suggestions && suggestions.length > 0 && !signal?.aborted) {
        usedAiInterpretation = true;
        const suggestionByKey = new Map<string, MeddraAiExpansionSuggestion>();
        for (const suggestion of suggestions) {
          const key = normalizeSuggestionKey(suggestion.input);
          if (key && !suggestionByKey.has(key)) suggestionByKey.set(key, suggestion);
        }
        for (const [resultIndex, item] of results.entries()) {
          if (!unmatched.includes(item)) continue;
          const matchedSuggestion = suggestionByKey.get(normalizeSuggestionKey(item.input));
          if (!matchedSuggestion) continue;
          const aiRows: MeddraLltRow[] = [];
          for (const [conceptIndex, concept] of matchedSuggestion.concepts.entries()) {
            const context: MeddraRowBuildContext = {
              original: item.input,
              role: 'general',
              decision: 'lookup',
              idPrefix: `ai:${resultIndex}:${conceptIndex}`,
              search,
              signal,
            };
            aiRows.push(...(await buildRowsForQueries(concept.queries, context)));
          }
          if (aiRows.some((row) => Boolean(row.code))) {
            rowsByTerm.set(item.input, aiRows);
            aiHandledInputs.add(item.input);
            if (aiRows.some((row) => row.code && row.note !== '유사 후보' && row.note !== '철자 보정 후보')) {
              matchedInputs.add(item.input);
            }
          }
        }
      }
    } catch {
      if (signal?.aborted) {
        return {
          reply: 'MedDRA 조회를 중단했습니다.',
          meta: '로컬 MedDRA 조회',
        };
      }
    }
  }

  for (const [index, item] of results.entries()) {
    if (signal?.aborted) break;
    if (item.exact || item.candidates.length > 0 || aiHandledInputs.has(item.input)) continue;
    const currentRows = rowsByTerm.get(item.input) ?? [];
    if (currentRows.some((row) => Boolean(row.code))) continue;
    const stemHits = await findStemMeddraCandidates(item.input, search, signal);
    if (stemHits.length === 0) continue;
    const context: MeddraRowBuildContext = {
      original: item.input,
      role: 'general',
      idPrefix: `stem:${index}`,
      search,
      signal,
    };
    const stemRows: MeddraLltRow[] = stemHits.slice(0, 4).map((hit, offset) => ({
      id: `${context.idPrefix}:${offset}`,
      original: item.input,
      code: hit.code,
      koName: hit.koTerm?.trim() || undefined,
      enName: hit.enTerm?.trim() || undefined,
      ...(hit.ptCode ? { ptCode: hit.ptCode } : {}),
      status: 'candidate',
      role: 'general',
      note: '유사 후보',
      groupKey: `${item.input}\u241fgeneral\u241f`,
    }));
    rowsByTerm.set(item.input, stemRows);
  }

  const orderedRows = terms.flatMap((term) => rowsByTerm.get(term) ?? []);
  const deduped = dedupeMeddraRows(orderedRows);
  const rows = await attachMeddraPtTerms(deduped, search, signal);

  const title = meddraStatusTitle(status);
  const hasUnmatchedRemaining = rows.some((row) => !row.code);
  const scopeNote = fromCurrentCase ? '현재 보고서의 이상반응/진단 항목을 기준으로 조회했어요.' : '';
  const englishDbNote =
    hasUnmatchedRemaining && status.koCount > 0 && status.enCount === 0
      ? `참고: 현재 로컬 DB에 한국어 MedDRA만 ${status.koCount.toLocaleString()}건 등록되어 있어 영문 전용 용어가 일치하지 않을 수 있습니다. 영문 \`llt.asc\`를 추가 임포트하면 영문 조회도 바로 일치합니다.`
      : '';
  const notes = [scopeNote, englishDbNote].filter(Boolean);
  const reply = buildMeddraChatReplyText({ title, rows, footer: MEDDRA_UNMODIFIED_FOOTER, notes });
  const meddraTable = buildMeddraChatTable({ title, rows, footer: MEDDRA_UNMODIFIED_FOOTER, notes });

  const items = results.map((item) => ({ input: item.input, matched: matchedInputs.has(item.input) }));
  const record: MeddraChatRecord = {
    outcome: items.some((item) => item.matched) ? 'matched' : 'no-match',
    terms,
    fromCurrentCase,
    items,
  };

  return {
    reply,
    meta: usedAiInterpretation ? '로컬 MedDRA 조회 · AI 용어 해석' : '로컬 MedDRA 조회',
    meddra: record,
    meddraTable,
  };
}

export { rowsHaveDictionaryHit };
export type { MeddraSearchHit };
