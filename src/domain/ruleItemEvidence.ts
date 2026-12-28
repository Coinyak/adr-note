/** 규칙 문항의 근거 문구. 표에 적힌 값만 쓰고, 여러 행의 값을 이어 붙여 없는 근거를 만들지 않는다. */
import type { AdrCase } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { extractCaseContext, type CaseSummaryContext } from './evalContext';

export interface RuleItemContext extends CaseSummaryContext {
  /** 중단 후 호전 문항을 양성으로 둘 수 없는 이유. 표를 보지 않는 호출이면 빈 값이다. */
  noDechallenge: string;
}

export function ruleItemContext(curCase?: AdrCase): RuleItemContext {
  const ctx = extractCaseContext(curCase);
  if (!curCase) return { ...ctx, noDechallenge: '' };
  const suspects = curCase.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  const adrs = curCase.adrRows.filter((row) => !isPlaceholderText(row.term));
  // 행이 여럿이면 어느 쌍의 값인지 알 수 없으므로 이름과 칸을 이어 붙이지 않는다.
  const onePair = suspects.length <= 1 && adrs.length <= 1;
  const action = onePair ? suspects[0]?.action?.trim() ?? '' : '';
  const outcome = onePair ? adrs[0]?.outcome?.trim() ?? '' : '';
  const noDechallenge = !action || !outcome ? '감량·중단 뒤 경과 기록 없음'
    : action === '용량변경없음' ? '용량 변경 없음' : '';
  return {
    ...ctx,
    suspectNames: onePair ? ctx.suspectNames : '의심약물',
    adrNames: onePair ? ctx.adrNames : '이상반응',
    firstAction: action,
    outcomeText: outcome,
    noDechallenge,
  };
}
