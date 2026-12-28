import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, StructuredProposal } from '../types/adr';
import { applyProposalTarget } from '../workspace/chatProposals';
import { runBulkApply } from '../workspace/proposalApplyActions';
import { previewStructuredProposal } from '../workspace/proposalApplyPreview';
import { applyAllStructuredProposalsGuarded, applyStructuredProposalGuarded } from '../workspace/proposalNumericGuard';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { alignEvidenceRefs } from '../domain/verification/evidenceRefs';

/**
 * 앱은 AI가 쓴 값을 지우거나 바꾸거나 숨기지 않는다. 의심스러우면 표시만 한다.
 * 예외는 평가자가 이미 적어 둔 값이다. 아래 입력은 모두 합성이며 AI 호출 없이 실제 리뷰 경로를 지난다.
 */
type Fields = Record<string, unknown>;
const SOURCE = '2026-03-01 합성약 A 50mg 1일 2회 시작. 2026-03-04 전신 발진 발생하여 합성약 A 중단함. 2026-03-08 발진 회복됨.';
const suspect = (fields: Fields = {}) => ({
  drug: '합성약 A', dose: '50mg', freq: '1일 2회', startDate: '2026-03-01', endDate: '2026-03-04', action: '투여중지', rechallenge: '모름', ...fields,
});
const adr = (fields: Fields = {}) => ({ term: '발진', startDate: '2026-03-04', endDate: '', outcome: '회복됨', sae: '비중대', action: '', ...fields });
const answer = (fields: Fields = {}) => ({
  opinion: '합성약 A 투여 후 발진이 발생하였고 중단 후 회복되었다.', adrRows: [adr()], suspectRows: [suspect()], concomRows: [], ...fields,
});

async function review(source: string, reply: object, table: Partial<AdrCase> = {}) {
  const prompts: string[] = [];
  const working = { ...createBlankCase(), id: 'preserved', isBlank: false, detail: source, rawEmr: source, ...table } as AdrCase;
  const result = await runReview(working, async ({ systemPrompt, userPrompt }) => {
    prompts.push(`${systemPrompt}\n${userPrompt}`);
    return `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``;
  });
  return { ...result!, prompts };
}
const caseWith = (fields: Partial<AdrCase>) => ({ ...createBlankCase(), id: 'card', isBlank: false, detail: SOURCE, rawEmr: SOURCE, ...fields }) as AdrCase;
const patientCard = (patient: Fields) => ({ id: 'sp_patient', kind: 'patient', label: '환자 정보', summary: '', payload: { patient }, applied: false }) as unknown as StructuredProposal;
const flagged = (violations: ReadonlyArray<{ code: string; message: string }>, code: string) => violations.filter((item) => item.code === code);

describe('AI가 쓴 결과를 앱이 지우거나 숨기지 않는다', () => {
  test.each([
    ['단위를 바꿔 적은 키', `키 1.70m. ${SOURCE}`, '키 170cm 환자로 합성약 A 투여 후 발진이 발생하였다.'],
    ['계산한 총량', '2026-03-01 합성약 A 50mg 1일 2회 5일 처방. 2026-03-04 발진.', '합성약 A 50mg을 1일 2회 5일간 총 500mg 투여하였다.'],
    ['반올림한 검사값', `eGFR 59.8 mL/min. ${SOURCE}`, 'eGFR 60 mL/min 환자에서 합성약 A 투여 후 발진이 발생하였다.'],
    ['원문과 다른 용량', SOURCE, '합성약 A 5000mg 투여 후 발진이 발생하였다.'],
  ])('의견: %s', async (_name, source, opinion) => {
    const { final, violations } = await review(source, answer({ opinion }));
    expect(final.opinion).toBe(opinion);
    expect(flagged(violations, 'V3').length).toBeGreaterThan(0);
  });

  test('인용 문구의 구두점이 달라도 행을 남긴다', async () => {
    const { final } = await review(SOURCE, answer({
      adrRows: [adr({ evidenceSpans: [{ spanId: 'S0001', quote: '전신 발진, 발생하여' }] })],
      suspectRows: [suspect({ evidenceSpans: [{ spanId: 'S0001', quote: '2026-03-01, 합성약 A 50mg 1일 2회 시작' }] })],
    }));
    expect(final.adrRows.map((row) => row.term)).toEqual(['발진']);
    expect(final.suspectRows.map((row) => row.drug)).toEqual(['합성약 A']);
  });

  test('인용의 구두점과 줄표 모양은 무시하되 숫자가 다르면 같은 인용으로 보지 않는다', () => {
    const quoted = (text: string, quote: string) => alignEvidenceRefs([{ evidenceSpans: [{ spanId: 'S0001', quote }] }], [{ spanId: 'S0001', rawExcerpt: text }])[0].evidenceSpans[0].quote;
    expect(quoted('TMP-SMX DS started 01/10.', 'TMP\u2011SMX DS, started 01/10')).toBe('TMP-SMX DS started 01/10');
    expect(quoted('2026-01-10 합성약 A 시작', '2026\u201101\u201110: 합성약 A 시작')).toBe('2026-01-10 합성약 A 시작');
    const different = [
      ['합성약 A 15mg 투여', '합성약 A 1.5mg 투여'], ['합성약 A 1.5mg 투여', '합성약 A 15mg, 투여'], ['Hb 12~16 확인', 'Hb 1216, 확인'], ['Hb 12 ~ 16 확인', 'Hb 1216 확인'],
      ['ANC > 500/uL 확인', 'ANC < 500/uL 확인'], ['ANC > 500/uL 확인', 'ANC ≤ 500/uL 확인'], ['체중 +3kg 변화', '체중 -3kg 변화'],
      ['CRP 1,200 확인', 'CRP: 1'], ['CRP 1,200 확인', 'CRP (1)'], ['ANA 1:160 양성', 'ANA, 1'], ['Hb 12~16 확인', 'Hb: 12'], ['2026-01-10 시작', '2026-01, 시작'], ['재투여 (-)', '재투여 (+)'], ['HBsAg (-)', 'HBsAg'], ['합성약 A 1, 5일 투여', '합성약 A 15일 투여'], ['Cr 5 확인', 'Cr .5 확인'], ['합성약 A 150mg, 투여', '합성약 A 15'],
    ].filter(([text, quote]) => !text.includes(quote));
    for (const [text, quote] of different) {
      expect(quoted(text, quote), quote).toBe(quote);
    }
  });

  test('원문에 없는 인용이면 행을 남기고 확인 표시를 한다', async () => {
    const { final, violations } = await review(SOURCE, answer({
      suspectRows: [suspect({ evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A를 세 차례 증량하였다' }] })],
    }));
    expect(final.suspectRows.map((row) => row.drug)).toEqual(['합성약 A']);
    expect(flagged(violations, 'V1').length).toBeGreaterThan(0);
  });

  test('원문과 표기가 다른 제형과 원문과 다른 용량도 칸에 남기고 표시한다', async () => {
    const form = await review(SOURCE.replace('합성약 A 50mg', '합성약 A extended-release 50mg'), answer({ suspectRows: [suspect({ drug: '합성약 A ER 50mg' })] }));
    expect(form.final.suspectRows.map((row) => row.drug)).toEqual(['합성약 A ER 50mg']);
    const dose = await review(SOURCE, answer({ suspectRows: [suspect({ dose: '500mg' })] }));
    expect(dose.final.suspectRows[0].dose).toBe('500mg');
    expect(flagged(dose.violations, 'V3').length).toBeGreaterThan(0);
  });

  test('환산해 적은 키와 체중을 지우지 않는다', async () => {
    const { final } = await review(`신장 1.68m, 몸무게 60 킬로그램. ${SOURCE}`, answer({ patient: { height: '168cm', weight: '60kg' } }));
    const meta = JSON.stringify(final.meta);
    expect(meta).toContain('168');
    expect(meta).toContain('60');
  });

  test('평가자가 적어 둔 값은 AI의 다른 값으로 바꾸지 않는다', async () => {
    const { final } = await review(SOURCE, answer({ suspectRows: [suspect({ dose: '500mg' })] }), { suspectRows: [suspect()] as unknown as AdrCase['suspectRows'] });
    expect(final.suspectRows[0].dose).toBe('50mg');
  });

  test.each([['키', '170cm', { height: '165cm' }], ['체중', '60kg', { weight: '60 lb' }]])('평가자가 적은 %s는 지키고 나머지 환자 정보는 반영하며, AI 값을 안내한다', (label, value, measure) => {
    const card = patientCard({ ...measure, dx: '합성 진단' });
    const next = applyStructuredProposalGuarded(caseWith({ meta: [{ k: label, v: value }], pendingProposals: [card] }), card);
    expect(next.meta.find((item) => item.k === label)?.v).toBe(value);
    expect(next.dx).toBe('합성 진단');
    expect(next.pendingProposals).toHaveLength(1);
    expect(next.pendingProposals?.[0]).toMatchObject({ applied: true, warning: expect.stringContaining(Object.values(measure)[0]) });
  });

  test('일부만 반영한 환자 정보도 카드·채팅·일괄 적용에서 똑같이 반영으로 처리한다', () => {
    const card = patientCard({ weight: '65kg', dept: '합성내과' });
    const start = caseWith({ rawEmr: `체중 65kg. ${SOURCE}`, meta: [{ k: '체중', v: '70kg' }], pendingProposals: [card] });
    const bulk = runBulkApply(start);
    const chat = applyProposalTarget(start, { kind: 'structured', id: card.id });
    const preview = previewStructuredProposal(start, card.id);
    expect(bulk.summary).toMatchObject({ applied: 1, held: 0, message: expect.stringContaining('확인 안내') });
    expect(chat).toMatchObject({ ok: true, warning: expect.stringContaining('65kg') });
    expect(preview).toMatchObject({ applied: true, warning: expect.stringContaining('65kg') });
    for (const next of [bulk.case, chat.ok ? chat.next : start]) {
      expect(next.dept).toBe('합성내과');
      expect(next.meta.find((item) => item.k === '체중')?.v).toBe('70kg');
    }
  });

  test('다른 값이 체중뿐이면 아무것도 바꾸지 않고 보류로 센다', () => {
    const start = caseWith({ rawEmr: `체중 65kg. ${SOURCE}`, meta: [{ k: '체중', v: '70kg' }], pendingProposals: [patientCard({ weight: '65kg' })] });
    const { case: next, summary } = runBulkApply(start);
    expect(summary).toMatchObject({ applied: 0, held: 1 });
    expect(next.meta).toEqual(start.meta);
    expect(next.pendingProposals?.[0]).toMatchObject({ applied: false, warning: expect.stringContaining('65kg') });
  });
});

describe('막지 않는 대신 표시가 빠지지 않는다', () => {
  test('수치나 인용을 이유로 AI에게 고치라고 다시 시키지 않는다', async () => {
    const visits = Array.from({ length: 130 }, (_, index) => `2024-0${(index % 9) + 1}-10 외래경과\n${index}번째 정기 방문. 식사와 수면 양호하고 규칙적으로 걷기 운동 중임. 저염식을 지속하도록 설명함.`).join('\n\n');
    const { prompts, final } = await review(`${visits}\n\n${SOURCE}`, answer({ opinion: '합성약 A 5000mg 투여 후 발진이 발생하였다.', suspectRows: [suspect({ dose: '5000mg' })] }));
    expect(prompts.length).toBeGreaterThan(1);
    expect(prompts.filter((prompt) => prompt.includes('국소 수리기'))).toEqual([]);
    expect(final.opinion).toContain('5000mg');
  });

  test('KAERS로 복사할 때 원문과 다른 표의 용량을 알린다', async () => {
    const { final } = await review(SOURCE, answer({ suspectRows: [suspect({ dose: '500mg' })] }));
    expect(kaersCopyWarnings(final).join('\n')).toContain('500mg');
    const clean = await review(SOURCE, answer());
    expect(kaersCopyWarnings(clean.final).filter((line) => /용량|수치/.test(line))).toEqual([]);
  });

  test('KAERS로 복사할 때 원문에 없는 키와 체중을 알린다', () => {
    const warnings = (meta: AdrCase['meta']) => kaersCopyWarnings(caseWith({ meta, rawEmr: `체중 60kg. ${SOURCE}` })).filter((line) => /키|신장|체중/.test(line));
    expect(warnings([{ k: '체중', v: '90kg' }]).join()).toContain('90kg');
    expect(warnings([{ k: '체중', v: '60kg' }])).toEqual([]);
  });

  test('원문에 없는 환자 측정값은 일괄 적용에서 빼고, 하나씩 적용하면 경고와 함께 반영한다', () => {
    const card = patientCard({ height: '185cm' });
    const start = caseWith({ pendingProposals: [card] });
    const bulk = applyAllStructuredProposalsGuarded(start);
    expect(bulk.meta.some((item) => item.v === '185cm')).toBe(false);
    expect(bulk.pendingProposals?.[0]).toMatchObject({ applied: false, blocked: true });
    const single = applyStructuredProposalGuarded(start, card);
    expect(single.meta.find((item) => item.k === '키')?.v).toBe('185cm');
    expect(single.pendingProposals?.[0]).toMatchObject({ applied: true, warning: expect.stringContaining('185cm') });
  });

  test('채팅에서 적용해도 원문과 다른 값의 경고를 돌려준다', () => {
    const card = { id: 'sp_chat', kind: 'suspect', label: '의심약', summary: '', payload: { suspectRows: [suspect({ dose: '500mg' })] }, applied: false } as unknown as StructuredProposal;
    const result = applyProposalTarget(caseWith({ pendingProposals: [card] }), { kind: 'structured', id: 'sp_chat' });
    expect(result).toMatchObject({ ok: true, warning: expect.stringContaining('원문과') });
  });

  test('원문과 다른 용량이 든 제안은 일괄 적용에서 빼고 따로 남긴다', () => {
    const next = applyAllStructuredProposalsGuarded(caseWith({
      pendingProposals: [{ id: 'sp_1', kind: 'suspect', label: '의심약', summary: '', payload: { suspectRows: [suspect({ dose: '500mg' })] }, applied: false }] as unknown as StructuredProposal[],
    }));
    expect(next.suspectRows.map((row) => row.dose)).not.toContain('500mg');
    expect(next.pendingProposals?.find((item) => item.id === 'sp_1')).toMatchObject({ applied: false });
  });
});

test('긴 원문에서 U+2011 하이픈과 앞에 날짜가 덧붙은 인용이 나와도 의심약과 이상반응 행이 남는다', async () => {
  const core = 'TMP-SMX DS 1 tab bid started 01/10. Generalized rash developed 01/14. TMP-SMX stopped 01/15.';
  const visits = Array.from({ length: 120 }, (_, index) => `2024-0${(index % 9) + 1}-10 외래경과\n${index}번째 정기 방문. 식사와 수면 양호하고 규칙적으로 걷기 운동 중임. 저염식을 지속하도록 설명함.`).join('\n\n');
  const longSource = `${visits}\n\n${core}`;
  expect(longSource.length).toBeGreaterThan(8_000);
  const { prompts, final, violations } = await review(longSource, answer({
    opinion: 'TMP\u2011SMX DS 투여 후 발진이 발생하여 중단하였다.',
    suspectRows: [suspect({ drug: 'TMP\u2011SMX DS', dose: '1 tab', freq: 'bid', startDate: '01/10', endDate: '01/15', evidenceSpans: [{ spanId: 'S0001', quote: '01/10 TMP\u2011SMX DS 1 tab bid started 01/10.' }] })],
    adrRows: [adr({ term: 'rash', startDate: '01/14', evidenceSpans: [{ spanId: 'S0001', quote: '01/14 Generalized rash developed 01/14.' }] })],
  }));
  expect(prompts.length).toBeGreaterThan(1);
  expect(final.suspectRows.map((row) => row.drug)).toEqual(['TMP-SMX DS']);
  expect(final.adrRows.map((row) => row.term)).toEqual(['rash']);
  expect(violations.some((item) => item.code === 'V1' && item.severity === 'warning')).toBe(true);
  const [aligned] = alignEvidenceRefs([{ drug: 'TMP\u2011SMX DS', evidenceSpans: [{ spanId: 'S0001', quote: 'TMP\u2011SMX DS 1 tab bid started 01/10.' }] }], [{ spanId: 'S0001', rawExcerpt: core }]);
  expect(aligned.evidenceSpans).toEqual([{ spanId: 'S0001', quote: 'TMP-SMX DS 1 tab bid started 01/10.' }]);
});
