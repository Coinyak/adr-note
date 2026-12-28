import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { representativeNote } from '../domain/gradeStatus';
import type { AdrCase } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText, kaersCopyWarnings } from '../workspace/kaersReportText';
import { resolveRepresentativeRows } from '../workspace/pairEvaluation';
import { choosePairWho } from '../workspace/whoChoice';
import { writtenTableFacts } from '../workspace/writtenTableFacts';

/** 표와 이름이 다른 AI 쌍: 사례 대표가 되는 순서, 복사 글, 표를 고친 뒤의 처리. 입력은 모두 합성이다. */
const CERTAIN = 'Certain (확실함)';
const POSSIBLE = 'Possible (가능함)';
const suspect = (drug = '합성약 A', over: object = {}) => ({
  drug, kpicQuery: '', dose: '10mg', doseNote: '', freq: '1', interval: '1', startDate: '2026-03-01', endDate: '', indication: '',
  meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '', ...over,
});
const adr = (term = '발진') => ({ term, meddra: '', startDate: '2026-03-04', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' });
const ai = (over: object = {}) => ({ term: '발진', drug: '합성약 A', who: POSSIBLE, ...over });
const SOURCE = '2026-03-01 합성약 A 10mg 시작. 2026-03-04 발진 발생하여 중단함. 회복됨.';

async function review(pairs: object[], table: { adrRows?: object[]; suspectRows?: object[]; concomRows?: object[] } = {}) {
  const reply = { opinion: '합성 의견.', adrRows: [adr()], suspectRows: [suspect()], concomRows: [], causality: { pairs }, ...table };
  const working = { ...createBlankCase(), id: 'off', isBlank: false, detail: SOURCE, rawEmr: SOURCE } as AdrCase;
  return (await runReview(working, async () => `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``))!.final;
}
const recalculate = (c: AdrCase, patch: Partial<AdrCase> = {}, opts?: { recomputePairs?: boolean }) =>
  applyCaseCausalityFromFacts({ ...c, ...patch }, 'clinical', DEFAULT_REPORT_CONFIG, undefined, opts);
const listed = (c: AdrCase) => buildKaersReportText(c).allText;
const line = (drug: string, term: string, who: string) => `- ${drug} — ${term}: WHO-UMC ${who}`;
const pairOf = (c: AdrCase, drug: string, term = '발진') => c.evalSummary.pairEvals?.find((p) => p.drug === drug && p.term === term);

describe('표 밖 쌍과 사례 대표', () => {
  test('AI가 약 이름을 다르게 적어도 대표 등급의 쌍이 복사 글에 있다', async () => {
    const c = await review([ai({ drug: '합성성분 에이', who: CERTAIN })]);
    expect(c.evalSummary.who).toBe(CERTAIN);
    expect(listed(c)).toContain(line('합성성분 에이', '발진', CERTAIN));
  });

  test.each([
    ['표에 없는 약', ai({ drug: '합성약 Z', who: CERTAIN }), '합성약 Z', '발진'],
    ['표에 없는 반응', ai({ term: '간수치 상승', who: CERTAIN }), '합성약 A', '간수치 상승'],
  ])('%s의 쌍은 표의 AI 등급을 덮지 않고 목록에는 남는다', async (_name, extra, drug, term) => {
    const c = await review([ai(), extra]);
    expect([c.evalSummary.who, pairOf(c, '합성약 A')?.who]).toEqual([POSSIBLE, POSSIBLE]);
    expect(listed(c)).toContain(line(drug, term, CERTAIN));
    expect(listed(c)).toContain(line('합성약 A', '발진', POSSIBLE));
    expect(representativeNote(c.evalSummary.pairEvals)).not.toContain('가장 높은 쌍');
    expect(resolveRepresentativeRows(c, c.evalSummary.pairEvals!)?.adr.term).toBe('발진');
  });

  test('의심약이 여럿일 때 약을 적지 않은 AI 쌍의 등급도 보인다', async () => {
    const c = await review([ai({ drug: '', who: CERTAIN })], { suspectRows: [suspect(), suspect('합성약 B')] });
    expect(c.evalSummary.who).toBe(CERTAIN);
    expect(listed(c)).toContain(line('의심약 미지정', '발진', CERTAIN));
  });

  test('AI가 병용약을 짝지은 쌍이 대표면 복사 글에 있다', async () => {
    const concom = { ...suspect('합성약 C'), note: '' };
    const c = await review([ai({ drug: '합성약 C', who: CERTAIN })], { concomRows: [concom] });
    expect(c.evalSummary.who).toBe(CERTAIN);
    expect(listed(c)).toContain(line('합성약 C', '발진', CERTAIN));
  });

  test('표 밖 쌍이 대표면 표의 행을 그 쌍의 근거로 삼지 않는다', async () => {
    const c = await review([ai({ term: '간수치 상승', who: CERTAIN })]);
    expect(c.evalSummary.who).toBe(CERTAIN);
    expect(resolveRepresentativeRows(c, c.evalSummary.pairEvals!)).toBeNull();
    expect(writtenTableFacts(c).ambiguous).toBe(true);
    expect(() => kaersCopyWarnings(c)).not.toThrow();
  });
});

describe('표를 고친 뒤의 표 밖 쌍', () => {
  const start = () => review([ai(), ai({ term: '간수치 상승', who: CERTAIN })]);

  test.each([
    ['약 추가', { suspectRows: [suspect(), suspect('합성약 B')] }],
    ['이상반응 추가', { adrRows: [adr(), adr('두통')] }],
  ])('%s: 표 밖 AI 쌍을 복사와 대표 평가에 남긴다', async (_name, patch) => {
    const c = await review([ai({ term: '간수치 상승', who: CERTAIN })]);
    const edited = { ...c, ...patch };
    const offTableLine = line('합성약 A', '간수치 상승', CERTAIN);
    expect.soft(listed(edited)).toContain(offTableLine);
    const next = await recalculate(edited);
    expect.soft(pairOf(next, '합성약 A', '간수치 상승')).toMatchObject({ who: CERTAIN, aiWho: CERTAIN });
    expect.soft(next.evalSummary.who).toBe(CERTAIN);
    expect.soft(listed(next)).toContain(offTableLine);
  });

  test('이상반응 행을 지우면 옛 표 밖 쌍이 남아 사례를 정하지 않는다', async () => {
    const next = await recalculate(await start(), { adrRows: [] });
    expect(pairOf(next, '합성약 A', '간수치 상승')).toBeUndefined();
    expect(next.evalSummary.who).not.toBe(CERTAIN);
    expect(listed(next)).not.toContain('간수치 상승');
  });

  test('이름을 바꾸면 다시 계산하기 전에도 복사 글에서 빠지고, 계산하면 지워진다', async () => {
    const c = await start();
    const renamed = { ...c, suspectRows: [suspect('합성약 B')] } as AdrCase;
    expect(listed(renamed)).not.toContain('간수치 상승');
    expect(pairOf(await recalculate(renamed), '합성약 A', '간수치 상승')).toBeUndefined();
  });

  test.each([
    ['저장 후 다시 열기', (c: AdrCase) => JSON.parse(JSON.stringify(c)) as AdrCase],
    ['날짜·용량·본문 수정', (c: AdrCase) => ({ ...c, detail: '고친 본문.', suspectRows: [suspect('합성약 A', { dose: '20mg', startDate: '2026-02-01' })] }) as AdrCase],
    ['이름 기록이 없는 저장 파일', (c: AdrCase) => ({
      ...c, evalSummary: { ...c.evalSummary, pairEvals: c.evalSummary.pairEvals!.map((p) => ({ ...p, tableNames: undefined })) },
    }) as AdrCase],
  ])('%s: 표 밖 쌍을 남긴다', async (_name, edit) => {
    const next = await recalculate(await recalculate(edit(await start())));
    expect(pairOf(next, '합성약 A', '간수치 상승')).toMatchObject({ who: CERTAIN, aiWho: CERTAIN });
  });

  test('평가자가 잠근 표 밖 쌍은 이름이 같으면 재계산·AI 없는 재평가에도 남고, 이름이 바뀌면 행 쌍처럼 지워진다', async () => {
    const c = await start();
    const locked = choosePairWho(c, pairOf(c, '합성약 A', '간수치 상승')!.id, 'Unlikely (가능성 적음)');
    for (const next of [await recalculate(locked), await recalculate(locked, {}, { recomputePairs: true })]) {
      expect(pairOf(next, '합성약 A', '간수치 상승')).toMatchObject({ who: 'Unlikely (가능성 적음)', whoLocked: true });
    }
    expect(pairOf(await recalculate(locked, { adrRows: [adr('두통')] }), '합성약 A', '간수치 상승')).toBeUndefined();
  });

  test('AI가 등급을 주지 않은 표 밖 쌍을 잠가도 잠근 값이 AI 등급이 되지 않는다', async () => {
    const c = await review([ai(), ai({ term: '간수치 상승', who: '', kor: '3점 (Possible)' })]);
    const locked = choosePairWho(c, pairOf(c, '합성약 A', '간수치 상승')!.id, CERTAIN);
    expect(pairOf(await recalculate(locked), '합성약 A', '간수치 상승')?.aiWho).toBeUndefined();
  });
});
