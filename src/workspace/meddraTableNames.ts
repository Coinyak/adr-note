import { searchMeddraSafe } from '../services/tauri/meddra';
import type { AdrCase, LltName } from '../types/adr';
import { isPlaceholderText } from '../domain/adrUpdate';
import { splitMeddraPhrases } from '../domain/meddraTable';
import { enrichCaseMeddra, type MeddraSearcher } from './meddraAutoMatch';
import { hasHangul } from './meddraFormat';
import { compactMeddraKey } from './meddraLexical';
import { resolveQueryResult } from './meddraRowBuilder';

const phrasesOf = (text: string) => (isPlaceholderText(text) ? [] : splitMeddraPhrases(text));

/** AI가 그 말에 붙인 영문 이름. `Gastro-oesophageal`처럼 붙임표 표기는 사전과 다를 수 있어 뺀 이름도 찾는다. */
function suggestedNames(aiTerms: unknown[]): { quote: string; names: string[] }[] {
  const texts = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((entry): entry is string => typeof entry === 'string');
  return aiTerms.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object').map((entry) => ({
    quote: texts(entry.quote)[0] ?? '',
    names: [...texts(entry.llt), ...texts(entry.queries)].flatMap((name) => (name.includes('-') ? [name, name.replace(/-/g, '')] : [name])),
  }));
}

/**
 * 이상반응과 투여 목적에 쓴 말마다 공식 한글 LLT명과 코드를 찾는다.
 * 적힌 말이 사전의 한 항목과 같으면 그대로 쓴다. 한글 이름은 사전에 없거나 같은 이름에 코드가 여럿인 말이 많으므로,
 * 나머지는 리뷰 AI가 그 말에 붙인 영문 LLT명으로 찾는다. AI의 이름도 로컬 사전에 그대로 있을 때만 받는다.
 */
export async function nameTableTerms(
  c: AdrCase, aiTerms: unknown[], signal?: AbortSignal, search: MeddraSearcher = searchMeddraSafe,
): Promise<AdrCase> {
  const suggestions = suggestedNames(aiTerms);
  const drugRows = [...c.suspectRows, ...c.concomRows];
  const rowCodes = new Map<string, string>();
  for (const [text, code] of [...c.adrRows.map((row) => [row.term, row.meddra]), ...drugRows.map((row) => [row.indication, row.meddraCode])]) {
    const phrases = phrasesOf(text);
    if (phrases.length === 1 && /^\d{8}$/.test(code.trim())) rowCodes.set(phrases[0], code.trim());
  }
  const phrases = [...new Set([...c.adrRows.map((row) => row.term), ...drugRows.map((row) => row.indication)].flatMap(phrasesOf))];

  const exactCodes = async (name: string): Promise<string[]> => [...new Set(
    (await search(name) ?? []).filter((hit) => compactMeddraKey(hit.term) === compactMeddraKey(name)).map((hit) => hit.code),
  )].sort();
  const byCode = async (code: string): Promise<LltName | null> => {
    const hits = (await search(code) ?? []).filter((hit) => hit.code === code);
    const hit = hits.find((entry) => hasHangul(entry.term)) ?? hits[0];
    return hit ? { code, ko: hit.term.trim() } : null;
  };
  const find = async (phrase: string): Promise<LltName | null> => {
    const known = rowCodes.get(phrase);
    if (known) return byCode(known);
    const suggested = suggestions.filter((item) => compactMeddraKey(item.quote) === compactMeddraKey(phrase)).flatMap((item) => item.names);
    const own = await exactCodes(phrase);
    if (own.length === 1) return byCode(own[0]);
    const named: string[] = [];
    for (const name of suggested) {
      if (signal?.aborted) return null;
      const codes = /^\d+$/.test(name.trim()) ? [] : await exactCodes(name);
      if (codes.length === 1) named.push(codes[0]);
    }
    // 같은 한글 이름에 코드가 여럿이면 AI가 뜻을 짚은 코드를, 없으면 가장 앞 번호를 쓴다. 보이는 이름은 어느 쪽이든 적힌 말과 같다.
    const meant = named.find((code) => own.includes(code)) ?? (named.length > 0 ? own[0] ?? named[0] : undefined);
    if (meant) return byCode(meant);
    const { exact, corrected, sameNameCandidates } = await resolveQueryResult(phrase, search, signal);
    return exact && !corrected && sameNameCandidates.length === 0 ? byCode(exact.code) : null;
  };

  const found = await Promise.all(phrases.map(async (phrase) => [phrase, await find(phrase).catch(() => null)] as const));
  const names = Object.fromEntries(found.flatMap(([phrase, name]) => (name ? [[phrase, name] as const] : [])));
  if (signal?.aborted || Object.keys(names).length === 0) return c;
  const only = (text: string) => {
    const own = phrasesOf(text);
    return own.length === 1 ? names[own[0]] : undefined;
  };
  const withCode = <T extends { indication: string; meddraCode: string }>(row: T): T => (
    row.meddraCode.trim() ? row : { ...row, meddraCode: only(row.indication)?.code ?? '' }
  );
  const adrMatches = new Map(c.adrRows.flatMap((row) => {
    const name = only(row.term);
    return name ? [[row.term.trim(), { term: name.ko, code: name.code }] as const] : [];
  }));
  return enrichCaseMeddra({
    ...c, lltNames: { ...c.lltNames, ...names }, suspectRows: c.suspectRows.map(withCode), concomRows: c.concomRows.map(withCode),
  }, adrMatches);
}
