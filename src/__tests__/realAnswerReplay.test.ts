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

const nameOf = (row: { drug: string }) => deriveKnownDrugs([row])[0] ?? '';
const doseIn = (row: { dose: string }) => row.dose.match(DOSE_RE) ?? [];

/** 서로 다른 약 둘 이상에 용량이 적힌 답변. 용량을 평가자가 표에만 적은 문서로 바꿔 쓴다. */
const TABLE_CASES = ANSWERS.flatMap(({ id, source, answer }) => {
  const fill = (rows: Row[] = []) => rows.map((row) => ({ kpicQuery: '', doseNote: '', meddraCode: '', lot: '', note: '', ...row }));
  const table = { suspectRows: fill(answer.suspectRows), concomRows: fill(answer.concomRows) } as unknown as Pick<AdrCase, 'suspectRows' | 'concomRows'>;
  const rows = [...table.suspectRows, ...table.concomRows].filter((row) => doseIn(row).length > 0);
  const other = rows.find((row) => nameOf(row) !== nameOf(rows[0]));
  if (!other || !table.suspectRows.includes(rows[0] as never)) return [];
  const withoutDoses = rows.flatMap(doseIn).reduce((text, dose) => text.replaceAll(dose, ''), source);
  return [{ id, answer, table, working: caseOf(withoutDoses, table), first: rows[0], otherDose: String(doseIn(other)[0]) }];
});

describe('평가자가 표에 적은 용량을 지킨다', () => {
  const dosesOf = (rows: ReadonlyArray<{ dose: string }>) => rows.map((row) => row.dose);

  test.each(TABLE_CASES)('$id: 같은 용량을 쓴 답변은 그대로 두고, 바꾼 답변은 되돌린다', async ({ answer, working, table, first, otherDose }) => {
    const change = (doseOf: (dose: string) => string) => answer.suspectRows!.map((row) => (row.drug === first.drug ? { ...row, dose: doseOf(row.dose) } : row));
    const same = await replay(working, answer);
    expect(same.heldKinds).toEqual([]);
    expect(dosesOf(same.final.suspectRows)).toEqual(dosesOf(table.suspectRows));

    const swapped = await replay(working, { ...answer, suspectRows: change(() => otherDose), opinion: `${nameOf(first)} ${otherDose} 투여 후 발생하였다.` });
    expect(swapped.heldKinds).toEqual(['opinion', 'suspect']);
    expect(dosesOf(swapped.final.suspectRows)).toEqual(dosesOf(table.suspectRows));

    const doubled = await replay(working, { suspectRows: change((dose) => dose.replace(/\d+/, (value) => String(Number(value) * 2))) });
    expect(dosesOf(doubled.final.suspectRows)).toEqual(dosesOf(table.suspectRows));
  });
});

describe('일부러 넣은 틀린 값을 잡는 수가 줄지 않는다', () => {
  const later = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 40 * 86_400_000).toISOString().slice(0, 10);
  const times = (raw: string, factor: number, extra = 0) => raw.replace(/\d[\d,.]*/, (value) => String(Number(value.replaceAll(',', '')) * factor + extra));

  // 더 잡게 되면 기준을 올린다. 낮추려면 어떤 오류를 놓치는지 PR에 적는다.
  test.each([
    { name: '날짜', floor: 125, find: /\d{4}-\d{2}-\d{2}/g, wrong: later },
    { name: '검사값', floor: 16, find: /(?<=(?:ANC|AST|ALT|Cr|CK)\s?)\d+(?:\.\d+)?/g, wrong: (raw: string) => times(raw, 3, 7) },
    { name: '없는 용량', floor: 59, find: DOSE_RE, wrong: (raw: string) => times(raw, 3, 1) },
    { name: '10배 용량', floor: 58, find: DOSE_RE, wrong: (raw: string) => times(raw, 10) },
    { name: '용량 단위', floor: 52, find: DOSE_RE, wrong: (raw: string) => raw.replace(/mg$/, 'g') },
  ])('$name', ({ floor, find, wrong }) => {
    const missed: string[] = [];
    let caught = 0;
    for (const { id, source, answer } of ANSWERS) {
      const opinion = answer.opinion ?? '';
      for (const match of opinion.matchAll(find)) {
        const changed = wrong(match[0]);
        if (changed === match[0]) continue;
        const text = opinion.slice(0, match.index) + changed + opinion.slice(match.index + match[0].length);
        const { ok } = verifyNumericFormulationGuard({ rawText: source, opinion: text, suspectRows: answer.suspectRows, concomRows: answer.concomRows });
        if (ok) missed.push(`${id} ${match[0]}→${changed}`);
        else caught += 1;
      }
    }
    expect(caught, `놓친 값: ${missed.join(', ')}`).toBeGreaterThanOrEqual(floor);
  });
});
