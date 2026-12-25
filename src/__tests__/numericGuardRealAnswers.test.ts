import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, StructuredProposal } from '../types/adr';
import { preserveProposedSymptoms } from '../workspace/chatProposals';

/** 앱에서 쓰는 모델이 합성 사례에 실제로 답한 표현이다. 모두 맞는 내용인데 보류되던 것이다. */
describe('원문에서 계산되는 날짜·기간·수치를 올바르게 쓴 의견은 보류하지 않는다', () => {
  test.each([
    ['2026-12-01 합성약 A 복용 시작. 2026-12-15 발열 38.9도, ANC 320/mm3 확인. 합성약 A 중단함.', '발현 시점은 투여 개시 14일 후이다. 2026-12-15에 체온 38.9℃의 발열과 ANC 320/mm³이 확인되었다.'],
    ['2026-12-01 10:00 합성약 A 정맥 투여. 10:05 혈압 60/40. 다음 날 회복됨.', '합성약 A 정맥 투여 5분 후 혈압이 60/40 mmHg로 저하되었고 2026-12-02 회복되었다.'],
    ['합성약 A 복용 3주째 인후통과 발열로 내원. 합성약 A를 중단하고 추적 관찰함. 2주 뒤 회복됨.', '합성약 A를 3주간 복용한 뒤 발열이 발생하였고 중단 후 2주 만에 회복되었다.'],
    ['2026-11-10 합성약 A 복용 시작. 2026-12-01 황달 발생.', '발현 시점은 투여 개시 약 3주 후이다.'],
    ['2026-12-01 합성약 A 복용 시작. 2026-12-03 발진 발생. 합성약 A 중단 후 3일 만에 소실됨.', '투여 개시 2일 뒤 발진이 발생하였고 합성약 A 중단 3일 만에 소실되었다.'],
    ['2026-11-20 합성약 A 복용 시작함. 복용 3일째 경미한 오심 발생. 1주 뒤 저절로 소실됨.', '복용 3일째인 2026-11-22경 오심이 발생하여 2026-11-29 소실되었다.'],
    ['2026-11-01 합성약 A 2주간 투여. 투여 종료 무렵 청력 저하 발생.', '2026-11-15경 투여가 종료되었다.'],
    ['12/01 합성약 A 복용. 12/03 발진 발생.', '2026-12-03 발진이 발생하였다.'],
    ['2026-12-01 started Synthetic drug A. Rash 3 days later.', '2026-12-04 발진이 발생하였다.'],
  ])('%s', (rawText, opinion) => {
    expect(verifyNumericFormulationGuard({ rawText, opinion }).violations).toEqual([]);
  });

  test.each([
    ['검사값', 'ANC 967/mm³이 확인되었다.', 'error', 'contradiction'],
    ['없는 검사', 'ALT 512가 확인되었다.', 'warning', 'missing_evidence'],
  ])('원문에 없는 %s은 모순만 보류하고 미발견 수치는 확인 안내로 남긴다', (_label, opinion, severity, reason) => {
    const { violations } = verifyNumericFormulationGuard({ rawText: '2026-12-01 합성약 A 복용 시작. 2026-12-15 ANC 320/mm3 확인. 3일 후 호전.', opinion });
    expect(violations.map((item) => [item.severity, item.details?.reason])).toEqual([[severity, reason]]);
  });
});

describe('다른 항목의 수치나 참고 기준치는 근거가 아니다', () => {
  test.each([
    ['합성약 A 투여 후 간수치 상승. ALT 180 확인.', 'AST 180이 확인되었다.'],
    ['합성약 A 500mg 투여 후 발진.', 'ANC 500이 확인되었다.'],
    ['합성약 A 투여 38분 후 발진. 발열 30분간 지속.', '체온 38℃였다.'],
    ['합성약 A 투여 후 발진. 정상 참고 ANC <500/µL.', '환자 ANC <500/µL로 확인되었다.'],
    ['합성약 A 투여 후 발진. CTCAE 기준 ANC 500 미만은 Grade 3이다.', '환자 ANC 500이 확인되었다.'],
  ])('%s', (rawText, opinion) => {
    expect(verifyNumericFormulationGuard({ rawText, opinion }).violations.map((item) => item.details?.reason)).toEqual(['missing_evidence']);
  });
});

describe('증상 묶기 제안이 이상반응 행을 지우지 않는다', () => {
  const row = (term: string) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '', action: '' });
  const adr = (...terms: string[]) => ({ id: 'a', kind: 'adr', label: '', summary: '', applied: false, payload: { adrRows: terms.map(row) } }) as StructuredProposal;
  const group = { id: 'g', kind: 'symptomGroup', label: '', summary: '', applied: false, payload: { symptoms: ['인후통', '발열'], diagnosis: '무과립구증' } } as StructuredProposal;
  const termsAfter = (current: string[], proposed: string[]) => {
    const c: AdrCase = { ...createBlankCase(), adrRows: current.map(row) };
    return (preserveProposedSymptoms(adr(...proposed), [adr(...proposed), group], c).payload.adrRows as AdrCase['adrRows']).map((item) => item.term);
  };

  test('AI가 진단명 행만 주고 증상은 표에 없으면 진단명 행을 남긴다', () => {
    expect(termsAfter([], ['무과립구증'])).toEqual(['무과립구증']);
  });

  test('표에 증상 행이 있으면 승인 전까지 증상 행을 유지한다', () => {
    expect(termsAfter(['인후통', '발열'], ['무과립구증'])).toEqual(['인후통', '발열']);
  });
});
