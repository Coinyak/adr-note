import { drugNameMatches } from '../../utils/drugNameMatch';
import { buildDrugIdentityIndex } from './drugIdentity';
import { deriveKnownDrugs } from './numericEvidence';

/** 처방 목록에서 시각 뒤에 붙는 투여 표시. `21:00/Y(간호사)`는 투여, `21:00/X(간호사)`는 미투여다. */
const MARK_RE = /\b\d{1,2}:\d{2}\/([XY])\b/g;

/**
 * 이 약의 줄에 적힌 투여 표시를 원문 전체에서 모은다. 형식이 정해진 표시만 읽는다. `투여함`·`거부`·`먹었다고 함` 같은
 * 서술은 뜻을 짐작해야 하므로 AI에게 맡기고, 여기에 낱말을 더하지 않는다. 표시가 없으면 모르는 것이다.
 */
export function administrationMarks(sourceText: string, drug: string, citedLines: readonly string[] = []): Set<string> {
  const marked = sourceText.split(/\r?\n/).filter((line) => line.search(MARK_RE) >= 0);
  const names = marked.length === 0 ? [] : [...deriveKnownDrugs([{ drug }]), ...buildDrugIdentityIndex({ sourceText, knownDrugs: [drug] }).knownMatchTerms];
  const lines = marked.filter((line) => names.some((name) => drugNameMatches(line, name)));
  return new Set([...lines, ...citedLines].flatMap((line) => [...line.matchAll(MARK_RE)].map((mark) => mark[1])));
}

/** 미투여 표시만 있고 투여 표시는 한 번도 없다. */
export const isOnlyMarkedNotGiven = (marks: ReadonlySet<string>): boolean => marks.has('X') && !marks.has('Y');
