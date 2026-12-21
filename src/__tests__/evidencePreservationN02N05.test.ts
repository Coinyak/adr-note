import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, EditQuestionItem } from '../types/adr';
import {
  resolveAutoDistilledDetail,
  sanitizeClinicalDetail,
  withDistilledDetail,
} from '../utils/detailDistill';
import {
  hasObjectiveSevereEvidence,
  inferObjectiveCtcaeFromCase,
  reconcileAdrSeverity,
} from '../domain/severityInference';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { reconcileCaseClarifications } from '../workspace/reviewSnapshot';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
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

describe('N03 — 부정·조건·보호자·참고 기준을 실제 재입원으로 오인하지 않는다', () => {
  test('동등한 한국어 부정 표현은 모두 중대 근거가 아니다', () => {
    const negatives = [
      '재입원하지 않았다.',
      '재입원은 없었다.',
      '재입원하지 않았음.',
      '재입원하지 않음.',
      '재입원 없었음.',
      '재입원한 적은 없다.',
      '재입원을 하지 않았다.',
      '입원하지 않았다.',
      '입원은 없었다.',
      '재입원이 필요하지 않았다.',
    ];
    for (const detail of negatives) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(false);
    }
  });

  test('조건부 고려·보호자 요청·참고 기준은 실제 환자 재입원이 아니다', () => {
    const nonEvents = [
      '재입원을 고려하였다.',
      '재입원이 필요하면 입원 치료 예정이다.',
      '재입원 가능성을 상담하였다.',
      '필요 시 재입원 고려.',
      '재입원 계획 중이다.',
      '재입원 예정이다.',
      '보호자가 재입원을 원하였다.',
      '가족이 재입원을 요청하였다.',
      '보호자 재입원 희망.',
      '재입원 기준: 퇴원 후 30일 이내 재입원.',
      '재입원 기준에 해당하면 중대 이상사례이다.',
    ];
    for (const detail of nonEvents) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(false);
    }
  });

  test('실제 환자 재입원·입원 연장·측정된 ANC는 기존대로 중대 근거로 인정한다', () => {
    for (const detail of [
      '환자가 재입원하였다.',
      '환자가 발열로 재입원하였다.',
      '보호자와 함께 재입원하였다.',
      '재입원 후 호전되지 않았다.',
      '입원 기준에 따라 입원 치료하였다.',
      '입원 기간이 3일 연장되었다.',
      '재입원 치료를 받았다.',
      'ANC 318/uL로 감소하였다.',
      'ANC 400 (참고치 1500-8000).',
    ]) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(true);
    }
    for (const detail of [
      '재입원하지 못하였다.',
      '재입원하지 않았습니다.',
      '재입원은 없었습니다.',
      '과거 재입원 병력이 있었다.',
      '재입원 병력이 있었다.',
    ]) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(false);
    }
  });

  test('부정·조건부 재입원 문장은 비중대 행과 CTCAE를 바꾸지 않는다', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'n03_synthetic',
      isBlank: false,
      detail: '가상약 투여 후 발진이 발생하였고 재입원하지 않았다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      suspectRows: [{
        drug: '가상약', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '',
      }],
    };
    expect(hasObjectiveSevereEvidence(c.detail)).toBe(false);
    expect(inferObjectiveCtcaeFromCase(c)).toBeNull();
    expect(reconcileAdrSeverity(c).adrRows[0].sae).toBe('비중대');

    const next = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(next.adrRows[0].sae).toBe('비중대');
  });

  test('확인된 반대 근거와 사용자가 답한 중대성 값의 충돌은 숨기지 않는다', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'n03_lock_conflict',
      isBlank: false,
      detail: '가상약 투여 후 발진이 발생하였고 환자가 재입원하였다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      editQuestionItems: [{
        id: 'q_sae', question: '중대한 이상사례인가요?', slot: 'sae', targetAdr: '발진',
        status: 'answered', selectedOption: '비중대',
        options: [{ label: '비중대', value: '비중대' }, { label: '중대', value: '중대' }],
      } as EditQuestionItem],
    };
    const reconciled = reconcileAdrSeverity(c);
    expect(reconciled.adrRows[0].sae).toBe('중대 (의학적으로 중요)');
    const after = reconcileCaseClarifications(c, reconciled);
    const question = (after.editQuestionItems ?? []).find((item) => item.question === '중대한 이상사례인가요?');
    expect(question?.status).toBe('reopened');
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
    expect(mismatch.ok).toBe(false);
    expect(mismatch.conflicts.some((item) => item.field === 'who' && item.found === 'Possible')).toBe(true);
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

  test('부분 문자열 약물명·배타 표현·다른 약 목적어를 대상 약 조치로 오인하지 않는다', () => {
    const partial = applyRecordedDrugActionGuardrail(
      [row('합성약 A', '투여중지')],
      '합성약 AB를 중단했다.',
    );
    expect(partial.rows[0].action).toBe('');

    for (const source of [
      '가상약 외 비교약을 중단했다.',
      '가상약 외에 비교약을 중단했다.',
      '가상약 대신 비교약을 중단했다.',
      '가상약 복용 중 비교약을 중단했다.',
    ]) {
      const result = applyRecordedDrugActionGuardrail([row('가상약', '투여중지')], source);
      expect(result.rows[0].action, source).toBe('');
    }

    const both = applyRecordedDrugActionGuardrail(
      [row('가상약', '투여중지')],
      '가상약과 비교약을 모두 중단했다.',
    );
    expect(both.rows[0].action).toBe('투여중지');
    const delayed = applyRecordedDrugActionGuardrail(
      [row('가상약', '투여중지')],
      '가상약 투여 후 3일째 중단했다.',
    );
    expect(delayed.rows[0].action).toBe('투여중지');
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

  test('다른 약만 중단한 문장은 대상 약의 중단으로 확정하지 않는다', () => {
    for (const source of [
      '가상약 복용 후 발진이 발생하였다. 비교약만 중단했다.',
      '가상약 복용 후 발진이 발생해 비교약만 중단했다.',
      '가상약 복용 후 발진. 비교약 중단.',
      '가상약 복용 후 발진이 발생해 비교약 B를 중단했다.',
      '비교약만 중단하고 가상약은 계속 복용했다.',
    ]) {
      const result = applyRecordedDrugActionGuardrail([row('가상약', '투여중지')], source);
      expect(result.rows[0].action, source).toBe('');
      expect(result.warnings.length, source).toBeGreaterThan(0);
    }

    const both = applyRecordedDrugActionGuardrail(
      [row('가상약', '투여중지')],
      '가상약과 비교약을 모두 중단했다.',
    );
    expect(both.rows[0].action).toBe('투여중지');

    const targetOnly = applyRecordedDrugActionGuardrail(
      [row('가상약', '투여중지')],
      '가상약을 중단한 후 비교약을 유지했다.',
    );
    expect(targetOnly.rows[0].action).toBe('투여중지');
  });

  test('향후 계획·조건부 중단은 실제 조치로 확정하지 않는다', () => {
    for (const source of [
      '가상약 복용 후 발진이 발생하면 중단할 계획이다.',
      '가상약은 발진 시 중단할 예정이다.',
      '가상약 중단을 고려 중이다.',
      '가상약을 중단할 수 있다.',
      '가상약 중단이 필요하면 시행한다.',
    ]) {
      const result = applyRecordedDrugActionGuardrail([row('가상약', '투여중지')], source);
      expect(result.rows[0].action, source).toBe('');
      expect(result.warnings.length, source).toBeGreaterThan(0);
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
