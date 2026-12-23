import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { reconcileAdrSeverity, severityRecordNotices } from '../domain/severityInference';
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

  test('원문에 조치 기록이 없거나 직접 부정됐거나 표의 다른 약에 적힌 조치만 비운다', () => {
    for (const source of ['합성약 A was not discontinued.', '합성약 A를 중단하지 않음.', '합성약 AB를 중단함.', '합성약 A 복용 후 발진 발생.']) {
      expect(stopActionOf(source), source).toBe('');
    }
    const rows = ['합성약 A', '합성약 B'].map((drug) => ({ drug, action: '투여중지' }));
    expect(applyRecordedDrugActionGuardrail(rows, '합성약 A 유지. 합성약 B 중단.').rows.map((row) => row.action)).toEqual(['', '투여중지']);
  });

  test.each([
    '합성약 A 중단 시 반동 위험이 있어 유지함.',
    '합성약 A 중단을 권하였으나 환자가 원치 않아 계속 복용.',
    '합성약 A 중단을 거부하고 계속 복용.',
    '합성약 A 투여 중단을 보류함.',
    '합성약 A 과거 중단력 있음, 현재 복용 중.',
    '합성약 A 중단 필요성 설명함.',
  ])('시행 여부나 대상이 애매하면 AI 값을 남기고 확인 안내를 단다: %s', (source) => {
    const result = applyRecordedDrugActionGuardrail([{ drug: '합성약 A', action: '투여중지' }], source);
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings.join()).toContain('확인하세요');
  });
});

describe('중대성 — 코드는 숫자만 판정하고 서술은 원문 그대로 참고로 보여 준다', () => {
  const caseOf = (detail: string, sae = '비중대'): AdrCase => ({
    ...createBlankCase(), id: 'severity_notice', isBlank: false, detail,
    adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae, action: '' }],
  });

  test('재입원·사망 같은 서술은 누구의 일이든 AI가 정한 중대성을 바꾸지 않는다', () => {
    for (const detail of ['환자가 폐렴으로 재입원함.', '남편이 재입원함.', '악화되면 재입원하기로 함.', '무과립구증 위험이 있어 모니터링함.', '호전되지 않아 사망함.']) {
      expect(reconcileAdrSeverity(caseOf(detail)).adrRows[0].sae, detail).toBe('비중대');
    }
  });

  test('비중대로 둔 행에 관련 기록이 있으면 원문을 인용해 참고 안내를 남긴다', () => {
    const notice = severityRecordNotices(caseOf('합성약 A 투여함. 발진으로 재입원함.'));
    expect(notice).toHaveLength(1);
    expect(notice[0]).toContain('발진으로 재입원함');
    expect(severityRecordNotices(caseOf('발진으로 재입원함.', '중대 (입원 또는 입원기간 연장)'))).toEqual([]);
    for (const detail of ['발진 발생 후 호전됨.', '재입원하지 않았다.', '재입원 없음.']) {
      expect(severityRecordNotices(caseOf(detail)), detail).toEqual([]);
    }
  });

  test('한 글자 증상명을 열흘 같은 다른 단어에서 찾아 남의 기록을 붙이지 않는다', () => {
    const c = caseOf('발진으로 열흘 뒤 재입원하였다.');
    const notices = severityRecordNotices({ ...c, adrRows: [{ ...c.adrRows[0], term: '열' }, c.adrRows[0]] });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^발진:/);
  });

  test('측정된 ANC가 500 미만이면 뒤에 다른 치료의 부정이 와도 중대로 올린다', () => {
    const saeOf = (detail: string, term: string) => reconcileAdrSeverity({ ...caseOf(detail), adrRows: [{ ...caseOf(detail).adrRows[0], term }] }).adrRows[0].sae;
    for (const detail of ['ANC 320으로 항암 불가.', 'ANC 318(감소) 확인.']) {
      expect(saeOf(detail, '호중구감소증'), detail).toBe('중대 (의학적으로 중요)');
    }
    expect(saeOf('ANC 1200 확인.', '호중구감소증')).toBe('비중대');
    // 호중구와 무관한 행에는 다른 약 때문에 측정된 수치를 옮겨 붙이지 않는다.
    expect(saeOf('합성약 B 항암치료 중 ANC 320/µL. 합성약 A 투여 후 가벼운 오심.', '오심')).toBe('비중대');
    expect(saeOf('합성약 A 투여 후 췌장염. ANC 320/µL.', 'pancreatitis')).toBe('비중대');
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

  test('등급·점수가 평가표와 다른 값도 함께 적혀 있으면 안내하고, 같은 값만 있으면 안내하지 않는다', () => {
    const grades = reconcileOpinionCausality('WHO-UMC Possible로 보았으나 재평가하여 Unlikely로 판정함.', evalSummary);
    expect(grades.conflicts).toEqual([]);
    expect(grades.warnings.join()).toContain('WHO-UMC Possible)와 다른 값(Unlikely)도');
    const scored = { ...evalSummary, kor: '3점 (Possible)', naranjo: '3점 (Possible)' };
    const both = reconcileOpinionCausality('한국형 3점이었으나 한국형 6점으로 평가함. Naranjo 3점, 재투여 후 Naranjo 5점.', scored);
    expect(both.conflicts).toEqual([]);
    expect(both.warnings).toHaveLength(2);
    expect(both.warnings.join()).toContain('한국형 3점)와 다른 값(6점)도');
    expect(reconcileOpinionCausality('한국형 3점, Naranjo 3점으로 WHO-UMC Possible로 평가함.', scored).warnings).toEqual([]);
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
