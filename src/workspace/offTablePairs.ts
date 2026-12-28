/**
 * AI의 쌍이 표의 행과 이름이 다를 때의 처리. 표에 행이 하나뿐이라 분명한 경우만 그 행에 붙이고,
 * 나머지는 AI가 적은 이름 그대로 별도 쌍으로 보인다. 어느 경우에도 AI 판단을 버리거나 표에 행을 만들지 않는다.
 */
import { snapshotRawAiItems } from '../domain/causalityScoring';
import { NO_ANSWER_OVERRIDES } from '../domain/clinicalFactAuthority';
import { isOffTablePair } from '../domain/gradeStatus';
import { summaryConflict } from '../domain/summaryValidity';
import type { AdrCase, PairEval } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { resolvePairScale } from './pairScale';

/** 방금 AI가 답했거나 표 밖 쌍으로 저장한 것 가운데 AI 값이 있는 쌍. 표를 고쳐 이름이 달라진 옛 평가는 이어 쓰지 않는다. */
const isFreshAiPair = (pair: PairEval) => (pair.id.startsWith('ai_pair_') || isOffTablePair(pair))
  && Boolean([pair.aiWho, pair.aiKor, pair.aiNaranjo].some((value) => value && value !== '미평가')
    || pair.aiKorItems || pair.aiNaranjoItems);

const isLockedPair = (pair: PairEval) => Boolean(pair.whoLocked
  || [...(pair.korItems ?? []), ...(pair.naranjoItems ?? [])].some((item) => item.locked));

/** 표의 이상반응 이름과 약 이름. 행 순서나 같은 이름의 행 수, 날짜·용량이 바뀌어도 같다. */
export function tableNamesOf(c: AdrCase, normalize: (value: string) => string) {
  const names = (values: string[]) => [...new Set(values.filter((value) => !isPlaceholderText(value)).map(normalize))].sort();
  const terms = names(c.adrRows.map((row) => row.term));
  const drugs = names([...c.suspectRows, ...c.concomRows].map((row) => row.drug));
  return { terms, drugs, key: JSON.stringify([terms, drugs]) };
}

export function splitOffTablePairs(
  c: AdrCase,
  pairs: readonly PairEval[],
  normalize: (value: string) => string,
  findDrug: (pairDrug: string) => unknown,
): { rowPairs: PairEval[]; offTable: PairEval[]; tableNames: string } {
  const terms = [...new Map(c.adrRows.filter((row) => !isPlaceholderText(row.term)).map((row) => [normalize(row.term), row.term])).entries()];
  const singleSuspect = c.suspectRows.filter((row) => !isPlaceholderText(row.drug)).length === 1;
  const fits = (pair: PairEval) => terms.some(([key]) => key === normalize(pair.term))
    && (pair.drug ? Boolean(findDrug(normalize(pair.drug))) : singleSuspect);
  const aiTerms = new Set(pairs.filter(isFreshAiPair).map((pair) => normalize(pair.term)));
  const tableNames = tableNamesOf(c, normalize).key;
  const rowPairs: PairEval[] = [];
  const offTable: PairEval[] = [];
  for (const pair of pairs) {
    if (fits(pair)) {
      rowPairs.push(pair);
    } else if (isOffTablePair(pair)) {
      // 새 답이 아닌 표 밖 쌍은 표 이름이 그대로일 때만 잇는다. 행 쌍이 행과 함께 지워지는 것과 같다.
      const unchanged = pair.tableNames === undefined || pair.tableNames === tableNames;
      if (unchanged && (isFreshAiPair(pair) || isLockedPair(pair))) offTable.push(pair);
    } else if (!isFreshAiPair(pair)) {
      rowPairs.push(pair);
    } else {
      // 이상반응 행도 AI가 말한 이상반응도 하나뿐이고 한 이름이 다른 이름을 품으면 같은 반응의 다른 표기다.
      const [key, term] = terms.length === 1 && aiTerms.size === 1 ? terms[0] : ['', ''];
      const own = normalize(pair.term);
      const renamed = key && (key.includes(own) || own.includes(key)) ? { ...pair, term } : null;
      if (renamed && fits(renamed)) rowPairs.push(renamed);
      else offTable.push(pair);
    }
  }
  return { rowPairs, offTable, tableNames };
}

/** 표 밖 쌍은 규칙 계산 없이 AI가 쓴 값과 평가자 잠금만 담는다. */
export function offTablePairEval(pair: PairEval, index: number, tableNames: string): PairEval {
  // 잠근 값은 평가자의 것이므로 AI 등급으로 옮기지 않는다.
  const aiWho = pair.aiWho ?? (pair.whoLocked ? '' : pair.who);
  const scale = (kind: 'kor' | 'naranjo') => {
    const items = kind === 'kor' ? pair.korItems : pair.naranjoItems;
    const raw = snapshotRawAiItems((kind === 'kor' ? pair.aiKorItems : pair.aiNaranjoItems) ?? items, kind);
    const summary = (kind === 'kor' ? pair.aiKor ?? pair.kor : pair.aiNaranjo ?? pair.naranjo) || '미평가';
    const shown = resolvePairScale({
      kind, aiItems: raw, aiSummary: summary, locked: items?.filter((item) => item.locked),
      overrides: NO_ANSWER_OVERRIDES, hasAiPairResponse: true, rule: { summary: '미평가' },
    });
    return { raw, summary, shown };
  };
  const kor = scale('kor');
  const naranjo = scale('naranjo');
  const conflict = summaryConflict(kor.shown.items ? '' : kor.shown.summary, naranjo.shown.items ? '' : naranjo.shown.summary);
  return {
    ...(conflict ? { gradeConflict: conflict, scaleConflict: conflict } : {}),
    id: `off_${index}_${pair.term}`,
    tableNames,
    term: pair.term,
    drug: pair.drug,
    who: (pair.whoLocked ? pair.who : aiWho) || '미평가',
    ...(aiWho && aiWho !== '미평가' ? { aiWho } : {}),
    ...(pair.whoLocked ? { whoLocked: true } : {}),
    aiKor: kor.summary,
    aiNaranjo: naranjo.summary,
    ...(kor.raw ? { aiKorItems: kor.raw } : {}),
    ...(naranjo.raw ? { aiNaranjoItems: naranjo.raw } : {}),
    kor: kor.shown.summary,
    naranjo: naranjo.shown.summary,
    ctcae: pair.ctcae || '미평가',
    sae: pair.sae ?? '',
    outcome: pair.outcome ?? '',
    source: 'ai',
    korItems: kor.shown.items,
    naranjoItems: naranjo.shown.items,
  };
}
