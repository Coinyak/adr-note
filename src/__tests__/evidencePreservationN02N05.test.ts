import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { resolveAutoDistilledDetail, sanitizeClinicalDetail, withDistilledDetail } from '../utils/detailDistill';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { verifyParity } from '../domain/verification/parityGuard';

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

const row = (drug: string, action: string) => ({ drug, action });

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

    const applied = reconcileOpinionCausality(withBasis, summary({ who: 'Probable (상당히 확실함)' }), { apply: true });
    expect(applied.opinion).toBe('WHO-UMC Probable (재투여 기록 없음)로 평가했다.');
    expect(applied.conflicts[0].applied).toBe(true);
  });

  test('척도 점수 뒤 괄호 근거도 등급명으로 바꾸지 않고 보존한다', () => {
    const withBasis = 'Naranjo 4점 (재투여 기록 없음)로 평가했다.';
    const matching = reconcileOpinionCausality(withBasis, summary());
    expect(matching.opinion).toBe(withBasis);
    expect(matching.conflicts).toEqual([]);

    const applied = reconcileOpinionCausality(
      withBasis,
      summary({ naranjo: '1점 (Possible)' }),
      { apply: true },
    );
    expect(applied.opinion).toBe('Naranjo 1점 (재투여 기록 없음)로 평가했다.');
  });

  test('실제 불일치를 적용하면 최종 결론만 바꾸고 과거 평가는 유지한다', () => {
    const pastAndCurrent = '과거에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Possible로 평가했다.';
    const target = summary({ who: 'Unlikely (가능성 적음)' });
    const warnOnly = reconcileOpinionCausality(pastAndCurrent, target);
    expect(warnOnly.opinion).toBe(pastAndCurrent);
    expect(warnOnly.conflicts).toHaveLength(1);
    expect(warnOnly.conflicts[0].found).toBe('Possible');
    expect(warnOnly.conflicts[0].expected).toBe('Unlikely (가능성 적음)');

    const applied = reconcileOpinionCausality(pastAndCurrent, target, { apply: true });
    expect(applied.opinion).toBe('과거에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Unlikely로 평가했다.');
  });

  test('한국형·Naranjo도 최종 결론만 대조하고 선택 적용한다', () => {
    const opinion = '한국형 6점 (Probable)로 보았으나 한국형 3점 (Possible)로 최종 평가했고, Naranjo 7점 (Probable)은 참고치였으나 Naranjo 4점 (Possible)로 평가했다.';
    const matching = reconcileOpinionCausality(opinion, summary());
    expect(matching.opinion).toBe(opinion);
    expect(matching.conflicts).toEqual([]);

    const mismatchSummary = summary({ kor: '2점 (Unlikely)', naranjo: '1점 (Possible)' });
    const warnOnly = reconcileOpinionCausality(opinion, mismatchSummary);
    expect(warnOnly.opinion).toBe(opinion);
    expect(warnOnly.conflicts.map((item) => item.field).sort()).toEqual(['kor', 'naranjo']);
    const applied = reconcileOpinionCausality(opinion, mismatchSummary, { apply: true });
    expect(applied.opinion).toContain('한국형 6점 (Probable)로 보았으나');
    expect(applied.opinion).toContain('한국형 2점 (Unlikely)로 최종 평가했고');
    expect(applied.opinion).toContain('Naranjo 7점 (Probable)은 참고치였으나');
    expect(applied.opinion).toContain('Naranjo 1점 (Possible)로 평가했다');
    expect(applied.opinion.replace(/한국형 2점 \(Unlikely\)/, '')).toContain('한국형 6점 (Probable)');
  });

  test('V4 패리티 검증도 비교·과거 등급이 아니라 최종 결론만 대조한다', () => {
    const comparison = verifyParity({
      opinion: '합성약 A — 발진: WHO-UMC Probable로 볼 근거는 부족하며, WHO-UMC Possible (재투여 기록 없음)로 평가했다.',
      pairEvals: [{
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
        kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '회복됨',
      }],
    });
    expect(comparison.ok).toBe(true);
    expect(comparison.conflicts).toEqual([]);

    const mismatch = verifyParity({
      opinion: '합성약 A — 발진: 과거에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Possible로 평가했다.',
      pairEvals: [{
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복됨',
      }],
    });
    // 어느 쪽이 결론인지 추측하지 않는다. 다른 등급이 함께 적힌 안내는 reconcileOpinionCausality가 남긴다.
    expect(mismatch.conflicts).toEqual([]);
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

describe('N05 — 약물 조치 동의어·부정·다른 약·향후 계획 구분', () => {
  test('동의어로 표현한 실제 중단 조치는 지우지 않는다', () => {
    for (const source of [
      '가상약을 끊었다.',
      '가상약 복용을 멈췄다.',
      '가상약 투여를 종료했다.',
      '가상약 복용을 중단했다.',
      '합성약 B 20mg을 끊었음.',
      '합성약 B 투여를 멈추었다.',
    ]) {
      const drug = source.includes('합성약 B') ? '합성약 B 20mg' : '가상약';
      const result = applyRecordedDrugActionGuardrail([row(drug, '투여중지')], source);
      expect(result.rows[0].action, source).toBe('투여중지');
      expect(result.warnings, source).toEqual([]);
    }
  });

  test('부정된 중단 문장은 원문을 정확히 인용해도 실제 조치로 확정하지 않는다', () => {
    for (const source of [
      '가상약 복용을 중단하지 않았다.',
      '가상약 투여를 중단하지 않았음.',
      '가상약을 끊지 않았다.',
      '가상약 복용을 멈추지 않았다.',
      '가상약을 중단 안 했다.',
    ]) {
      const result = applyRecordedDrugActionGuardrail([row('가상약', '투여중지')], source);
      expect(result.rows[0].action, source).toBe('');
      expect(result.warnings.length, source).toBeGreaterThan(0);
    }

    const positive = applyRecordedDrugActionGuardrail(
      [row('가상약', '투여중지')],
      '가상약 복용을 중단했고 발진은 호전되지 않았다.',
    );
    expect(positive.rows[0].action).toBe('투여중지');
  });

  test('같은 절을 정확히 인용해도 V1 통과만으로 실제 조치가 되지 않는다', () => {
    const raw = '가상약 복용을 중단하지 않았다.';
    const doc = indexEmrLocal(raw, 'n05_v1_synthetic', { referenceDate: '2026-12-16' });
    const span = doc.spans[0];
    const v1 = verifySpanConTextGuard({
      suspectRows: [{ drug: '가상약', evidenceSpans: [{ spanId: span.spanId, quote: span.rawExcerpt }] }],
      spans: doc.spans,
      annotations: doc.annotations,
    });
    expect(v1.ok).toBe(true);
    const guarded = applyRecordedDrugActionGuardrail([row('가상약', '투여중지')], raw);
    expect(guarded.rows[0].action).toBe('');
  });

  test('향후 계획·조건부 중단은 확정하지 않고 확인 안내와 함께 남긴다', () => {
    for (const source of [
      '가상약 복용 후 발진이 발생하면 중단할 계획이다.',
      '가상약은 발진 시 중단할 예정이다.',
      '가상약 중단을 고려 중이다.',
      '가상약을 중단할 수 있다.',
      '가상약 중단이 필요하면 시행한다.',
    ]) {
      const result = applyRecordedDrugActionGuardrail([row('가상약', '투여중지')], source);
      expect(result.rows[0].action, source).toBe('투여중지');
      expect(result.warnings.join(), source).toContain('확인하세요');
    }

    const planThenActual = applyRecordedDrugActionGuardrail(
      [row('가상약', '투여중지')],
      '가상약 중단을 고려했고 실제로 중단했다.',
    );
    expect(planThenActual.rows[0].action).toBe('투여중지');
  });

  test('기존 정상 동작(교체 처방·사용자 입력 표·병용약·감량)을 유지한다', () => {
    const existingPositive = applyRecordedDrugActionGuardrail(
      [row('합성약 A 10mg IV', '투여중지')],
      '합성약 A 10mg IV 투여 후 발진. 이후 합성약 A 투여 중단.',
    );
    expect(existingPositive.rows[0].action).toBe('투여중지');

    const prior = applyRecordedDrugActionGuardrail(
      [row('합성약 C', '투여중지')],
      '합성약 C 복용 후 발진 발생.',
      [row('합성약 C', '투여중지')],
    );
    expect(prior.rows[0].action).toBe('투여중지');

    const switchSource = [
      '외래경과     작성과: 심장내과  (2026-11-27)',
      '정규 오더 >',
      '  (1) 합성약 Alpha 20mg tab 1 tab [P.O] 1일 1회',
      '',
      '외래경과     작성과: 심장내과  (2026-12-01)',
      '정규 오더 >',
      '  (1) 합성약 Beta 10mg tab 1 tab [P.O] 1일 1회',
    ].join('\n');
    const switchResult = applyRecordedDrugActionGuardrail([row('합성약 Alpha 20mg tab', '투여중지')], switchSource);
    expect(switchResult.rows[0].action).toBe('투여중지');

    const reduced = applyRecordedDrugActionGuardrail(
      [row('합성약 B', '용량감소')],
      '합성약 B를 20mg에서 10mg으로 감량하였다.',
    );
    expect(reduced.rows[0].action).toBe('용량감소');
  });
});
