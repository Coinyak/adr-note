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
import { classifyDrugMatch } from '../utils/drugNameMatch';
import { resolvePairScale } from './pairScale';

/** 방금 AI가 답했거나 표 밖 쌍으로 저장한 것 가운데 AI 값이 있는 쌍. 표를 고쳐 이름이 달라진 옛 평가는 이어 쓰지 않는다. */
const isFreshAiPair = (pair: PairEval) => (pair.id.startsWith('ai_pair_') || isOffTablePair(pair))
  && Boolean([pair.aiWho, pair.aiKor, pair.aiNaranjo].some((value) => value && value !== '미평가')
    || pair.aiKorItems || pair.aiNaranjoItems);

export const isLockedPair = (pair: PairEval) => Boolean(pair.whoLocked
  || [...(pair.korItems ?? []), ...(pair.naranjoItems ?? [])].some((item) => item.locked));

/** 표의 이상반응 이름과 약 이름. 행 순서나 같은 이름의 행 수, 날짜·용량이 바뀌어도 같다. */
export function tableNamesOf(c: AdrCase, normalize: (value: string) => string) {
  const names = (values: string[]) => [...new Set(values.filter((value) => !isPlaceholderText(value)).map(normalize))].sort();
  const terms = names(c.adrRows.map((row) => row.term));
  const drugs = names([...c.suspectRows, ...c.concomRows].map((row) => row.drug));
  return { terms, drugs, key: JSON.stringify([terms, drugs]) };
}

/**
 * 표 밖 쌍을 이어 쓸지 판단한다. 쌍 자신의 대상 행이 사라지거나 마지막 약·반응이 사라지면 제거하고,
 * 무관한 제3의 약·반응이 편집되거나 대상 약 행이 정확한 함량으로 복귀한 경우에는 보존한다.
 */
export function retainsOffTablePair(
  pair: Pick<PairEval, 'term' | 'drug' | 'tableNames'>,
  current: ReturnType<typeof tableNamesOf>,
  normalize: (value: string) => string,
): boolean {
  if (pair.tableNames === undefined || pair.tableNames === current.key) return true;
  try {
    const previous: unknown = JSON.parse(pair.tableNames);
    if (!Array.isArray(previous) || previous.length !== 2 || !Array.isArray(previous[0]) || !Array.isArray(previous[1])) {
      return false;
    }
    const prevTerms = previous[0].filter((item): item is string => typeof item === 'string').map(normalize);
    const prevDrugs = previous[1].filter((item): item is string => typeof item === 'string').map(normalize);
    const pairTerm = normalize(pair.term || '');
    const pairDrug = normalize(pair.drug || '');
    const termNow = Boolean(pairTerm) && current.terms.includes(pairTerm);
    const termWasInPrev = Boolean(pairTerm) && prevTerms.includes(pairTerm);
    const termRetained = termNow || (!termWasInPrev && (prevTerms.length === 0 || prevTerms.some((name) => current.terms.includes(name))));
    const hasExactDrug = (list: readonly string[], target: string) =>
      Boolean(target) && list.some((name) => classifyDrugMatch(name, target) === 'exact');
    const drugNow = hasExactDrug(current.drugs, pairDrug);
    const drugWasInPrev = hasExactDrug(prevDrugs, pairDrug);
    const drugRetained = drugNow || (!drugWasInPrev && (prevDrugs.length === 0 || prevDrugs.some((name) => hasExactDrug(current.drugs, name))));
    return termRetained && drugRetained;
  } catch {
    return false;
  }
}

export function splitOffTablePairs(
  c: AdrCase,
  pairs: readonly PairEval[],
  normalize: (value: string) => string,
  findDrug: (pairDrug: string) => unknown,
  opts?: { preserveUnmatchedLocked?: boolean },
): { rowPairs: PairEval[]; offTable: PairEval[]; tableNames: string } {
  const terms = [...new Map(c.adrRows.filter((row) => !isPlaceholderText(row.term)).map((row) => [normalize(row.term), row.term])).entries()];
  const singleSuspect = c.suspectRows.filter((row) => !isPlaceholderText(row.drug)).length === 1;
  const fits = (pair: PairEval) => terms.some(([key]) => key === normalize(pair.term))
    && (pair.drug ? Boolean(findDrug(normalize(pair.drug))) : singleSuspect);
  const aiTerms = new Set(pairs.filter(isFreshAiPair).map((pair) => normalize(pair.term)));
  const tableNames = tableNamesOf(c, normalize);
  const rowPairs: PairEval[] = [];
  const offTable: PairEval[] = [];
  for (const pair of pairs) {
    if (fits(pair)) {
      rowPairs.push(pair);
    } else if (isOffTablePair(pair)) {
      if ((opts?.preserveUnmatchedLocked && isLockedPair(pair))
        || (retainsOffTablePair(pair, tableNames, normalize) && (isFreshAiPair(pair) || isLockedPair(pair)))) {
        offTable.push(pair);
      }
    } else if (opts?.preserveUnmatchedLocked && isLockedPair(pair)) {
      offTable.push(pair);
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
  return { rowPairs, offTable, tableNames: tableNames.key };
}

/** 표 밖 쌍은 규칙 계산 없이 AI가 쓴 값과 평가자 잠금만 담는다. 없던 AI 원답은 임의로 만들지 않는다. */
export function offTablePairEval(pair: PairEval, index: number, tableNames: string): PairEval {
  const hasKorRaw = Boolean(pair.aiKorItems?.length || pair.aiKor !== undefined);
  const hasNaranjoRaw = Boolean(pair.aiNaranjoItems?.length || pair.aiNaranjo !== undefined);
  const isRuleOnly = pair.source === 'rule' && !pair.aiWho && !hasKorRaw && !hasNaranjoRaw;
  const isFreshIncoming = pair.id.startsWith('ai_pair_');
  // 잠근 값은 평가자의 것이므로 AI 등급으로 옮기지 않는다.
  const aiWho = isRuleOnly ? '' : (pair.aiWho ?? (pair.whoLocked ? '' : pair.who));
  const scale = (kind: 'kor' | 'naranjo') => {
    const items = kind === 'kor' ? pair.korItems : pair.naranjoItems;
    const aiItemsField = kind === 'kor' ? pair.aiKorItems : pair.aiNaranjoItems;
    const aiSummaryField = kind === 'kor' ? pair.aiKor : pair.aiNaranjo;
    const ownSummary = kind === 'kor' ? pair.kor : pair.naranjo;
    const hasRaw = kind === 'kor' ? hasKorRaw : hasNaranjoRaw;
    const raw = isRuleOnly
      ? undefined
      : snapshotRawAiItems(hasRaw ? aiItemsField : (isFreshIncoming ? items : undefined), kind);
    const summary = isRuleOnly
      ? undefined
      : hasRaw
        ? (aiSummaryField || (raw ? undefined : '미평가'))
        : (isFreshIncoming && ownSummary && ownSummary !== '미평가' ? ownSummary : undefined);
    const hasAi = Boolean((aiWho && aiWho !== '미평가') || raw || (summary && summary !== '미평가'));
    if (!hasAi) {
      const keptLocked = items?.filter((item) => item.locked) ?? [];
      return {
        raw: undefined,
        summary: undefined,
        shown: {
          summary: ownSummary && ownSummary !== '미평가' ? ownSummary : '미평가',
          items: keptLocked.length > 0 ? keptLocked : undefined,
          fromAi: false,
        },
      };
    }
    const shown = resolvePairScale({
      kind,
      aiItems: raw,
      aiSummary: summary,
      currentSummary: ownSummary,
      locked: items,
      overrides: NO_ANSWER_OVERRIDES,
      hasAiPairResponse: hasAi,
      rule: { summary: '미평가' },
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
    ...(pair.aiFirstWho ? { aiFirstWho: pair.aiFirstWho } : {}),
    ...(pair.whoLocked ? { whoLocked: true } : {}),
    ...(kor.summary ? { aiKor: kor.summary } : {}),
    ...(naranjo.summary ? { aiNaranjo: naranjo.summary } : {}),
    ...(kor.raw ? { aiKorItems: kor.raw } : {}),
    ...(naranjo.raw ? { aiNaranjoItems: naranjo.raw } : {}),
    kor: kor.shown.summary,
    naranjo: naranjo.shown.summary,
    ctcae: pair.ctcae || '미평가',
    sae: pair.sae ?? '',
    outcome: pair.outcome ?? '',
    source: isRuleOnly ? 'rule' : 'ai',
    korItems: kor.shown.items,
    naranjoItems: naranjo.shown.items,
  };
}
