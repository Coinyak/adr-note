import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { resolveAutoDistilledDetail, sanitizeClinicalDetail, withDistilledDetail } from '../utils/detailDistill';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';

const RAW_EMR = [
  '외래경과 작성과: 내과 (2026-03-12)',
  'S] 주호소: 전신 발진',
  'O] BP 120/80, BT 38.2',
  'P] 가상약 100mg PO',
  '작성자: 합성 기록자',
].join('\n');

function rawEmrCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'n02_synthetic',
    isBlank: false,
    detail: RAW_EMR,
    rawEmr: '',
    ...over,
  };
}

describe('N02 — 상세내용 정리에서 불확실성·부정·과거 의미 보존', () => {
  test('확인 필요·추정·※ 미복용 설명을 지우지 않는다', () => {
    const withNeedCheck = sanitizeClinicalDetail('가상약 중단 (확인 필요)');
    expect(withNeedCheck).toContain('확인 필요');
    expect(withNeedCheck).toContain('가상약 중단');

    const withEstimate = sanitizeClinicalDetail('추정: 가상약 복용 후 발진이 발생하였다.');
    expect(withEstimate).toContain('추정');
    expect(withEstimate).toContain('발진');

    const boldEstimate = sanitizeClinicalDetail('**추정:** 가상약 투여 후 두통이 발생하였다.');
    expect(boldEstimate).toContain('추정');
    expect(boldEstimate).toContain('두통');

    const noteLine = sanitizeClinicalDetail('※ 가상약은 복용하지 않았음');
    expect(noteLine).toContain('가상약은 복용하지 않았음');
    expect(noteLine).not.toContain('※');
  });

  test('내부 문맥 표식은 숨기되 부정·과거·불확실 의미는 자연어로 남긴다', () => {
    const negated = sanitizeClinicalDetail('가상약 복용 후 발진 [negated]');
    expect(negated).not.toMatch(/\[negated\]/i);
    expect(negated).toMatch(/부정|없|아님/);

    const historical = sanitizeClinicalDetail('과거 두드러기 병력 [historical]');
    expect(historical).not.toMatch(/\[historical\]/i);
    expect(historical).toMatch(/과거|기왕력/);

    const uncertain = sanitizeClinicalDetail('합성약 B 투여 후 어지럼 [uncertain]');
    expect(uncertain).not.toMatch(/\[uncertain\]/i);
    expect(uncertain).toMatch(/불확실|추정|확인 필요/);

    const ordered = sanitizeClinicalDetail('합성약 B 10mg 예정 [ordered_only]');
    expect(ordered).not.toMatch(/\[ordered_only\]/i);
    expect(ordered).toContain('처방');
  });

  test('일반 임상 괄호·가명 토큰·내부 스팬 ID 처리는 유지한다', () => {
    const result = sanitizeClinicalDetail(
      '68세 여성 (S0001) 고혈압 기저치 (정상치 0-40), [PATIENT_1] 합성약 A 복용 후 발진 발생, 투여 중단 후 3일째 호전.',
    );
    expect(result).toContain('(정상치 0-40)');
    expect(result).toContain('[PATIENT_1]');
    expect(result).not.toMatch(/S0001/);
    expect(result).toBe(
      '68세 여성 고혈압 기저치 (정상치 0-40), [PATIENT_1] 합성약 A 복용 후 발진 발생, 투여 중단 후 3일째 호전.',
    );
  });

  test('자동 정리 1회·원본 복원에서 원시 EMR과 원래 본문을 잃지 않는다', () => {
    const cur = rawEmrCase();
    const aiDetail = [
      '추정: 가상약 복용 후 발진이 발생하였다 (확인 필요).',
      '※ 가상약은 복용하지 않았음 [uncertain]',
    ].join('\n');
    const sanitized = resolveAutoDistilledDetail(cur, aiDetail);
    expect(sanitized).toContain('추정');
    expect(sanitized).toContain('확인 필요');
    expect(sanitized).toContain('가상약은 복용하지 않았음');
    expect(sanitized).not.toMatch(/\[uncertain\]/i);

    const applied = withDistilledDetail({ ...cur, detail: sanitized }, cur, sanitized);
    expect(applied.detail).toBe(sanitized);
    expect(applied.rawEmr).toBe(RAW_EMR);
    expect(applied.originalDetail).toBe(RAW_EMR);
    expect(applied.rawEmrLocked).toBe(true);
    expect(applied.detailDistilledOnce).toBe(true);
    // 자동 정리는 1회만 하고, 복원 지점의 원본은 그대로 남아 있다.
    expect(resolveAutoDistilledDetail(applied, '다른 정리본 (확인 필요)')).toBe('');
    expect(applied.rawEmr).toBe(RAW_EMR);
    expect(applied.originalDetail).toBe(RAW_EMR);
  });
});

describe('N04 — 최종 인과성 결론만 대조하고 과거·비교·괄호 근거를 보존', () => {
  const summary = (over: Partial<AdrCase['evalSummary']> = {}): AdrCase['evalSummary'] => ({
    ...createBlankCase().evalSummary,
    who: 'Possible (가능함)',
    kor: '3점 (Possible)',
    naranjo: '4점 (Possible)',
    ...over,
  });

  test('비교·대안 등급과 과거 평가는 최종 결론으로 오인하거나 일괄 치환하지 않는다', () => {
    const comparison = 'WHO-UMC Probable로 볼 근거는 부족하며, WHO-UMC Possible로 평가했다.';
    const resultComparison = reconcileOpinionCausality(comparison, summary());
    expect(resultComparison.opinion).toBe(comparison);
    expect(resultComparison.conflicts).toEqual([]);

    const pastAndCurrent = '과거에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Possible로 평가했다.';
    const resultPast = reconcileOpinionCausality(pastAndCurrent, summary());
    expect(resultPast.opinion).toBe(pastAndCurrent);
    expect(resultPast.conflicts).toEqual([]);

    const initialAndFinal = '초기에는 WHO-UMC Possible로 평가했으나 최종적으로 WHO-UMC Probable로 평가했다.';
    const resultFinal = reconcileOpinionCausality(initialAndFinal, summary({ who: 'Probable (상당히 확실함)' }));
    expect(resultFinal.opinion).toBe(initialAndFinal);
    expect(resultFinal.conflicts).toEqual([]);
  });

  test('괄호 근거는 등급명으로 바꾸지 않고 보존한다', () => {
    const withBasis = 'WHO-UMC Possible (재투여 기록 없음)로 평가했다.';
    const matching = reconcileOpinionCausality(withBasis, summary());
    expect(matching.opinion).toBe(withBasis);
    expect(matching.conflicts).toEqual([]);

    const mismatch = reconcileOpinionCausality(withBasis, summary({ who: 'Probable (상당히 확실함)' }));
    expect(mismatch.opinion).toBe(withBasis);
    expect(mismatch.conflicts).toHaveLength(1);
    expect(mismatch.conflicts[0]).toMatchObject({
      field: 'who',
      found: 'Possible (재투여 기록 없음)',
      expected: 'Probable (상당히 확실함)',
      applied: false,
    });
    expect(mismatch.conflicts[0].sentence).toContain(withBasis);

    // [0.1.46 최종 범위 축소] 비등급 괄호 설명이 붙은 WHO 표기는 자동 치환하지 않고 원문을 보존한다.
    const applied = reconcileOpinionCausality(withBasis, summary({ who: 'Probable (상당히 확실함)' }), { apply: true });
    expect(applied.opinion).toBe(withBasis);
    expect(applied.conflicts[0]).toMatchObject({ applied: false, autoFixable: false });
  });

  test('척도 점수 뒤 괄호 근거도 등급명으로 바꾸지 않고 보존한다', () => {
    const withBasis = 'Naranjo 4점 (재투여 기록 없음)로 평가했다.';
    const matching = reconcileOpinionCausality(withBasis, summary());
    expect(matching.opinion).toBe(withBasis);
    expect(matching.conflicts).toEqual([]);

    // [0.1.46 최종 범위 축소] 비등급 괄호 설명이 붙은 점수 표기는 자동 치환하지 않고 원문을 보존한다.
    const applied = reconcileOpinionCausality(
      withBasis,
      summary({ naranjo: '1점 (Possible)' }),
      { apply: true },
    );
    expect(applied.opinion).toBe(withBasis);
    expect(applied.conflicts[0]).toMatchObject({ applied: false, autoFixable: false });
  });

  test('[0.1.46 PART A 변경] 과거·현재 혼재 문장은 자동 치환하지 않고 원문을 보존하며 확인 전용으로 남긴다', () => {
    // 이전 기대 동작: 대비 접속사로 분리해 현재 결론(Possible→Unlikely)만 자동 치환.
    // 변경 이유: PART A 확정 범위상 과거·현재 혼재 문장은 직접 확인 대상으로 제한한다.
    const pastAndCurrent = '과거에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Possible로 평가했다.';
    const target = summary({ who: 'Unlikely (가능성 적음)' });
    const warnOnly = reconcileOpinionCausality(pastAndCurrent, target);
    expect(warnOnly.opinion).toBe(pastAndCurrent);
    expect(warnOnly.conflicts).toHaveLength(1);
    expect(warnOnly.conflicts[0]).toMatchObject({ found: 'Possible', expected: 'Unlikely (가능성 적음)', autoFixable: false, applied: false });

    const applied = reconcileOpinionCausality(pastAndCurrent, target, { apply: true });
    expect(applied.opinion).toBe(pastAndCurrent);
    expect(applied.conflicts[0]).toMatchObject({ autoFixable: false, applied: false });
  });

  test('[0.1.46 PART A 변경] 한국형·Naranjo 과거·현재 혼재 문장도 자동 치환하지 않고 확인 전용으로 남긴다', () => {
    // 이전 기대 동작: 각 척도의 마지막 현재 결론만 자동 치환.
    // 변경 이유: PART A 확정 범위상 과거·현재 혼재 및 복수 점수 문장은 직접 확인 대상으로 제한한다.
    const opinion = '한국형 6점 (Probable)로 보았으나 한국형 3점 (Possible)로 최종 평가했고, Naranjo 7점 (Probable)은 참고치였으나 Naranjo 4점 (Possible)로 평가했다.';
    const matching = reconcileOpinionCausality(opinion, summary());
    expect(matching.opinion).toBe(opinion);
    expect(matching.conflicts).toEqual([]);

    const mismatchSummary = summary({ kor: '2점 (Unlikely)', naranjo: '1점 (Possible)' });
    const warnOnly = reconcileOpinionCausality(opinion, mismatchSummary);
    expect(warnOnly.opinion).toBe(opinion);
    expect(warnOnly.conflicts.map((item) => item.field).sort()).toEqual(['kor', 'naranjo']);
    expect(warnOnly.conflicts.every((item) => !item.applied && item.autoFixable === false)).toBe(true);
    const applied = reconcileOpinionCausality(opinion, mismatchSummary, { apply: true });
    expect(applied.opinion).toBe(opinion);
  });

  test('쌍별 평가표와 대조할 때도 비교·과거 등급이 아니라 최종 결론만 본다', () => {
    const comparison = reconcileOpinionCausality('합성약 A — 발진: WHO-UMC Probable로 볼 근거는 부족하며, WHO-UMC Possible (재투여 기록 없음)로 평가했다.', {
      ...createBlankCase().evalSummary, who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '4점 (Possible)',
      pairEvals: [{
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
        kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '회복됨',
      }],
    });
    expect(comparison.conflicts).toEqual([]);

    const mismatch = reconcileOpinionCausality('합성약 A — 발진: 과거에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Possible로 평가했다.', {
      ...createBlankCase().evalSummary, who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '5점 (Probable)',
      pairEvals: [{
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복됨',
      }],
    });
    // 어느 쪽이 결론인지 추측하지 않고, 다른 등급이 함께 적혀 있다고만 알린다.
    expect(mismatch.conflicts).toEqual([]);
    expect(mismatch.warnings.join()).toContain('다른 값(Possible)도');
  });

  test('단일 쌍 불일치는 검토 가드에서 자동 동기화하지 않고 충돌 카드로 남긴다', () => {
    const base = createBlankCase();
    const working: AdrCase = {
      ...base,
      id: 'n04_guard',
      opinion: 'WHO-UMC Unlikely로 평가했다.',
      evalSummary: summary(),
    };
    const warnings = new Set<string>();
    const guarded = applyReviewCausalityGuardrails(working, [], warnings);
    expect(guarded.working.opinion).toBe(working.opinion);
    expect(guarded.conflicts).toHaveLength(1);
    expect(guarded.conflicts[0]).toMatchObject({ found: 'Unlikely', expected: 'Possible (가능함)', applied: false });
    expect(Array.from(warnings).length).toBeGreaterThan(0);
  });
});
