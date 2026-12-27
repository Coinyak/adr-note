import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { dropV1BlockedRows } from '../workspace/ai/longEmrPipelineSupport';
import { mergeStepARepairPatch } from '../workspace/ai/stepARepairMerge';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import {
  KOR_CHECKLIST_LABELS,
  NARANJO_CHECKLIST_LABELS,
} from '../domain/causalityScoring';
import {
  deriveClinicalFacts,
  deriveClinicalFactsForPair,
  deriveDechallengeImproved,
  deriveTemporalEvidence,
} from '../domain/temporalFacts';
import {
  combineDateAndClock,
  compareTemporalValues,
  extractAdminClock,
  extractOnsetClock,
} from '../domain/temporalCompare';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';
import { verifyFullTemporalGuard } from '../domain/verification/temporalGuard';
import type { AdrCase, AdrRow, CausalityChecklistItem, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';

const adr = (over: Partial<AdrRow>): AdrRow => ({
  term: '설사', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '비중대', action: '', ...over,
});
const suspect = (over: Partial<SuspectRow>): SuspectRow => ({
  drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
  startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '재투여하지 않음', lot: '', ...over,
});
const checklist = (labels: readonly string[], scores: Record<number, number>): CausalityChecklistItem[] =>
  labels.map((label, index) => {
    const score = scores[index + 1] ?? 0;
    return { label, state: score > 0 ? 'ok' : score < 0 ? 'no' : 'na', score, note: '합성 판단' };
  });
const evalWithAi = async (
  c: AdrCase,
  ai: { who: string; kor: Record<number, number>; naranjo: Record<number, number>; korLocked?: number[] },
): Promise<PairEval> => {
  const korItems = checklist(KOR_CHECKLIST_LABELS, ai.kor).map((item, idx) => (
    ai.korLocked?.includes(idx + 1) ? { ...item, locked: true } : item
  ));
  return (await buildPairEvalsForCase(c, 'clinical', [{
    id: 'ai', term: c.adrRows[0].term, drug: c.suspectRows[0].drug,
    who: ai.who, kor: '미평가', naranjo: '미평가', ctcae: '미평가',
    sae: c.adrRows[0].sae, outcome: c.adrRows[0].outcome,
    korItems, naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, ai.naranjo),
  }]))[0];
};
const altAnswer = (value: 'none' | 'other_drug' | 'disease'): EditQuestionItem => {
  const answerValue = { kind: 'alternative_cause' as const, value };
  return {
    id: `q_alt_${value}`, question: '대체 원인이 있나요?', slot: 'alternative_cause', status: 'answered',
    targetDrug: '합성약 A', targetAdr: '설사', selectedOption: value, answerValue,
    options: [{ label: value, value, structuredValue: answerValue }],
  } as EditQuestionItem;
};

describe('1. 동일 날짜·분리 시각·관찰/처방 시각 시간관계 정밀화', () => {
  test('같은 날 시각이 없거나 동일·모호하면 AI 시간 점수(0/-3/+3)를 덮어쓰지 않고 보류한다', async () => {
    const sameDayNoClock: AdrCase = {
      ...createBlankCase(), id: 'synth_same_day_noclock', isBlank: false,
      detail: '2026-12-01 합성약 A 투여 기록. 2026-12-01 설사 기록.',
      adrRows: [adr({ startDate: '2026-12-01', outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-12-01' })],
    };
    expect(deriveClinicalFacts(sameDayNoClock)?.temporalOk).toBeNull();
    const keptZero = await evalWithAi(sameDayNoClock, { who: 'Possible (가능함)', kor: { 1: 0 }, naranjo: { 2: 0 } });
    const keptNeg = await evalWithAi(sameDayNoClock, { who: 'Unlikely (가능성 적음)', kor: { 1: -3 }, naranjo: { 2: -1 } });
    expect([keptZero.korItems?.[0].score, keptZero.naranjoItems?.[1].score]).toEqual([0, 0]);
    expect([keptNeg.korItems?.[0].score, keptNeg.naranjoItems?.[1].score]).toEqual([-3, -1]);

    // 동일 분·모호·범위·처방/관찰 시각은 겹침(null)으로 보류한다.
    expect(extractAdminClock('14:00 (처방)')).toBe('');
    expect(extractAdminClock('10:00~14:00')).toBe('');
    expect(extractAdminClock('14:00경')).toBe('');
    expect(extractAdminClock('14:00 첫 실제 투여')).toBe('14:00');
    expect(extractOnsetClock('09:00 외래에서 관찰')).toBe('');
    expect(extractOnsetClock('09:00 처방')).toBe('');
    expect(extractOnsetClock('09:00 또는 15:00 발현')).toBe('');
    expect(extractOnsetClock('09:00 발현')).toBe('09:00');
    expect(extractOnsetClock('09:00')).toBe('09:00');
    expect(extractOnsetClock('2026-01-01 09:00 발현', '2026-01-01')).toBe('09:00');
    expect(extractOnsetClock('2026-01-02 09:00 발현', '2026-01-01')).toBe('');
    expect(extractOnsetClock('09:00 발현 아님', '2026-01-01')).toBe('');
    expect(extractOnsetClock('09:00 발현 여부 미확인', '2026-01-01')).toBe('');
    expect(extractOnsetClock('2026-01-01 09:00 발현')).toBe('');
    expect(extractOnsetClock('14:25 (오후)')).toBe('14:25');
    expect(extractOnsetClock('09:00 (오전)')).toBe('09:00');
    expect(extractOnsetClock('09:00 (오후)')).toBe('');
    expect(extractOnsetClock('14:25 (오전)')).toBe('');
    expect(extractOnsetClock('09:00 (발현 아님)')).toBe('');
    expect(combineDateAndClock('2026-12-01 14:00', '09:00', 'admin')).toBe('2026-12-01');
    expect(compareTemporalValues('2026-12-01 14:00', '2026-12-01 14:00').cmp).toBeNull();
    expect(compareTemporalValues('2026-03-01', '2026-03-03').cmp).toBe(-1);
    expect(compareTemporalValues('2026-03-03', '2026-03-01').cmp).toBe(1);

    const observationOnly: AdrCase = {
      ...sameDayNoClock,
      adrRows: [adr({ startDate: '2026-12-01', timeNote: '09:00 외래에서 관찰', outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-12-01', startTime: '14:00' })],
    };
    expect(deriveClinicalFactsForPair(observationOnly, observationOnly.adrRows[0], observationOnly.suspectRows[0]).temporalOk).toBeNull();
    expect(verifyFullTemporalGuard({
      adrRows: observationOnly.adrRows, suspectRows: observationOnly.suspectRows,
    }).violations).toEqual([]);
  });

  test('분리된 startTime 14:00과 timeNote 09:00 역전은 선행 노출·충돌·잠금이 없을 때만 -3/-1로 바로잡는다', async () => {
    const clearReversal: AdrCase = {
      ...createBlankCase(), id: 'synth_same_day_reversal', isBlank: false,
      detail: '2026-12-01 09:00 설사 발생. 2026-12-01 14:00 합성약 A 첫 실제 투여. 이전 복용력 없음.',
      adrRows: [adr({ startDate: '2026-12-01', timeNote: '09:00 발현', outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-12-01', startTime: '14:00' })],
    };
    expect(deriveClinicalFactsForPair(clearReversal, clearReversal.adrRows[0], clearReversal.suspectRows[0]))
      .toMatchObject({ temporalOk: false, temporalState: 'contradictory' });
    const aiNeg = await evalWithAi(clearReversal, { who: 'Unlikely (가능성 적음)', kor: { 1: -3 }, naranjo: { 2: -1 } });
    const aiPos = await evalWithAi(clearReversal, { who: 'Possible (가능함)', kor: { 1: 3 }, naranjo: { 2: 2 } });
    const lockedPos = await evalWithAi(clearReversal, { who: 'Possible (가능함)', kor: { 1: 3 }, naranjo: { 2: 2 }, korLocked: [1] });
    expect([aiNeg.korItems?.[0].score, aiNeg.naranjoItems?.[1].score]).toEqual([-3, -1]);
    expect([aiPos.korItems?.[0].score, aiPos.naranjoItems?.[1].score]).toEqual([-3, -1]);
    expect(lockedPos.korItems?.[0]).toMatchObject({ score: 3, locked: true });

    const withPriorExposure: AdrCase = {
      ...clearReversal,
      detail: '2026-12-01 09:00 설사 발생. 기존 복용하던 합성약 A 14:00 재투여 후 악화.',
    };
    expect(deriveTemporalEvidence(['2026-12-01 14:00'], ['2026-12-01 09:00'], withPriorExposure.detail, false))
      .toMatchObject({ temporalOk: null, temporalState: 'missing_supplementable' });
    const keptOnPrior = await evalWithAi(withPriorExposure, { who: 'Possible (가능함)', kor: { 1: 3 }, naranjo: { 2: 2 } });
    expect([keptOnPrior.korItems?.[0].score, keptOnPrior.naranjoItems?.[1].score]).toEqual([3, 2]);
  });

  test.each([
    '2026-01-02 09:00 발현',
    '09:00 발현 아님',
    '09:00 발현 여부 미확인',
  ])('같은 날 timeNote="%s"는 시각 역전으로 결합하지 않고 AI 점수·V2를 보호한다', async (timeNote) => {
    const c: AdrCase = {
      ...createBlankCase(), id: 'synth_invalid_timenote', isBlank: false,
      detail: '2026-01-01 합성약 A 투여 기록. 설사 기록.',
      adrRows: [adr({ startDate: '2026-01-01', timeNote, outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-01-01', startTime: '14:00' })],
    };
    expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).temporalOk).toBeNull();
    expect(verifyFullTemporalGuard({ adrRows: c.adrRows, suspectRows: c.suspectRows }).violations).toEqual([]);
    const kept = await evalWithAi(c, { who: 'Possible (가능함)', kor: { 1: 3 }, naranjo: { 2: 2 } });
    expect([kept.korItems?.[0].score, kept.naranjoItems?.[1].score]).toEqual([3, 2]);
  });

  test('같은 날 명확한 단독/동일날짜 시각과 실제 투여 14:00 역전은 -3/-1로 바로잡는다', async () => {
    for (const timeNote of ['09:00', '09:00 발현', '2026-01-01 09:00 발현']) {
      const c: AdrCase = {
        ...createBlankCase(), id: 'synth_valid_same_day_clock', isBlank: false,
        detail: '2026-01-01 합성약 A 첫 실제 투여 14:00. 설사 발현.',
        adrRows: [adr({ startDate: '2026-01-01', timeNote, outcome: '모름' })],
        suspectRows: [suspect({ startDate: '2026-01-01', startTime: '14:00' })],
      };
      const fixed = await evalWithAi(c, { who: 'Possible (가능함)', kor: { 1: 3 }, naranjo: { 2: 2 } });
      expect([fixed.korItems?.[0].score, fixed.naranjoItems?.[1].score], timeNote).toEqual([-3, -1]);
    }
  });
});

describe('2. 서술 기반 대체원인 추측 비덮어쓰기', () => {
  test.each([
    '다른 원인은 언급 없음.',
    '다른 원인 없음은 확인하지 못함.',
    '다른 원인 없음.',
    '감염 배제 위해 검사 예정.',
    '감염 배제 위해 배양검사 시행함.',
  ])('"%s" 문구만으로 AI 한국형 4·5번 0점과 Naranjo 5번 0점을 덮어쓰지 않는다', async (sentence) => {
    const c: AdrCase = {
      ...createBlankCase(), id: 'synth_alt_preserve', isBlank: false,
      detail: `2026-12-01 합성약 A 투여 후 2026-12-02 설사 발생. ${sentence}`,
      adrRows: [adr({ startDate: '2026-12-02', outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-12-01' })],
    };
    if (sentence !== '다른 원인 없음.') {
      expect(deriveClinicalFacts(c)?.nonDrugExplain).toBeNull();
      expect(deriveClinicalFacts(c)?.concomCanExplain).toBeNull();
    }
    const pair = await evalWithAi(c, { who: 'Possible (가능함)', kor: { 1: 3, 4: 0, 5: 0 }, naranjo: { 2: 2, 5: 0 } });
    expect([pair.korItems?.[3].score, pair.korItems?.[4].score, pair.naranjoItems?.[4].score]).toEqual([0, 0, 0]);
  });

  test('평가자가 직접 답한 대체원인 답변과 수동 잠금은 AI 점수보다 우선한다', async () => {
    const base: AdrCase = {
      ...createBlankCase(), id: 'synth_alt_answer', isBlank: false,
      detail: '2026-12-01 합성약 A 투여 후 2026-12-02 설사 발생. 다른 원인은 언급 없음.',
      adrRows: [adr({ startDate: '2026-12-02', outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-12-01' })],
    };
    const noneAnswered = await evalWithAi(
      { ...base, editQuestionItems: [altAnswer('none')] },
      { who: 'Possible (가능함)', kor: { 1: 3, 4: 0, 5: 0 }, naranjo: { 2: 2, 5: 0 } },
    );
    expect([noneAnswered.korItems?.[3].score, noneAnswered.korItems?.[4].score, noneAnswered.naranjoItems?.[4].score]).toEqual([2, 1, 2]);
    const diseaseAnswered = await evalWithAi(
      { ...base, editQuestionItems: [altAnswer('disease')] },
      { who: 'Probable (상당히 확실함)', kor: { 1: 3, 4: 2, 5: 1 }, naranjo: { 2: 2, 5: 2 } },
    );
    expect([diseaseAnswered.korItems?.[3].score, diseaseAnswered.korItems?.[4].score, diseaseAnswered.naranjoItems?.[4].score]).toEqual([2, -1, -1]);
    const locked = await evalWithAi(
      { ...base, editQuestionItems: [altAnswer('disease')] },
      { who: 'Possible (가능함)', kor: { 1: 3, 4: 0, 5: 0 }, naranjo: { 2: 2, 5: 0 }, korLocked: [5] },
    );
    expect(locked.korItems?.[4]).toMatchObject({ score: 0, locked: true });
  });
});

describe('3. 완전회복 여부와 중단 후 임상적 호전 분리', () => {
  test('deriveDechallengeImproved는 추정·기록없음·중단전소실을 true로 보지 않고 명시적 소실·감소를 구분한다', () => {
    expect(deriveDechallengeImproved(true, '회복됨', '중단 후 설사 호전이 추정됨')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복됨', '호전 기록 없음')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복됨', '설사 소실 다음 날 약제 중단')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복되지 않음', '중단 후 설사 횟수 감소')).toBe(true);
    expect(deriveDechallengeImproved(true, '회복되지 않음', '중단 후에도 설사 지속(개선 근거 없음)')).toBe(false);
    expect(deriveDechallengeImproved(true, '', '중단 후 설사 소실')).toBe(true);
    expect(deriveDechallengeImproved(true, '', '중단 후 설사 호전 여부 미상')).toBeNull();
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 소실')).toBe(true);
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 호전 없음')).toBe(false);
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 호전 추정')).toBeNull();
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 미호전', '설사')).toBe(false);
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 미회복', '설사')).toBeNull();
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 호전 없이 지속', '설사')).toBe(false);
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 설사 횟수 감소, 미회복', '설사')).toBe(true);
    expect(deriveDechallengeImproved(true, '', '중단 후 호전', '설사')).toBe(true);
    expect(deriveDechallengeImproved(true, '', '중단 후 증상 호전', '설사')).toBe(true);
    expect(deriveDechallengeImproved(true, '', '중단 후 호전 없음', '설사')).toBe(false);
    expect(deriveDechallengeImproved(true, '', '중단 후 호전 여부 미상', '설사')).toBeNull();
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 발열 지속. 설사는 언급 없음.', '설사')).toBeNull();
    expect(deriveDechallengeImproved(true, '', '의심약 중단 후 발열 소실. 설사 지속.', '설사')).toBeNull();
  });

  test('다른 증상의 중단 후 경과(발열 지속/소실)는 설사 쌍의 AI 점수와 WHO Probable을 훼손하지 않는다', async () => {
    for (const detail of [
      '의심약 중단 후 발열 지속. 설사는 언급 없음.',
      '의심약 중단 후 발열 소실. 설사 지속.',
    ]) {
      const c: AdrCase = {
        ...createBlankCase(), id: 'synth_other_symptom_dechallenge', isBlank: false,
        detail,
        adrRows: [adr({ startDate: '2026-12-02', outcome: '' })],
        suspectRows: [suspect({ startDate: '2026-12-01', action: '투여중지' })],
      };
      expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).dechallengeImproved, detail).toBeNull();
      const pair = await evalWithAi(c, { who: 'Probable (상당히 확실함)', kor: { 1: 3, 2: 3 }, naranjo: { 2: 2, 3: 1 } });
      expect([pair.korItems?.[1].score, pair.naranjoItems?.[2].score, pair.who], detail).toEqual([3, 1, 'Probable (상당히 확실함)']);
    }
  });

  test('행위 부정과 경과 절 분리, 기간 수식·횟수 감소·호전 추정을 전체 경로에서 확인한다', async () => {
    const noActionCase = (detail: string): AdrCase => ({
      ...createBlankCase(), id: 'synth_stop_scope', isBlank: false, detail,
      adrRows: [adr({ startDate: '2026-12-02', outcome: '' })],
      suspectRows: [suspect({ startDate: '2026-12-01', action: '' })],
    });
    expect(deriveClinicalFactsForPair(noActionCase('의심약 중단 후 설사 호전 없이 지속'), noActionCase('').adrRows[0], noActionCase('').suspectRows[0]).dechallengeImproved).toBe(false);
    expect(deriveClinicalFactsForPair(noActionCase('의심약 중단 후 처치 없이 호전'), noActionCase('').adrRows[0], noActionCase('').suspectRows[0]).dechallengeImproved).toBe(true);
    expect(deriveClinicalFactsForPair(noActionCase('중단 없이 설사 호전'), noActionCase('').adrRows[0], noActionCase('').suspectRows[0]).dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(noActionCase('합성약 A 중단하지 않음'), noActionCase('').adrRows[0], noActionCase('').suspectRows[0]).dechallengeImproved).toBeNull();

    for (const detail of ['의심약 중단 후 2일 뒤 횟수 감소', '의심약 중단 후 횟수 감소']) {
      const c: AdrCase = {
        ...createBlankCase(), id: 'synth_lag_freq_decrease', isBlank: false, detail,
        adrRows: [adr({ startDate: '2026-12-02', outcome: '회복되지 않음' })],
        suspectRows: [suspect({ startDate: '2026-12-01', action: '투여중지' })],
      };
      expect(deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]).dechallengeImproved, detail).toBe(true);
      const pair = await evalWithAi(c, { who: 'Probable (상당히 확실함)', kor: { 1: 3, 2: 3 }, naranjo: { 2: 2, 3: 1 } });
      expect([pair.korItems?.[1].score, pair.naranjoItems?.[2].score, pair.who], detail).toEqual([3, 1, 'Probable (상당히 확실함)']);
    }

    const hedgedCase: AdrCase = {
      ...createBlankCase(), id: 'synth_lag_hedged', isBlank: false,
      detail: '중단 후 2일 뒤 호전 추정',
      adrRows: [adr({ startDate: '2026-12-02', outcome: '회복됨' })],
      suspectRows: [suspect({ startDate: '2026-12-01', action: '투여중지' })],
    };
    expect(deriveClinicalFactsForPair(hedgedCase, hedgedCase.adrRows[0], hedgedCase.suspectRows[0]).dechallengeImproved).toBeNull();
  });

  test('복수 ADR에서 일반·생략 주어 경과절은 양쪽 모두 null로 AI를 보존하고 명시 대상·타행 outcome은 유지한다', async () => {
    const multiCase = (detail: string, outcomes: [string, string] = ['', '']): AdrCase => ({
      ...createBlankCase(), id: 'synth_multi_adr_dechallenge', isBlank: false, detail,
      adrRows: [
        adr({ term: '설사', startDate: '2026-12-02', outcome: outcomes[0] }),
        adr({ term: '발진', startDate: '2026-12-02', outcome: outcomes[1] }),
      ],
      suspectRows: [suspect({ startDate: '2026-12-01', action: '투여중지' })],
    });
    const evalMulti = async (c: AdrCase) => buildPairEvalsForCase(c, 'clinical', c.adrRows.map((row, idx) => ({
      id: `ai_${idx}`, term: row.term, drug: c.suspectRows[0].drug,
      who: 'Probable (상당히 확실함)', kor: '미평가', naranjo: '미평가', ctcae: '미평가',
      sae: row.sae, outcome: row.outcome,
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
    })));

    for (const detail of ['의심약 중단 후 2일 뒤 횟수 감소', '의심약 중단 후 증상 지속']) {
      const c = multiCase(detail);
      expect(c.adrRows.map((row) => deriveClinicalFactsForPair(c, row, c.suspectRows[0]).dechallengeImproved), detail).toEqual([null, null]);
      expect(deriveClinicalFacts(c)?.dechallengeImproved, detail).toBeNull();
      const pairs = await evalMulti(c);
      expect(pairs.map((p) => [p.term, p.korItems?.[1].score, p.naranjoItems?.[2].score, p.who]), detail).toEqual([
        ['설사', 3, 1, 'Probable (상당히 확실함)'],
        ['발진', 3, 1, 'Probable (상당히 확실함)'],
      ]);
    }
    const onlyDiarrhea = multiCase('중단 후 설사 지속');
    expect(onlyDiarrhea.adrRows.map((row) => deriveClinicalFactsForPair(onlyDiarrhea, row, onlyDiarrhea.suspectRows[0]).dechallengeImproved)).toEqual([false, null]);
    const onlyRash = multiCase('중단 후 발진 소실');
    expect(onlyRash.adrRows.map((row) => deriveClinicalFactsForPair(onlyRash, row, onlyRash.suspectRows[0]).dechallengeImproved)).toEqual([null, true]);
    const withOwnOutcome = multiCase('중단 후 설사 지속', ['', '회복됨']);
    expect(withOwnOutcome.adrRows.map((row) => deriveClinicalFactsForPair(withOwnOutcome, row, withOwnOutcome.suspectRows[0]).dechallengeImproved)).toEqual([false, true]);
    const ambiguousWithOutcome = multiCase('의심약 중단 후 증상 지속', ['회복되지 않음', '회복됨']);
    expect(ambiguousWithOutcome.adrRows.map((row) => deriveClinicalFactsForPair(ambiguousWithOutcome, row, ambiguousWithOutcome.suspectRows[0]).dechallengeImproved)).toEqual([null, null]);
  });

  test('중단 후 설사 횟수 감소 + 회복되지 않음에서는 AI +3과 WHO Probable을 유지하고, 지속 + 미회복에서는 -2와 차단을 적용한다', async () => {
    const partialImproved: AdrCase = {
      ...createBlankCase(), id: 'synth_partial_dechallenge', isBlank: false,
      detail: '2026-12-01 합성약 A 투여 후 2026-12-02 설사 발생. 중단 후 설사 횟수 감소, 완전 회복은 되지 않음.',
      adrRows: [adr({ startDate: '2026-12-02', outcome: '회복되지 않음' })],
      suspectRows: [suspect({ startDate: '2026-12-01' })],
    };
    const kept = await evalWithAi(partialImproved, { who: 'Probable (상당히 확실함)', kor: { 1: 3, 2: 3 }, naranjo: { 2: 2, 3: 1 } });
    expect(kept.korItems?.[1].score).toBe(3);
    expect(kept.naranjoItems?.[2].score).toBe(1);
    expect(kept.who).toBe('Probable (상당히 확실함)');
    expect(kept.whoBlocked).toBeUndefined();

    const persistent: AdrCase = {
      ...createBlankCase(), id: 'synth_persist_dechallenge', isBlank: false,
      detail: '2026-12-01 합성약 A 투여 후 2026-12-02 설사 발생. 중단 후에도 설사 지속(개선 근거 없음).',
      adrRows: [adr({ startDate: '2026-12-02', outcome: '회복되지 않음' })],
      suspectRows: [suspect({ startDate: '2026-12-01' })],
    };
    const unblocked = await evalWithAi(persistent, { who: 'Probable (상당히 확실함)', kor: { 1: 3, 2: 3 }, naranjo: { 2: 2, 3: 1 } });
    expect(unblocked.korItems?.[1].score).toBe(3);
    expect(unblocked.naranjoItems?.[2].score).toBe(1);
    expect(unblocked.whoBlocked).toBeUndefined();
    expect(unblocked.who).toBe('Probable (상당히 확실함)');
    expect(unblocked.gradeConflict).toContain('표 결과(미회복)와 AI 호전 점수 충돌');

    const persistentNo: AdrCase = {
      ...persistent,
      editQuestionItems: [{
        id: 'q_no', question: '중단 후 호전?', slot: 'dechallenge', status: 'answered',
        targetDrug: '합성약 A', targetAdr: '설사', selectedOption: '아니오',
        answerValue: { kind: 'dechallenge', value: 'no' },
        options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
      }],
    };
    const blocked = await evalWithAi(persistentNo, { who: 'Probable (상당히 확실함)', kor: { 1: 3, 2: 3 }, naranjo: { 2: 2, 3: 1 } });
    expect(blocked.korItems?.[1].score).toBe(-2);
    expect(blocked.naranjoItems?.[2].score).toBe(0);
    expect(blocked.whoBlocked).toBe(true);
    expect(blocked.who).toBe('Possible (가능함)');
  });
});

describe('4. 공통 스팬 내 미등록 이명 행별 인용 용량 교차 대조', () => {
  test('한 스팬 안 두 별개 약물의 행별 인용과 미등록 이명 용량이 서로 바뀌면 무경고 통과하지 않고 약을 유지한 채 확인 표시한다', () => {
    const rawText = 'AlphaAlias 50mg PO\nBetaAlias 25mg PO';
    const spans = [{ spanId: 'S0001', rawExcerpt: rawText }];
    const rows = [
      { drug: '신규약甲', dose: '25mg', evidenceSpans: [{ spanId: 'S0001', quote: 'AlphaAlias 50mg PO' }] },
      { drug: '신규약乙', dose: '50mg', evidenceSpans: [{ spanId: 'S0001', quote: 'BetaAlias 25mg PO' }] },
    ];
    const swapped = verifyNumericFormulationGuard({ rawText, spans, suspectRows: rows as never });
    const warnings = swapped.violations.filter((v) => v.code === 'V3' && v.details?.dosageKind === 'ambiguous_attribution');
    expect(warnings.some((v) => v.rowKey === '신규약甲' && v.details?.value === '25mg')).toBe(true);
    expect(warnings.some((v) => v.rowKey === '신규약乙' && v.details?.value === '50mg')).toBe(true);

    const quarantined = quarantineStructuredRows({ suspectRows: rows }, swapped.violations);
    expect(quarantined.rows.suspectRows.map((row) => [row.drug, row.dose])).toEqual([
      ['신규약甲', '25mg'],
      ['신규약乙', '50mg'],
    ]);
  });

  test('정상 이명·환산·분할·함량 포함명 20U inj·동일 용량·농도·검사 IU/U는 무경고로 통과하고 10배는 차단한다', () => {
    const rawText = [
      '가상론 20U IM',
      'Example 20U inj',
      'DrugA 500mg 1/2 tab',
      'DrugB 10mg PO',
      'DrugC 10mg PO',
      'Ciprobay 400mg/200ml',
      'AST 50 U/L',
    ].join('\n');
    const spans = [{ spanId: 'S0001', rawExcerpt: rawText }];
    const valid = verifyNumericFormulationGuard({
      rawText,
      spans,
      suspectRows: [
        { drug: 'Fictolon', dose: '20U', evidenceSpans: [{ spanId: 'S0001', quote: '가상론 20U IM' }] },
        { drug: 'Example 20U inj', dose: '20U', evidenceSpans: [{ spanId: 'S0001', quote: 'Example 20U inj' }] },
        { drug: 'AliasA', dose: '0.5g', doseNote: '분할 250mg', evidenceSpans: [{ spanId: 'S0001', quote: 'DrugA 500mg 1/2 tab' }] },
        { drug: 'AliasB', dose: '10mg', evidenceSpans: [{ spanId: 'S0001', quote: 'DrugB 10mg PO' }] },
        { drug: 'AliasC', dose: '10mg', evidenceSpans: [{ spanId: 'S0001', quote: 'DrugC 10mg PO' }] },
        { drug: 'Ciprobay', dose: '400mg/200ml', evidenceSpans: [{ spanId: 'S0001', quote: 'Ciprobay 400mg/200ml' }] },
      ] as never,
    });
    expect(valid.violations.filter((v) => v.code === 'V3')).toEqual([]);

    const tenX = verifyNumericFormulationGuard({
      rawText: 'Example 20U inj',
      spans: [{ spanId: 'S0001', rawExcerpt: 'Example 20U inj' }],
      suspectRows: [
        { drug: 'Example 20U inj', dose: '200U', evidenceSpans: [{ spanId: 'S0001', quote: 'Example 20U inj' }] },
      ] as never,
    });
    expect(tenX.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '200iu')).toBe(true);

    // 한 문장 안에 복수 약이 섞인 인용은 중복 경고 억제 대상이 아니다.
    const multiDrugQuote = verifyNumericFormulationGuard({
      rawText: 'AlphaAlias 50mg PO, BetaAlias 25mg PO',
      spans: [{ spanId: 'S0001', rawExcerpt: 'AlphaAlias 50mg PO, BetaAlias 25mg PO' }],
      suspectRows: [
        { drug: '신규약甲', dose: '50mg', evidenceSpans: [{ spanId: 'S0001', quote: 'AlphaAlias 50mg PO, BetaAlias 25mg PO' }] },
        { drug: '신규약乙', dose: '25mg', evidenceSpans: [{ spanId: 'S0001', quote: 'AlphaAlias 50mg PO, BetaAlias 25mg PO' }] },
      ] as never,
    });
    expect(multiDrugQuote.violations.some((v) => v.code === 'V3' && v.details?.dosageKind === 'ambiguous_attribution')).toBe(true);

    // 날짜 없는 자정 교차(23:30 → 00:30)는 같은 날 선후관계로 확정하지 않는다.
    const midnight: AdrCase = {
      ...createBlankCase(), id: 'synth_midnight_no_date', isBlank: false,
      detail: '23:30 합성약 A 투여, 00:30 설사 발현.',
      adrRows: [adr({ startDate: '2026-12-01', outcome: '모름' })],
      suspectRows: [suspect({ startDate: '2026-12-01' })],
    };
    expect(deriveClinicalFactsForPair(midnight, midnight.adrRows[0], midnight.suspectRows[0]).temporalOk).toBeNull();
  });
});

describe('5. V1 동명 복수행 식별·멱등 삭제·syncPairEvals 정합성', () => {
  test('같은 스팬의 동명 정상행과 오류행, 동명 병용약, 인용 누락 행을 오삭제하지 않고 멱등성을 유지한다', async () => {
    const rawText = '합성약 A 50mg 투여 후 발진 발생. 합성약 B 10mg 병용.';
    const spans = [{ spanId: 'S0001', sourceId: 'src', caseId: 'c1', seq: 0, nodeLevel: 2, docType: 'note', sectionKind: 'note', charStart: 0, charEnd: rawText.length, lineStart: 1, lineEnd: 1, rawExcerpt: rawText }];
    const rows = {
      adrRows: [adr({ term: '발진', startDate: '2026-12-02', outcome: '회복됨', evidenceSpans: [{ spanId: 'S0001', quote: '발진 발생' }] })],
      suspectRows: [
        suspect({ drug: '합성약 A', doseNote: '50mg', startDate: '2026-12-01', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 50mg' }] }),
        suspect({ drug: '합성약 A', doseNote: '300mg', startDate: '2026-12-01', evidenceSpans: [{ spanId: 'S0001', quote: '허구 300mg' }] }),
        suspect({ drug: '합성약 A', doseNote: '', startDate: '2026-12-01', evidenceSpans: [] }),
        suspect({ drug: '합성약 B', doseNote: '10mg', startDate: '2026-12-01', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 B 10mg' }] }),
      ],
      concomRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '50mg', freq: '', interval: '',
        startDate: '2026-12-01', endDate: '', indication: '', meddraCode: '', action: '', note: '',
        evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 50mg' }],
      }],
      pairEvals: [{ term: '발진', drug: '합성약 A' }, { term: '발진', drug: '합성약 B' }],
    };
    const v1 = verifySpanConTextGuard({ ...rows, spans, citationsRequired: true });
    const errors = v1.violations.filter((v) => v.severity === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].details).toMatchObject({ kind: 'suspect', rowIndex: 1, rowKey: '합성약 A', quote: '허구 300mg' });

    // 비표적 정상 행(sus_0) 삭제 요청은 거절되고 표적 오류 행(sus_1)만 삭제 허용된다.
    expect(mergeStepARepairPatch({
      initialRows: rows, rawParsed: { suspectRows: [{ _rowId: 'sus_0', delete: true }] }, violations: errors, spans,
    })).toBeNull();
    const deletedOne = mergeStepARepairPatch({
      initialRows: rows, rawParsed: { suspectRows: [{ _rowId: 'sus_1', delete: true }] }, violations: errors, spans,
    });
    expect(deletedOne?.suspectRows.map((r) => r.doseNote)).toEqual(['50mg', '', '10mg']);
    expect(deletedOne?.concomRows).toHaveLength(1);
    expect(deletedOne?.pairEvals).toEqual([{ term: '발진', drug: '합성약 A' }, { term: '발진', drug: '합성약 B' }]);

    // 1차 삭제 후 인덱스가 당겨진 배열에 재실행해도(멱등) 합성약 B 정상행이나 인용 누락 행을 삭제하지 않는다.
    const once = dropV1BlockedRows(rows, errors);
    const twice = dropV1BlockedRows(once, errors);
    expect(once.suspectRows.map((r) => [r.drug, r.doseNote])).toEqual([['합성약 A', '50mg'], ['합성약 A', ''], ['합성약 B', '10mg']]);
    expect(twice.suspectRows).toEqual(once.suspectRows);
    expect(once.concomRows).toHaveLength(1);

    // 모호한 레거시 V1(rowIndex·quote·rowSignature 없음)은 동명 복수 행 전체를 지우지 않는다.
    const ambiguous = dropV1BlockedRows(rows, [{ code: 'V1', severity: 'error', message: '모호', rowKey: '합성약 A', spanId: 'S0001' }]);
    expect(ambiguous.suspectRows).toHaveLength(4);
    expect(mergeStepARepairPatch({
      initialRows: rows,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', delete: true }] },
      violations: [{ code: 'V1', severity: 'error', message: '모호', rowKey: '합성약 A', spanId: 'S0001' }],
      spans,
    })).toBeNull();

    // 장문 파이프라인 + buildParsedReview 2차 실행에서도 정상 동명행과 뒤행(B)을 보존하고 오류행만 제거한다.
    const out = await runLongEmrPipeline({
      rawEmr: rawText, caseId: 'c_v1_dup', reportConfig: DEFAULT_REPORT_CONFIG,
      spans, annotations: [], skipLiterature: true, enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') return JSON.stringify(rows);
        if (stage === 'repair') return JSON.stringify({ suspectRows: [{ _rowId: 'sus_1', delete: true }] });
        return JSON.stringify({ opinion: '합성약 A 50mg과 합성약 B 확인.' });
      },
    });
    expect(out.rows.suspectRows.map((r) => [r.drug, r.doseNote])).toEqual([['합성약 A', '50mg'], ['합성약 A', ''], ['합성약 B', '10mg']]);
    const parsed = buildParsedReview(out);
    expect(parsed?.data.suspectRows?.map((r) => [r.drug, r.doseNote])).toEqual([['합성약 A', '50mg'], ['합성약 A', ''], ['합성약 B', '10mg']]);
  });

  test('syncPairEvals는 동명 병용약·다회차 생존 쌍을 보존하고 마지막 행 삭제와 연쇄 치환을 정확히 처리한다', () => {
    const rawText = '합성약 A 50mg. 합성약 B 10mg.';
    const spans = [{ spanId: 'S0001', sourceId: 'src', caseId: 'c2', seq: 0, nodeLevel: 2, docType: 'note', sectionKind: 'note', charStart: 0, charEnd: rawText.length, lineStart: 1, lineEnd: 1, rawExcerpt: rawText }];
    const initial = {
      adrRows: [adr({ term: '발진', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A' }] })],
      suspectRows: [
        suspect({ drug: '합성약 A', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A' }] }),
        suspect({ drug: '합성약 B', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 B' }] }),
      ],
      concomRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '', note: '',
        evidenceSpans: [{ spanId: 'S0001', quote: '허구' }],
      }],
      pairEvals: [{ term: '발진', drug: '합성약 A' }, { term: '발진', drug: '합성약 B' }],
    };
    const concomDel = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { concomRows: [{ _rowId: 'con_0', delete: true }] },
      violations: [{ code: 'V1', severity: 'error', message: '병용 오류', rowKey: '합성약 A', spanId: 'S0001', details: { kind: 'concom', rowIndex: 0, rowKey: '합성약 A' } }],
      spans,
    });
    expect(concomDel?.concomRows).toEqual([]);
    expect(concomDel?.pairEvals).toEqual([{ term: '발진', drug: '합성약 A' }, { term: '발진', drug: '합성약 B' }]);

    // 마지막 의심약 행 삭제 시에만 해당 쌍 정리.
    const lastSusDel = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', delete: true }] },
      violations: [{ code: 'V1', severity: 'error', message: '의심 오류', rowKey: '합성약 A', spanId: 'S0001', details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A' } }],
      spans,
    });
    expect(lastSusDel?.pairEvals).toEqual([{ term: '발진', drug: '합성약 B' }]);

    // 단일 패스 개명: A→B, B→C에서 A가 C로 연쇄 치환되지 않는다.
    const chained = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', drug: '합성약 B' }, { _rowId: 'sus_1', drug: '합성약 C' }] },
      violations: [
        { code: 'V1', severity: 'error', message: '오류', rowKey: '합성약 A', details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A' } },
        { code: 'V1', severity: 'error', message: '오류', rowKey: '합성약 B', details: { kind: 'suspect', rowIndex: 1, rowKey: '합성약 B' } },
      ],
      spans,
    });
    expect(chained?.pairEvals).toEqual([{ term: '발진', drug: '합성약 B' }, { term: '발진', drug: '합성약 C' }]);

    // 같은 수리에서 A 삭제 + B→A 개명 시 새 A 쌍을 보존한다.
    const delAndRename = mergeStepARepairPatch({
      initialRows: initial,
      rawParsed: { suspectRows: [{ _rowId: 'sus_0', delete: true }, { _rowId: 'sus_1', drug: '합성약 A' }] },
      violations: [
        { code: 'V1', severity: 'error', message: '오류', rowKey: '합성약 A', details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A' } },
        { code: 'V1', severity: 'error', message: '오류', rowKey: '합성약 B', details: { kind: 'suspect', rowIndex: 1, rowKey: '합성약 B' } },
      ],
      spans,
    });
    expect(delAndRename?.pairEvals).toEqual([{ term: '발진', drug: '합성약 A' }]);
  });
});
