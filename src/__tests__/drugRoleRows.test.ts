import { describe, expect, test } from 'vitest';
import { DRUG_LIST_FIELD, DRUG_LIST_RULE, splitDrugRoles } from '../utils/drugRoleRows';
import { buildStepAPrompt } from '../utils/promptStages';
import { normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';

const names = (rows: ReadonlyArray<{ drug: string }>) => rows.map((row) => row.drug);

describe('긴 원문의 약 목록을 AI가 고른 역할대로 두 표로 나눈다', () => {
  const reply = {
    adrRows: [{ term: '합성 반응' }],
    drugRows: [
      { drug: '합성약 A', causeBasis: '없음', role: 'suspect', dose: '5mg', rechallenge: '모름', note: '보고됨' },
      { drug: '합성약 B', causeBasis: '시작 사흘 뒤 발현', role: ' Suspect ', startDate: '2026-05-01' },
      { drug: '합성약 C', causeBasis: '없음', role: 'concomitant', dose: '10mg', note: '5년째 복용' },
    ],
  };

  test('역할을 다시 판정하지 않고, 판단에만 쓴 칸은 표에 남기지 않는다', () => {
    const rows = normalizeStepAExtraction(reply);
    expect(names(rows.suspectRows)).toEqual(['합성약 A', '합성약 B']);
    expect(names(rows.concomRows)).toEqual(['합성약 C']);
    expect(rows.suspectRows[0]).toMatchObject({ dose: '5mg', rechallenge: '모름' });
    expect(rows.concomRows[0]).toMatchObject({ dose: '10mg', note: '5년째 복용' });
    expect(JSON.stringify(rows)).not.toMatch(/causeBasis|"role"/);
  });

  test('역할을 알 수 없는 약도 버리지 않고 병용약에 둔다', () => {
    const rows = normalizeStepAExtraction({ drugRows: [{ drug: '합성약 D' }, null, '합성약 E'] });
    expect([names(rows.suspectRows), names(rows.concomRows)]).toEqual([[], ['합성약 D']]);
  });

  test('두 표로 나눠 보낸 답도 그대로 읽는다', () => {
    const parsed = { suspectRows: [{ drug: '합성약 A' }], concomRows: [{ drug: '합성약 C' }] };
    expect(splitDrugRoles(parsed)).toBe(parsed);
    const mixed = normalizeStepAExtraction({ ...parsed, drugRows: [{ drug: '합성약 B', role: 'suspect' }] });
    expect([names(mixed.suspectRows), names(mixed.concomRows)]).toEqual([['합성약 B', '합성약 A'], ['합성약 C']]);
  });
});

test('긴 원문의 추출 안내는 약을 한 목록에 적게 하고 판단 근거를 역할보다 먼저 적게 한다', () => {
  const prompt = buildStepAPrompt({ spans: [] });
  expect(prompt.split(DRUG_LIST_RULE)).toHaveLength(2);
  const example = prompt.slice(prompt.lastIndexOf('{"patient"'));
  expect(() => JSON.parse(example)).not.toThrow();
  expect(example).toContain(DRUG_LIST_FIELD);
  expect(example).not.toMatch(/"(?:suspect|concom)Rows"/);
  expect(example.indexOf('causeBasis')).toBeLessThan(example.indexOf('"role":"suspect'));
});
