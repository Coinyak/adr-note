import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import type { AdrCase } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';

const caseOf = (detail: string, term: string, sae = '비중대'): AdrCase => ({
  ...createBlankCase(), id: 'seriousness_rules', isBlank: false, detail,
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A' }],
  adrRows: [{ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae, action: '' }],
});
const evaluate = async (detail: string, term: string) => {
  const result = await applyCaseCausalityFromFacts(caseOf(detail, term), 'clinical', DEFAULT_REPORT_CONFIG);
  return { sae: result.adrRows[0].sae, ctcae: result.evalSummary.ctcae };
};

describe('앱은 서술을 추측해 중대성이나 CTCAE 등급을 만들지 않는다', () => {
  test.each([
    ['어머니가 재입원함. 합성약 A 투여 후 가벼운 발진.', '발진'],
    ['재입원 기준을 설명함. 합성약 A 투여 후 가벼운 발진.', '발진'],
    ['에피네프린 자가주사기 사용법 확인. 합성약 A 투여 후 가벼운 발진.', '발진'],
    ['합성약 B 항암치료 중 ANC 320/µL. 합성약 A 투여 후 가벼운 오심.', '오심'],
    ['동거인 발열 40.5℃. 합성약 A 투여 후 가벼운 발진.', '발진'],
  ])('%s', async (detail, term) => {
    expect(await evaluate(detail, term)).toEqual({ sae: '비중대', ctcae: 'CTCAE 미평가 · 비중대' });
  });

  test('그 이상반응의 측정값이면 등급을 계산한다', async () => {
    expect((await evaluate('합성약 A 투여 후 호중구감소. ANC 320/µL.', '호중구감소')).ctcae).toContain('CTCAE G3');
    expect((await evaluate('합성약 A 투여 후 발열. 체온 39.4℃.', '발열')).ctcae).toContain('CTCAE G2');
  });
});

describe('AI가 적은 중대성은 값 전체가 선택지와 같을 때만 맞추고 나머지는 추측하지 않는다', () => {
  const parse = (sae: string) => {
    const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify({ adrRows: [{ term: '발진', sae }] })}\n\`\`\``);
    if (!parsed.ok) throw new Error('parse');
    return { sae: parsed.data.adrRows?.[0].sae, asked: (parsed.warnings ?? []).some((warning) => warning.includes('중대성')) };
  };

  test.each([
    ['중대 (입원)', '중대 (입원/연장)', false],
    ['중대 (입원/입원연장)', '중대 (입원/연장)', false],
    ['중대', '중대 (의학적으로 중요)', false],
    ['생명위협', '중대 (생명위협)', false],
    ['비중대', '비중대', false],
    ['비중대 아님', '', true],
    ['비중대 (입원 필요)', '', true],
    ['비중대 (경미)', '', true],
    ['중대 (입원하지 않음)', '', true],
    ['중대 (사망하지 않음)', '', true],
    ['중대 (입원 여부 확인 필요)', '', true],
    ['중대하지 않음', '', true],
    ['입원하지 않음', '', true],
    ['생명을 위협하지 않음', '', true],
    ['', '', false],
  ])('%s → %s', (raw, sae, asked) => {
    expect(parse(raw)).toEqual({ sae, asked });
  });
});
