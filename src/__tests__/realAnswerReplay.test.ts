import { describe, expect, test } from 'vitest';
import answers from '../../evals/replay/answers.json';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import { deriveKnownDrugs } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase } from '../types/adr';

/**
 * 앱에서 쓰는 모델이 합성 사례에 실제로 답한 66개를 AI 호출 없이 다시 처리한다.
 * 원문과 대조해 모두 맞다고 확인한 답변이므로, 보류하거나 행을 잃으면 앱의 규칙이 잘못된 것이다.
 */
type Row = Record<string, string> & { drug: string; term: string };
interface Answer { opinion?: string; adrRows?: Row[]; suspectRows?: Row[]; concomRows?: Row[] }
const ANSWERS = answers as unknown as Array<{ id: string; source: string; answer: Answer }>;
const DOSE_RE = /\d[\d,.]*(?:\/\d+)?\s*(?:mg|mcg|g|mL|단위)(?![A-Za-z]|\/dL)/g;

const caseOf = (source: string, over: Partial<AdrCase> = {}): AdrCase => ({ ...createBlankCase(), id: 'replay', isBlank: false, detail: source, ...over });
async function replay(working: AdrCase, answer: Answer) {
  const result = await runReview(working, async () => `\`\`\`adr-update\n${JSON.stringify(answer)}\n\`\`\``);
  if (!result) throw new Error('답변을 읽지 못했습니다.');
  return { ...result, heldKinds: result.held.filter((item) => item.id.startsWith('sp_numeric')).map((item) => item.kind).sort() };
}

test('맞는 답변을 보류하거나 이상반응 행을 잃지 않는다', async () => {
  const problems: string[] = [];
  for (const { id, source, answer } of ANSWERS) {
    const { final, heldKinds } = await replay(caseOf(source), answer);
    const kept = final.adrRows.map((row) => row.term);
    const lost = (answer.adrRows ?? []).filter((row) => !kept.includes(row.term));
    if (heldKinds.length > 0 || lost.length > 0) problems.push(`${id}: 보류 ${heldKinds.join()} / 사라진 행 ${lost.map((row) => row.term).join()}`);
  }
  expect(ANSWERS).toHaveLength(66);
  expect(problems).toEqual([]);
}, 60_000);

/** 의심약·병용약 행이 둘 이상이고 용량이 서로 다른 답변. 용량을 평가자가 표에만 적은 문서로 바꿔 쓴다. */
const TABLE_CASES = ANSWERS.flatMap(({ id, source, answer }) => {
  const doses = [...(answer.suspectRows ?? []), ...(answer.concomRows ?? [])].map((row) => [...(row.dose ?? '').matchAll(DOSE_RE)].map((match) => match[0]));
  const both = (answer.suspectRows ?? []).length > 0 && doses.filter((list) => list.length > 0).length >= 2;
  if (!both) return [];
  const blank = createBlankCase();
  const fill = (rows: Row[] = []) => rows.map((row) => ({ kpicQuery: '', doseNote: '', meddraCode: '', lot: '', note: '', ...row }));
  const table = { suspectRows: fill(answer.suspectRows), concomRows: fill(answer.concomRows) } as unknown as Pick<AdrCase, 'suspectRows' | 'concomRows'>;
  return [{ id, answer, working: { ...blank, ...caseOf(doses.flat().reduce((text, dose) => text.replaceAll(dose, ''), source), table) }, table }];
});

describe('평가자가 표에 적은 용량을 지킨다', () => {
  const dosesOf = (rows: ReadonlyArray<{ dose: string }>) => rows.map((row) => row.dose);

  test.each(TABLE_CASES)('$id: 같은 용량을 쓴 답변은 그대로 두고, 바꾼 답변은 되돌린다', async ({ answer, working, table }) => {
    const same = await replay(working, answer);
    expect(same.heldKinds).toEqual([]);
    expect(dosesOf(same.final.suspectRows)).toEqual(dosesOf(table.suspectRows));

    const rows = [...table.suspectRows, ...table.concomRows].filter((row) => row.dose.match(DOSE_RE));
    const [first, other] = [rows[0], rows.find((row) => row.dose !== rows[0].dose)!];
    const swapped = await replay(working, {
      ...answer,
      suspectRows: answer.suspectRows!.map((row) => (row.drug === first.drug ? { ...row, dose: other.dose.match(DOSE_RE)![0] } : row)),
      opinion: `${deriveKnownDrugs([first])[0]} ${other.dose.match(DOSE_RE)![0]} 투여 후 발생하였다.`,
    });
    expect(swapped.heldKinds).toEqual(['opinion', 'suspect']);
    expect(dosesOf(swapped.final.suspectRows)).toEqual(dosesOf(table.suspectRows));

    const doubled = await replay(working, {
      suspectRows: answer.suspectRows!.map((row) => (row.drug === first.drug ? { ...row, dose: row.dose.replace(/\d+/, (value) => String(Number(value) * 2)) } : row)),
    });
    expect(dosesOf(doubled.final.suspectRows)).toEqual(dosesOf(table.suspectRows));
  });
});

test('일부러 넣은 틀린 값을 잡는 수가 줄지 않는다', () => {
  const later = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 40 * 86_400_000).toISOString().slice(0, 10);
  const times = (raw: string, factor: number, extra = 0) => raw.replace(/\d[\d,.]*/, (value) => String(Number(value.replaceAll(',', '')) * factor + extra));
  const PLANTS: Record<string, { find: RegExp; wrong: (raw: string) => string }> = {
    날짜: { find: /\d{4}-\d{2}-\d{2}/g, wrong: later },
    '없는 용량': { find: DOSE_RE, wrong: (raw) => times(raw, 3, 1) },
    '10배 용량': { find: DOSE_RE, wrong: (raw) => times(raw, 10) },
    '용량 단위': { find: DOSE_RE, wrong: (raw) => raw.replace(/mg$/, 'g') },
  };
  const caught = Object.fromEntries(Object.entries(PLANTS).map(([name, { find, wrong }]) => {
    let hits = 0;
    let total = 0;
    for (const { source, answer } of ANSWERS) {
      const opinion = answer.opinion ?? '';
      for (const match of opinion.matchAll(find)) {
        if (wrong(match[0]) === match[0]) continue;
        const text = opinion.slice(0, match.index) + wrong(match[0]) + opinion.slice(match.index + match[0].length);
        total += 1;
        if (!verifyNumericFormulationGuard({ rawText: source, opinion: text, suspectRows: answer.suspectRows, concomRows: answer.concomRows }).ok) hits += 1;
      }
    }
    return [name, `${hits}/${total}`];
  }));
  expect(caught).toEqual({});
});
