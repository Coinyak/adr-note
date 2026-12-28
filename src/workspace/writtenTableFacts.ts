import type { AdrCase } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { resolveRepresentativeRows } from './pairEvaluation';

/** 이름과 칸에 적힌 글자 그대로의 값. 빈 칸은 만들지 않는다. */
type WrittenEntry = [label: string, value: string];

export interface WrittenTableFactsView {
  /** 대표 쌍을 정하지 못해 값을 붙이지 않았는지. */
  ambiguous: boolean;
  entries: WrittenEntry[];
}

const written = (entries: WrittenEntry[]) => entries.filter(([, value]) => value.trim().length > 0);
const names = (values: string[]) => [...new Set(values.filter((value) => !isPlaceholderText(value)))].join(', ');

/** 평가 창에 보여 줄 표의 내용. 판단하는 말을 덧붙이지 않는다. */
export function writtenTableFacts(c: AdrCase): WrittenTableFactsView {
  const pairs = c.evalSummary.pairEvals ?? [];
  const adrs = c.adrRows.filter((row) => !isPlaceholderText(row.term));
  const suspects = c.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  const single = adrs.length <= 1 && suspects.length <= 1 && pairs.length <= 1;
  const rows = resolveRepresentativeRows(c, pairs) ?? (single ? { adr: adrs[0], suspect: suspects[0] } : null);
  if (!rows) {
    return {
      ambiguous: true,
      entries: written(pairs.length > 0
        ? pairs.map((pair): WrittenEntry => ['쌍', [pair.drug, pair.term].filter(Boolean).join(' — ')])
        : [['이상반응', names(adrs.map((row) => row.term))], ['의심약', names(suspects.map((row) => row.drug))]]),
    };
  }
  const { adr, suspect } = rows;
  return {
    ambiguous: false,
    entries: written([
      ['이상반응', adr?.term ?? ''],
      ['발현일', adr?.startDate ?? ''],
      ['경과', adr?.outcome ?? ''],
      ['의약품', suspect?.drug ?? ''],
      ['용량', [suspect?.dose, suspect?.doseNote && `(${suspect.doseNote})`].filter(Boolean).join(' ')],
      ['투여 시작일', suspect?.startDate ?? ''],
      ['투여 종료일', suspect?.endDate ?? ''],
      ['투여 조치', suspect?.action ?? ''],
      ['재투여', suspect?.rechallenge ?? ''],
      ['병용약', names(c.concomRows.map((row) => row.drug).filter((drug) => drug !== suspect?.drug))],
    ]),
  };
}
