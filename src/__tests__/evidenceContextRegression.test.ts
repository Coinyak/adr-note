import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { hasObjectiveSevereEvidence, reconcileAdrSeverity } from '../domain/severityInference';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { verifyParity } from '../domain/verification/parityGuard';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';
import { sanitizeClinicalDetail } from '../utils/detailDistill';

const stopActionOf = (source: string, drug = '합성약 A') =>
  applyRecordedDrugActionGuardrail([{ drug, action: '투여중지' }], source).rows[0].action;

describe('약물 조치 — 실제 중단은 지우지 않고 중단하지 않은 경우만 비운다', () => {
  test.each([
    '합성약 A 복용 중 발진 발생하여 중단함.',
    '합성약 A 10mg 복용 후 발진이 심해 바로 중단.',
    '합성약 A 투여 후 발진 발생하였고 주치의 판단하에 중단.',
    '합성약 A 복용 후 발진. 환자 스스로 중단함.',
    '합성약 A 복용 후 발진. 환자가 임의로 중단함.',
    '합성약 A 투여 후 발진. 외래에서 중단함.',
    '합성약 A 투여 후 발진. 의심약 중단.',
    '합성약 A 투여 후 발진. 원인약제 중단함.',
    '합성약 A 투여 후 발진. 해당 약물을 중단함.',
    '합성약 A, 합성약 B 모두 중단.',
    '합성약 A 10mg, 합성약 B 5mg 중단.',
    '발진으로 합성약 A, 합성약 B, 합성약 C를 중단함.',
    '합성약 A 중단 시 발진이 호전됨.',
    '합성약 A 중단하고 합성약 B 유지함.',
    '합성약 A를 중단하였다가 재투여 후 계속 복용 중.',
    '합성약 A를 합성약 B로 교체함.',
    '합성약 A 투여 후 발진. 즉시 약물 중단하고 항히스타민제 투여.',
    '발진이 나타났을 때 합성약 A를 중단함.',
  ])('실제 중단을 유지한다: %s', (source) => {
    expect(stopActionOf(source)).toBe('투여중지');
  });

  test.each([
    '합성약 A는 유지하고 합성약 B를 중단함.',
    '합성약 A 복용 후 발진. 합성약 B는 중단함.',
    '합성약 B를 합성약 A로 교체함.',
    '합성약 A was not discontinued.',
  ])('중단하지 않았거나 다른 약의 조치가 분명하면 비운다: %s', (source) => {
    expect(stopActionOf(source)).toBe('');
  });

  test.each([
    '합성약 A 중단 시 반동 위험이 있어 유지함.',
    '합성약 A 중단을 권하였으나 환자가 원치 않아 계속 복용.',
    '합성약 A 중단을 권하였으나, 환자가 계속 복용함.',
    '합성약 A 중단을 지시하였으나 환자가 계속 복용함.',
    '합성약 A 중단을 거부하고 계속 복용.',
    '합성약 A 투여 중단을 보류하고 유지함.',
    '합성약 A 투여 중단을 보류함.',
    '합성약 A 과거 중단력 있음, 현재 복용 중.',
    '합성약 A 중단 필요성 설명함.',
    '보호자가 합성약 A 중단 원함.',
    '합성약 A 유지, 합성약 B 중단.',
    '합성약 A 복용 중 식사 중단.',
    '합성약 A 복용 후 발진. 스테로이드 연고 중단.',
    '합성약 A 복용 후 발진. 비교약물 중단함.',
    '합성약 A 복용 후 발진. 수액세트 교체함.',
  ])('시행 여부나 대상이 애매하면 값을 남기고 확인 안내를 단다: %s', (source) => {
    const result = applyRecordedDrugActionGuardrail([{ drug: '합성약 A', action: '투여중지' }], source);
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings.join()).toContain('확인하세요');
  });
});

describe('중대성 — 부정·경험자는 사건에 직접 걸릴 때만 적용한다', () => {
  test.each([
    '무과립구증으로 항암 치료 불가하여 중단함.',
    '무과립구증이 발생하여 항암제 재투여 불가 판정.',
    '재입원 치료에도 호전 없음.',
    '재입원 당시 발열 없음.',
    '재입원하여 확인 필요한 검사를 시행함.',
    '보호자 진술에 따르면 환자가 폐렴으로 재입원함.',
    '보호자에 의하면 호흡곤란으로 재입원함.',
    '보호자 요청으로 재입원함.',
    '보호자가 응급실로 데려와 재입원함.',
    '환자는 흉통은 부인하였으나 호흡곤란으로 재입원함.',
    '흉통 부인, 호흡곤란으로 재입원함.',
    '딸꾹질로 재입원함.',
    '무과립구증 협진 요청함.',
    '호흡곤란으로 즉시 재입원함.',
    '재입원이 불가피하였음.',
    '무과립구증 의심되어 검사 시행.',
  ])('환자의 실제 중대 사건을 유지한다: %s', (detail) => {
    expect(hasObjectiveSevereEvidence(detail)).toBe(true);
  });

  test.each([
    '남편이 재입원함.',
    '환자의 남편이 폐렴으로 재입원함.',
    '환자의 부인이 재입원함.',
    '어머니 재입원함.',
    '재입원으로 이어지지 않았다.',
    '무과립구증으로 진단되지 않았다.',
    '무과립구증으로 볼 수 없음.',
    '발진 시 재입원하기로 함.',
    '무과립구증 위험이 있어 모니터링함.',
    '무과립구증 예방 위해 검사함.',
    '무과립구증 발생 시 중단 예정.',
    '무과립구증 가능성 설명함.',
    '역격리 필요 시 시행 예정.',
    '악화되면 재입원하기로 함.',
  ])('환자의 실제 사건이 아니면 중대로 올리지 않는다: %s', (detail) => {
    expect(hasObjectiveSevereEvidence(detail)).toBe(false);
  });

  test('보호자 진술로 확인된 재입원은 비중대 행을 중대로 올린다', () => {
    const c: AdrCase = {
      ...createBlankCase(), id: 'severity_informant', isBlank: false,
      detail: '보호자 진술에 따르면 발진으로 환자가 재입원함.',
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
    };
    expect(reconcileAdrSeverity(c).adrRows[0].sae).toBe('중대 (의학적으로 중요)');
  });
});

describe('인과성 등급 — 시점 표현이 평가가 아니라 증상을 꾸미면 최종 결론으로 대조한다', () => {
  const evalSummary: AdrCase['evalSummary'] = {
    ...createBlankCase().evalSummary, who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가',
  };
  const parityOf = (opinion: string) => verifyParity({
    opinion,
    pairEvals: [{
      id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '', naranjo: '',
      ctcae: 'G1', sae: '비중대', outcome: '회복됨',
    }],
  });

  test.each([
    '합성약 A 투여 당시 발생한 발진으로 WHO-UMC 기준 Probable로 평가한다.',
    '합성약 A 투여 당시 발생한 발진은 WHO-UMC 기준 Probable로 평가하였다.',
    '합성약 A의 발진은 기존에 알려진 이상반응으로 WHO-UMC 기준 Probable로 평가한다.',
    '합성약 A 투여 초기 발생한 발진은 Probable로 평가한다.',
    '합성약 A의 발진은 이전 노출력이 없어 Probable로 평가한다.',
    '합성약 A의 발진은 이전에는 없던 증상으로 Probable로 평가하였다.',
    '합성약 A의 발진은 비교적 시간 관계가 명확해 Probable로 평가한다.',
    '합성약 A의 발진은 WHO-UMC Probable (상당히 확실함)로 판단되고 다른 원인은 배제된다.',
  ])('불일치를 충돌로 남긴다: %s', (opinion) => {
    const result = reconcileOpinionCausality(opinion, evalSummary);
    expect(result.opinion).toBe(opinion);
    expect(result.conflicts).toHaveLength(1);
    expect(parityOf(opinion).conflicts).toHaveLength(1);
  });

  test.each([
    '합성약 A의 발진은 현재 Possible로 평가하며, 과거에는 Probable로 평가했었다.',
    '합성약 A의 발진은 Possible로 평가한다. 기존 보고서의 WHO-UMC Probable 판정은 참고만 한다.',
    '합성약 A의 발진은 Possible로 평가한다. 초기 평가에서는 Probable였다.',
  ])('과거 평가를 뒤에 적어도 최종 결론으로 바꾸지 않는다: %s', (opinion) => {
    expect(reconcileOpinionCausality(opinion, evalSummary).conflicts).toEqual([]);
  });
});

describe('상세내용 — 이미 부정으로 끝난 문장에 부정 표기를 겹치지 않는다', () => {
  test('부정 서술어 뒤의 표식만 제거하고 나머지는 상태를 남긴다', () => {
    expect(sanitizeClinicalDetail('오심 없음 [negated].')).toBe('오심 없음.');
    expect(sanitizeClinicalDetail('흉통 부인함 [negated].')).toBe('흉통 부인함.');
    expect(sanitizeClinicalDetail('발열 [negated].')).toBe('발열 (부정).');
    expect(sanitizeClinicalDetail('기침 없는 발열 [negated].')).toBe('기침 없는 발열 (부정).');
    expect(sanitizeClinicalDetail('오심 없음, 발열 [negated].')).toBe('오심 없음, 발열 (부정).');
  });
});
