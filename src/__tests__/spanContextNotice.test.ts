import { describe, expect, test } from 'vitest';
import { indexEmrLocal } from '../domain/emrIndex';
import { alignEvidenceRefs } from '../domain/verification/evidenceRefs';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import type { EmrSpan } from '../types/emrIndex';
import { buildStepAPrompt } from '../utils/promptStages';
import { repullEmrSpans } from '../workspace/ai/emrRepull';
import { buildTargetedRepairPrompt } from '../workspace/ai/targetedRepair';

/** V1은 원문에 없는 인용만 막고, 단어로 추측한 투약 여부·부정·과거력·등급은 알리기만 한다. */
const NOTE = '2026-12-04 13:10 간호기록 작성과: 간호부\n';
function check(kind: 'adrRows' | 'suspectRows', name: string, body: string, quotes: string[] = [body.split('\n')[0]]) {
  const { spans, annotations } = indexEmrLocal(`${NOTE}${body}`, 'notice');
  const evidenceSpans = quotes.map((quote) => ({ spanId: spans.find((span) => span.rawExcerpt.includes(quote))?.spanId ?? 'S9999', quote }));
  const { ok, violations } = verifySpanConTextGuard({ [kind]: [{ [kind === 'adrRows' ? 'term' : 'drug']: name, evidenceSpans }], spans, annotations });
  return { ok, notice: violations.map((item) => item.message).join() };
}

describe('같은 문단의 다른 약이나 증상 때문에 행을 막거나 알리지 않는다', () => {
  test.each([
    ['전신 발진', '전신 발진 발생함. 호흡곤란 없음.'],
    ['전신 발진', '전신 발진 발생함.\n호흡곤란 부인함.'],
    ['전신 발진', '전신 발진 발생함.\n과거력: 고혈압.'],
    ['발진', '발진 없음. 2시간 뒤 발진 발생함.'],
    ['발진 (Grade 2)', 'Grade 2 발진 발생함.'],
    ['발진', '환자 부인이 발진 발견함.'],
    ['발진', '발진 발생함, 두통(-)'],
  ])('%s: %s', (term, body) => expect(check('adrRows', term, body)).toEqual({ ok: true, notice: '' }));

  test.each([
    ['합성약 A 40mg 투약함.\n합성약 E 5mg 복용 거부함.'],
    ['합성약 A 40mg 투약함.\n합성약 K hold 유지.'],
    ['합성약 A 40mg 투약함.\n다음 예약일 2027-01-10'],
  ])('합성약 A: %s', (body) => expect(check('suspectRows', '합성약 A', body)).toEqual({ ok: true, notice: '' }));
});

describe('추측만으로는 막지 않고 확인할 이름을 알린다', () => {
  test.each([
    ['adrRows', '발진', '발진 없음. 활력징후 안정적임.', '발생 여부: 발진.'],
    ['adrRows', '발진 (Grade 2)', 'Grade 2 발진 없음.', '발생 여부: 발진 (Grade 2).'],
    ['adrRows', '호흡곤란', '호흡곤란 부인함.', '발생 여부: 호흡곤란.'],
    ['adrRows', '발진 (rash)', '발진(-), 두통(-)', '발생 여부: 발진 (rash).'],
    ['adrRows', 'rash', 'Patient denies rash.', '발생 여부: rash.'],
    ['adrRows', '두드러기', '과거력: 2019년 두드러기 있었음.', '발생 여부: 두드러기.'],
    ['adrRows', '호중구감소증 (Grade 3)', '호중구감소증 확인됨. 두통은 Grade 3임.', '등급 근거: 호중구감소증 (Grade 3).'],
    ['suspectRows', '합성약 E', '합성약 E 5mg 복용 거부함.', '투약 여부: 합성약 E.'],
    ['suspectRows', '합성약 K', '합성약 K hold d/t 시술', '투약 여부: 합성약 K.'],
  ] as const)('%s %s: %s', (kind, name, body, ask) => expect(check(kind, name, body)).toEqual({ ok: true, notice: `원문을 확인해 주세요. ${ask}` }));

  test('한 줄에 약이 둘이면 거부한 약을 가려내지 못해도 투약한 약을 막지는 않는다', () => {
    expect(check('suspectRows', '합성약 A', '합성약 A 40mg 투약함. 합성약 E 5mg 복용 거부함.').ok).toBe(true);
  });

  test('다른 약의 투약 기록을 함께 인용해도 거부한 약의 안내를 빠뜨리지 않는다', () => {
    const body = '합성약 A 40mg 투약함.\n합성약 E 5mg 복용 거부함.';
    expect(check('suspectRows', '합성약 E', body, ['합성약 E 5mg 복용 거부함', '합성약 A 40mg 투약함']).notice).toContain('투약 여부: 합성약 E.');
  });

  test('등급이 원문에 있으면 알리지 않는다', () => {
    for (const [term, body] of [
      ['호중구감소증 Grade 3', '3등급 호중구감소증 발생'], ['호중구감소증 3등급', '호중구감소증 G3 발생'], ['G6PD 결핍증', '포도당-6-인산 탈수소효소 결핍 확인'],
    ]) expect(check('adrRows', term, body), term).toEqual({ ok: true, notice: '' });
    expect(check('adrRows', '호중구감소증 Grade 3', '2등급 호중구감소증 발생').notice).toContain('등급 근거');
    expect(check('adrRows', '호중구감소증 Grade 3', '호중구감소증 발생하여 항생제 2g 3회 투여').notice).toContain('등급 근거');
  });
});

test('원문에 있는 인용이 하나도 없는 행은 경고로 알리고 막지 않는다', () => {
  const missing = check('suspectRows', '합성약 Z', '합성약 A 투약함.', ['합성약 Z 매일 복용함']);
  expect(missing.ok).toBe(true);
  expect(missing.notice).toContain('인용 확인 필요');
  expect(check('suspectRows', '합성약 A', '합성약 A 투약함.', ['합성약 A 투약함', '합성약 A 매일 복용함'])).toEqual({ ok: true, notice: '' });
  // 구간 번호만 적은 인용은 원문에 없는 문구를 대신하지 못한다.
  const { spans, annotations } = indexEmrLocal(`${NOTE}합성약 A 투약함.`, 'blank_quote');
  const [row] = alignEvidenceRefs([{ drug: '합성약 Z', evidenceSpans: [{ spanId: spans[0].spanId, quote: '' }, { spanId: spans[0].spanId, quote: '합성약 Z 매일 복용함' }] }], spans);
  const blankRes = verifySpanConTextGuard({ suspectRows: [row], spans, annotations });
  expect(blankRes.ok).toBe(true);
  expect(blankRes.violations.some((item) => item.severity === 'warning' && item.message.includes('인용 확인 필요'))).toBe(true);
});

describe('인용 바로잡기', () => {
  const spans = ['발진 발생함. ANC 420', '발진 발생함. ANC 240', '경과 안정적임'].map((rawExcerpt, index) => ({ spanId: `S000${index + 1}`, rawExcerpt }));
  const align = (evidenceSpans: unknown[]) => (alignEvidenceRefs([{ term: '발진', evidenceSpans }], spans)[0] as { evidenceSpans: unknown[] }).evidenceSpans;

  test('없는 번호를 적었으면 그 번호에 가장 가까운 구간을 고른다', () => {
    expect(align([{ spanId: 'S0009', quote: '발진 발생함' }])).toEqual([{ spanId: 'S0002', quote: '발진 발생함' }]);
    expect(align([{ spanId: 'S0001', quote: '발진 발생함' }])).toEqual([{ spanId: 'S0001', quote: '발진 발생함' }]);
  });

  test('탭이나 줄바꿈을 빈칸으로 바꿔 옮긴 인용은 원문에 적힌 글자로 되돌린다', () => {
    const order = [{ spanId: 'S0001', rawExcerpt: '(1) 합성약 A 50mg 1 amp\tD1\t16:00/Y\n(2) 합성약 B 25mg' }, { spanId: 'S0002', rawExcerpt: '경과 안정적임' }];
    const [row] = alignEvidenceRefs([{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S0002', quote: '합성약 A 50mg 1 amp D1 16:00/Y (2)' }] }], order);
    expect(row.evidenceSpans).toEqual([{ spanId: 'S0001', quote: '합성약 A 50mg 1 amp\tD1\t16:00/Y\n(2)' }]);
    expect(verifySpanConTextGuard({ suspectRows: [row], spans: order }).ok).toBe(true);
  });

  test('공백만 유사한 구간보다 정확히 일치하는 구간을 우선 고른다', () => {
    const spans = [{ spanId: 'S0001', rawExcerpt: '합성약 A\t투여함' }, { spanId: 'S0002', rawExcerpt: '합성약 A 투여함' }];
    const [row] = alignEvidenceRefs([{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 투여함' }] }], spans);
    expect(row.evidenceSpans).toEqual([{ spanId: 'S0002', quote: '합성약 A 투여함' }]);
  });

  test('공백·구두점·기호 차이만 있는 인용은 원문 글자로 되돌리고 글자·숫자가 다른 인용은 경고로 남긴다', () => {
    const order = [{ spanId: 'S0001', rawExcerpt: '합성약 A 25mg\t투약함. 합성약 B 80mg' }];
    for (const quote of ['합성약 A 2 5mg 투약함', '합성약A 25mg 투약함', '합성약 A (25mg) 투약함']) {
      const [row] = alignEvidenceRefs([{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S0001', quote }] }], order);
      expect(row.evidenceSpans, quote).toEqual([{ spanId: 'S0001', quote: '합성약 A 25mg\t투약함' }]);
      expect(verifySpanConTextGuard({ suspectRows: [row], spans: order }).ok, quote).toBe(true);
    }
    for (const quote of ['합성약 A 50mg 투약함', '합성약 A 80mg']) {
      const [row] = alignEvidenceRefs([{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S0001', quote }] }], order);
      expect(row.evidenceSpans, quote).toEqual([{ spanId: 'S0001', quote }]);
      const checked = verifySpanConTextGuard({ suspectRows: [row], spans: order });
      expect(checked.ok, quote).toBe(true);
      expect(checked.violations.some((item) => item.severity === 'warning' && item.message.includes('인용 확인 필요')), quote).toBe(true);
    }
  });

  test('AI가 null이나 숫자를 섞어 보내도 오류 없이 맞는 인용만 남긴다', () => {
    expect(align([null, 3, { spanId: 'S0001', quote: 420 }, { spanId: 'S0002', quote: '발진 발생함' }])).toContainEqual({ spanId: 'S0002', quote: '발진 발생함' });
  });
});

test('인용을 요구한 긴 원문에서만, AI가 근거를 적지 않은 행을 알린다', () => {
  const rows = { suspectRows: [{ drug: '합성약 A' }], spans: [], annotations: [] };
  expect(verifySpanConTextGuard(rows).violations).toEqual([]);
  expect(verifySpanConTextGuard({ ...rows, citationsRequired: true })).toMatchObject({ ok: true, violations: [{ severity: 'warning', message: '원문을 확인해 주세요. AI가 근거를 적지 않음: 합성약 A.' }] });
});

test('AI에게 보내는 원문에 앱의 추측을 붙이지 않는다', async () => {
  const raw = `${NOTE}합성약 A 투약함. 합성약 E 복용 거부함.\n과거력: 고혈압. 발진 없음.`;
  const doc = indexEmrLocal(raw, 'prompt');
  const { spans } = doc;
  const { contextBlock, hits } = await repullEmrSpans({ caseId: 'prompt', query: '합성약 E', rawText: raw, doc, limit: 5 });
  expect(hits.length).toBeGreaterThan(0);
  expect(contextBlock).not.toMatch(/negated|historical|not_administered|ordered_only|\bheld\b/);
  const repair = buildTargetedRepairPrompt({ stage: 'C', violations: [], rows: {}, spans });
  for (const prompt of [buildStepAPrompt({ spans }), repair]) {
    for (const span of spans as EmrSpan[]) expect(prompt).toContain(`[${span.spanId}] ${span.rawExcerpt}`);
    expect(prompt).not.toMatch(/negated|historical|not_administered|ordered_only|\bheld\b|risk:/);
    expect(prompt).toMatch(/부정된 증상, 과거력·가족력, 예정이거나 실제로 쓰지 않은 약/);
  }
});
