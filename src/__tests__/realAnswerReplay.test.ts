import { describe, expect, test } from 'vitest';
import answers from '../../evals/replay/answers.json';
import scores from '../../evals/replay/scores.json';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import { deriveKnownDrugs } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, PairEval } from '../types/adr';
import { isUnknownText } from '../utils/casePlaceholder';

/**
 * 앱에서 쓰는 모델이 합성 사례에 실제로 답한 66개를 AI 호출 없이 다시 처리한다.
 * 원문과 대조해 모두 맞다고 확인한 답변이므로, 보류하거나 행을 잃으면 앱의 규칙이 잘못된 것이다.
 */
type Row = Record<string, string> & { drug: string; term: string; dose: string };
interface Answer { opinion?: string; adrRows?: Row[]; suspectRows?: Row[]; concomRows?: Row[]; causality?: { pairs: PairEval[] } }
const ANSWERS = answers as unknown as Array<{ id: string; source: string; answer: Answer }>;
const DOSE_RE = /\d[\d,.]*(?:\/\d+)?\s*(?:mg|mcg|g|mL|단위)(?![A-Za-z]|\/dL)/g;

const caseOf = (source: string, over: Partial<AdrCase> = {}): AdrCase => ({ ...createBlankCase(), id: 'replay', isBlank: false, detail: source, ...over });
async function replay(working: AdrCase, answer: Answer) {
  const result = await runReview(working, async () => `\`\`\`adr-update\n${JSON.stringify(answer)}\n\`\`\``);
  if (!result) throw new Error('답변을 읽지 못했습니다.');
  const errors = result.violations.filter((item) => item.code === 'V3' && item.severity === 'error').map((item) => item.message);
  return { ...result, errors, heldKinds: result.held.filter((item) => item.id.startsWith('sp_numeric')).map((item) => item.kind).sort() };
}

test('맞는 답변을 보류하거나 이상반응 행을 잃지 않는다', async () => {
  const problems: string[] = [];
  for (const { id, source, answer } of ANSWERS) {
    const { final, heldKinds, errors } = await replay(caseOf(source), answer);
    const kept = final.adrRows.map((row) => row.term);
    const lost = (answer.adrRows ?? []).filter((row) => !kept.includes(row.term));
    if (heldKinds.length > 0 || errors.length > 0 || lost.length > 0) problems.push(`${id}: 보류 ${heldKinds.join()} / 오류 ${errors.join()} / 사라진 행 ${lost.map((row) => row.term).join()}`);
  }
  expect(ANSWERS).toHaveLength(66);
  expect(problems).toEqual([]);
}, 60_000);

test('원문과 맞는 중단 후 호전 문항 점수를 앱이 바꾸지 않는다', async () => {
  const scoresOf = (pairs: PairEval[]) => pairs.map((pair) => [pair.term, pair.korItems?.[1].score, pair.naranjoItems?.[2].score]);
  for (const { id, source, answer } of scores as unknown as typeof ANSWERS) {
    const { final } = await replay(caseOf(source), answer);
    expect(scoresOf(final.evalSummary.pairEvals ?? []), id).toEqual(scoresOf(answer.causality!.pairs));
  }
});

test('AI가 비우거나 모른다고 한 칸에 평가자가 적어 둔 값을 지우지 않는다', async () => {
  const drug = { dose: '1', doseNote: '메모', freq: '1', interval: '1', startDate: '2026-01-02', endDate: '2026-12-30', indication: '합성 적응증', meddraCode: '10000001', action: '용량변경없음' };
  const written = {
    suspectRows: { ...drug, rechallenge: '재투여하지 않음', lot: 'L1' }, concomRows: { ...drug, note: '메모' },
    adrRows: { meddra: '10000002', startDate: '2026-01-03', endDate: '2026-12-31', timeNote: '메모', outcome: '회복중', sae: '중대 (의학적으로 중요)', action: '메모' },
  };
  const lost: string[] = [];
  let kept = 0;
  for (const { id, source, answer } of ANSWERS) {
    const tables = Object.fromEntries(Object.entries(written).map(([table, cells]) => [table, (answer[table as keyof typeof written] ?? []).map((row) => ({
      ...row, ...Object.fromEntries(Object.entries(cells).filter(([field]) => isUnknownText(row[field] ?? ''))),
    }))])) as Record<keyof typeof written, Row[]>;
    const { final } = await replay(caseOf(source, tables as unknown as Partial<AdrCase>), answer);
    for (const [table, cells] of Object.entries(written) as Array<[keyof typeof written, Record<string, string>]>) {
      (answer[table] ?? []).forEach((row, index) => Object.keys(cells).filter((field) => isUnknownText(row[field] ?? '')).forEach((field) => {
        if ((final[table][index] as unknown as Row | undefined)?.[field] === cells[field]) kept += 1;
        else lost.push(`${id} ${table}.${field}`);
      }));
    }
  }
  expect(lost).toEqual([]);
  expect(kept).toBeGreaterThan(800);
}, 60_000);

const times = (raw: string, factor: number, extra = 0) => raw.replace(/\d[\d,.]*/, (value) => String(Number(value.replaceAll(',', '')) * factor + extra));
const nameOf = (row: { drug: string }) => deriveKnownDrugs([row])[0] ?? '';
const doseIn = (row: { dose?: string }): string[] => row.dose?.match(DOSE_RE) ?? [];

/** 서로 다른 약 둘 이상에 용량이 적힌 답변. 용량을 평가자가 표에만 적은 문서로 바꿔 쓴다. */
const TABLE_CASES = ANSWERS.flatMap(({ id, source, answer }) => {
  const fill = (rows: Row[] = []) => rows.map((row) => ({ kpicQuery: '', doseNote: '', meddraCode: '', lot: '', note: '', ...row }));
  const table = { suspectRows: fill(answer.suspectRows), concomRows: fill(answer.concomRows) } as unknown as Pick<AdrCase, 'suspectRows' | 'concomRows'>;
  const rows = [...table.suspectRows, ...table.concomRows].filter((row) => doseIn(row).length > 0);
  const other = rows.find((row) => nameOf(row) !== nameOf(rows[0]));
  if (!other || !table.suspectRows.includes(rows[0] as never)) return [];
  const withoutDoses = rows.flatMap(doseIn).reduce((text, dose) => text.replaceAll(dose, ''), source);
  return [{ id, answer, table, written: caseOf(source, table), working: caseOf(withoutDoses, table), first: rows[0], otherDose: String(doseIn(other)[0]) }];
});

describe('평가자가 표에 적은 용량을 지킨다', () => {
  const dosesOf = (rows: ReadonlyArray<{ dose: string }>) => rows.map((row) => row.dose);

  test.each(TABLE_CASES)('$id: 같은 용량을 쓴 답변은 그대로 두고, 바꾼 답변은 되돌린다', async ({ answer, working, written, table, first, otherDose }) => {
    const change = (doseOf: (dose: string) => string) => answer.suspectRows!.map((row) => (row.drug === first.drug ? { ...row, dose: doseOf(row.dose) } : row));
    const same = await replay(working, answer);
    expect([same.heldKinds, same.errors]).toEqual([[], []]);
    expect(dosesOf(same.final.suspectRows)).toEqual(dosesOf(table.suspectRows));

    const swapped = await replay(working, { ...answer, suspectRows: change(() => otherDose), opinion: `${nameOf(first)} ${otherDose} 투여 후 발생하였다.` });
    expect(swapped.heldKinds).toEqual(['suspect']);
    expect(swapped.violations.some((item) => item.code === 'V3' && item.severity === 'error' && item.details?.kind === 'opinion')).toBe(true);
    expect(dosesOf(swapped.final.suspectRows)).toEqual(dosesOf(table.suspectRows));

    // 용량이 표에만 있을 때와 원문에도 있을 때(계산값으로 읽히는 때) 모두 되돌린다.
    for (const document of [working, written]) {
      const doubled = await replay(document, { suspectRows: change((dose) => dose.replace(DOSE_RE, (raw) => times(raw, 2))) });
      expect(dosesOf(doubled.final.suspectRows)).toEqual(dosesOf(table.suspectRows));
    }
  });
});

describe('일부러 넣은 틀린 값을 잡는 수가 줄지 않는다', () => {
  const later = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 40 * 86_400_000).toISOString().slice(0, 10);

  /** 같은 답변의 표에 적힌 다른 약의 용량. 실제 의견 문장의 약 이름 표기를 그대로 쓴다. */
  const otherDrugDose = (raw: string, answer: Answer) => {
    const rows = [...(answer.suspectRows ?? []), ...(answer.concomRows ?? [])].filter((row) => doseIn(row).length > 0);
    const owner = rows.find((row) => doseIn(row).includes(raw));
    return owner ? rows.filter((row) => nameOf(row) !== nameOf(owner)).flatMap(doseIn).find((dose) => dose !== raw) ?? raw : raw;
  };

  // 더 잡게 되면 기준을 올린다. 낮추려면 어떤 오류를 놓치는지 PR에 적는다.
  test.each<{ name: string; floor: number; find: RegExp; wrong: (raw: string, answer: Answer) => string; notice?: boolean }>([
    { name: '날짜(안내)', floor: 125, find: /\d{4}-\d{2}-\d{2}/g, wrong: later, notice: true },
    { name: '검사값', floor: 16, find: /(?<=(?:ANC|AST|ALT|Cr|CK)\s?)\d+(?:\.\d+)?/g, wrong: (raw) => times(raw, 3, 7) },
    { name: '없는 용량', floor: 59, find: DOSE_RE, wrong: (raw) => times(raw, 3, 1) },
    { name: '10배 용량', floor: 58, find: DOSE_RE, wrong: (raw) => times(raw, 10) },
    { name: '용량 단위', floor: 52, find: DOSE_RE, wrong: (raw) => raw.replace(/mg$/, 'g') },
    { name: '2배 용량(계산식 안내 포함)', floor: 46, find: DOSE_RE, wrong: (raw) => times(raw, 2), notice: true },
    // 약 이름이 용량 바로 옆에 있고 표의 이름과 같을 때만 잡는다. `글라진`·`HCQ`처럼 줄여 쓰면 놓친다(21건 중 6건).
    { name: '다른 약의 용량', floor: 6, find: DOSE_RE, wrong: otherDrugDose },
  ])('$name', ({ floor, find, wrong, notice }) => {
    const missed: string[] = [];
    let caught = 0;
    for (const { id, source, answer } of ANSWERS) {
      const opinion = answer.opinion ?? '';
      const violationsOf = (text: string) => verifyNumericFormulationGuard({ rawText: source, opinion: text, suspectRows: answer.suspectRows, concomRows: answer.concomRows }).violations
        .filter((item) => item.severity === 'error' || (notice && ['dosage', 'date'].includes(String(item.details?.reason)))).length;
      const before = violationsOf(opinion);
      for (const match of opinion.matchAll(find)) {
        const changed = wrong(match[0], answer);
        if (changed === match[0]) continue;
        if (violationsOf(opinion.slice(0, match.index) + changed + opinion.slice(match.index + match[0].length)) > before) caught += 1;
        else missed.push(`${id} ${match[0]}→${changed}`);
      }
    }
    expect(caught, `놓친 값: ${missed.join(', ')}`).toBeGreaterThanOrEqual(floor);
  });

  test('표에 적은 없는 용량', () => {
    const planted = ANSWERS.flatMap(({ source, answer }) => (['suspectRows', 'concomRows'] as const).flatMap((table) => (answer[table] ?? [])
      .filter((row) => doseIn(row).length > 0)
      .map((row) => verifyNumericFormulationGuard({ rawText: source, [table]: [{ ...row, dose: times(doseIn(row)[0], 3, 1) }] }).ok)));
    expect(planted.length).toBeGreaterThan(20);
    expect(planted.filter(Boolean)).toEqual([]);
  });
});
