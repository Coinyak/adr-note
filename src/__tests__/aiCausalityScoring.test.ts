import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import {
  KOR_ALLOWED_SCORES,
  NARANJO_ALLOWED_SCORES,
  OFF_SCALE_MARK,
  hasChecklistSelfContradiction,
  sanitizeAndScoreAiChecklist,
} from '../domain/causalityScoring';
import { computeKorGrade, formatKorSummary } from '../domain/causalityRules';
import { deriveClinicalFacts } from '../domain/evalChecklist';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import { KorItemList, PairChecklistLists, PairEvalGrid } from '../components/PairEvalDetail';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type {
  AdrCase,
  AdrRow,
  CausalityChecklistItem,
  ConcomRow,
  PairEval,
  SuspectRow,
} from '../types/adr';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';

afterEach(() => cleanup());

function adrRow(over: Partial<AdrRow>): AdrRow {
  return {
    term: '', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '', ...over,
  };
}

function suspectRow(over: Partial<SuspectRow>): SuspectRow {
  return {
    drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '',
    indication: '', meddraCode: '', action: '', rechallenge: '', lot: '', ...over,
  };
}

function concomRow(over: Partial<ConcomRow>): ConcomRow {
  return {
    drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '',
    indication: '', meddraCode: '', action: '', note: '', ...over,
  };
}

function korChecklist(overrides: Record<number, Partial<CausalityChecklistItem>> = {}): CausalityChecklistItem[] {
  const base: CausalityChecklistItem[] = [
    { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '투여 후 발현' },
    { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '중단 후 호전' },
    { label: '3. 이상사례 과거력', state: 'na', score: 0, note: '과거력 정보 없음' },
    { label: '4. 병용약물', state: 'ok', score: 2, note: '병용약 단독 설명 불가' },
    { label: '5. 비약물요인', state: 'na', score: 0, note: '대체 원인 배제 불완전' },
    { label: '6. 약물에 대해 알려진 정보', state: 'ok', score: 3, note: '허가사항에 반영' },
    { label: '7. 재투약', state: 'na', score: 0, note: '재투여 미시행' },
    { label: '8. 특이적인 검사', state: 'na', score: 0, note: '특이 검사 미시행' },
  ];
  return base.map((item, idx) => ({ ...item, ...overrides[idx + 1] }));
}

function naranjoChecklist(overrides: Record<number, Partial<CausalityChecklistItem>> = {}): CausalityChecklistItem[] {
  const base: CausalityChecklistItem[] = [
    { label: '1. 기존 보고 여부', state: 'ok', score: 1, note: '기존 보고 있음' },
    { label: '2. 의심약 투여 후 발생', state: 'ok', score: 2, note: '투여 후 발생' },
    { label: '3. 중단/길항제 후 호전', state: 'ok', score: 1, note: '중단 후 호전' },
    { label: '4. 재투여 시 재발', state: 'na', score: 0, note: '재투여 미시행' },
    { label: '5. 대체 원인 존재 여부', state: 'ok', score: 2, note: '대체 원인 없음' },
    { label: '6. 위약 투여 시 재발', state: 'na', score: 0, note: '위약 미시행' },
    { label: '7. 혈중 독성 농도', state: 'na', score: 0, note: '측정하지 않음' },
    { label: '8. 용량/속도 반응', state: 'na', score: 0, note: '정보 없음' },
    { label: '9. 과거 유사 반응', state: 'na', score: 0, note: '정보 없음' },
    { label: '10. 객관적 증거', state: 'ok', score: 1, note: '객관적 검사 수치 확인' },
  ];
  return base.map((item, idx) => ({ ...item, ...overrides[idx + 1] }));
}

function factsPayload(over: Partial<ClinicalFactsPayload> = {}): ClinicalFactsPayload {
  return {
    temporalOk: true,
    temporalState: 'plausible_dated',
    dechallengeImproved: true,
    priorExposureAdr: null,
    concomCanExplain: null,
    nonDrugExplain: null,
    labelStatus: 'unknown',
    rechallengeRecurred: null,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: false,
    delayedAfterStop: false,
    firstDoseIrr: false,
    ctcaeGrade: 0,
    saeHospitalization: false,
    saeMedicallyImportant: false,
    ...over,
  };
}

function aiPair(over: Partial<PairEval>): PairEval {
  return {
    id: 'ai_pair_synthetic',
    term: '합성 이상반응',
    drug: '합성약 A',
    who: 'Probable (상당히 확실함)',
    kor: '0점 (Unlikely)',
    naranjo: '0점 (Doubtful)',
    ctcae: 'CTCAE G1 · 비중대',
    sae: '비중대',
    outcome: '회복됨',
    ...over,
  };
}

describe('AI 문항별 체크리스트 배점·안전망', () => {
  test('1차 주입반응 + 병용약 + 재투여 음성 + 회복 단서가 있으면 AI Probable을 강제 하향하지 않는다', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_first_infusion_reaction',
      detail:
        '2026-03-01 합성약 A 첫 정맥 주입 중 발열과 발진이 발생하였다. 항히스타민 투여 후 증상이 회복되었다.',
      adrRows: [adrRow({ term: '주입 반응', startDate: '2026-03-01', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-03-01', action: '알 수 없음', rechallenge: '재투여하지 않음' })],
      concomRows: [concomRow({ drug: '합성약 B', note: '기저 복용약' })],
    };
    const result = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '주입 반응',
        who: 'Probable (상당히 확실함)',
        kor: '0점 (Unlikely)',
        naranjo: '0점 (Doubtful)',
        korItems: korChecklist({ 7: { state: 'no', score: -2, note: '재투여 시 재발 없음(-2)' } }),
        naranjoItems: naranjoChecklist({ 4: { state: 'no', score: -1, note: '재투여 시 재발 없음(-1)' } }),
      }),
    ]);
    expect(result[0].who).toBe('Probable (상당히 확실함)');
    expect(result[0].gradeConflict).toBeUndefined();
    expect(result[0].source).toBe('ai');
    expect(result[0].kor).toBe('9점 (Probable)');
    expect(result[0].kor).not.toBe('0점 (Unlikely)');
    expect(result[0].naranjo).toBe('6점 (Probable)');
    expect(result[0].korItems?.[3]).toMatchObject({ score: 2, note: '병용약 단독 설명 불가' });
    expect(result[0].korItems?.[6]).toMatchObject({ score: -2, state: 'no', note: '재투여 시 재발 없음(-2)' });
  });

  test('다약제 순차 재투여 배제·조절된 기저질환에서 한국형 12점이어도 WHO Probable 임상 조정을 보존한다', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_sequential_exclusion',
      detail:
        '2026-04-01 합성약 A 투여 후 2026-04-02 발진이 발생하였다. 이전에 사용한 합성약 B는 재투여에서 재발하지 않아 배제하였다. 조절된 고혈압은 안정적으로 유지되었다. 합성약 A 중단 후 호전되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-04-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-04-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
    };
    const result = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Probable (상당히 확실함)',
        korItems: korChecklist({ 5: { state: 'ok', score: 1, note: '조절된 기저질환만으로 설명 어려움(+1)' } }),
        naranjoItems: naranjoChecklist(),
      }),
    ]);
    expect(result[0].who).toBe('Probable (상당히 확실함)');
    expect(result[0].who).not.toContain('Certain');
    expect(result[0].kor).toBe('12점 (Certain)');
    expect(result[0].gradeConflict).toBeUndefined();
    const nullAlternative = assessAiCausalityUpgrade('Possible (가능함)', 'Probable (상당히 확실함)', {
      temporalOk: true,
      dechallengeImproved: true,
      concomCanExplain: null,
      nonDrugExplain: null,
      hasRecoveryEvidence: true,
    });
    expect(nullAlternative.blocked).toBe(false);
  });

  test('재투여 양성 또는 특이검사 양성 Certain은 통과하고, 근거 없는 Certain은 하드 차단한다', async () => {
    const facts = {
      temporalOk: true,
      dechallengeImproved: true,
      concomCanExplain: false,
      nonDrugExplain: false,
    };
    expect(assessAiCausalityUpgrade('Probable (상당히 확실함)', 'Certain (확실함)', {
      ...facts, rechallengeRecurred: true,
    }).blocked).toBe(false);
    expect(assessAiCausalityUpgrade('Probable (상당히 확실함)', 'Certain (확실함)', {
      ...facts, specificTestPositive: true,
    }).blocked).toBe(false);
    for (const [rechallenge, specific] of [[null, null], [false, null], [false, false]] as const) {
      const blocked = assessAiCausalityUpgrade('Probable (상당히 확실함)', 'Certain (확실함)', {
        ...facts, rechallengeRecurred: rechallenge, specificTestPositive: specific,
      });
      expect(blocked.blocked).toBe(true);
      expect(blocked.message).toContain('재투여 양성 또는 결정적 특이검사 미확인');
    }

    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_certain_gate',
      detail: '2026-04-01 합성약 A 투여 후 2026-04-02 발진이 발생했고 투여 중단 후 호전되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-04-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-04-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
    };
    const blockedPair = await buildPairEvalsForCase(c, 'clinical', [aiPair({ term: '발진', who: 'Certain (확실함)' })]);
    expect(blockedPair[0].who).not.toBe('Certain (확실함)');
    expect(blockedPair[0].gradeConflict).toContain('재투여 양성 또는 결정적 특이검사 미확인');

    const positiveCase = {
      ...c,
      suspectRows: [{ ...c.suspectRows[0], rechallenge: '재투여함 - 이상사례 재발' }],
    };
    const passedPair = await buildPairEvalsForCase(positiveCase, 'clinical', [aiPair({ term: '발진', who: 'Certain (확실함)' })]);
    expect(passedPair[0].who).toBe('Certain (확실함)');
    expect(passedPair[0].whoBlocked).toBeUndefined();
    expect(passedPair[0].gradeConflict).toContain('문항 없이 총점만 제시됨');
    expect(passedPair[0].gradeConflict).toBe(passedPair[0].scaleConflict);
  });

  test('시간 역전과 보완 불가 기록 부재를 하드 차단하고 보완 가능한 시간 공백의 AI Possible은 비교로 남긴다', () => {
    const contradictory = assessAiCausalityUpgrade('Unlikely (가능성 적음)', 'Possible (가능함)', {
      temporalOk: false,
      temporalState: 'contradictory',
      dechallengeImproved: null,
      concomCanExplain: null,
      nonDrugExplain: null,
    });
    expect(contradictory.blocked).toBe(true);
    expect(contradictory.message).toContain('시간적 선후관계 모순');
    expect(assessAiCausalityUpgrade('Unlikely (가능성 적음)', 'Unlikely (가능성 적음)', {
      temporalOk: false, temporalState: 'contradictory',
    }).blocked).toBe(false);

    const missing = assessAiCausalityUpgrade('Unassessable (평가불가)', 'Possible (가능함)', {
      temporalOk: null,
      temporalState: 'missing_unverifiable',
      dechallengeImproved: null,
      concomCanExplain: null,
      nonDrugExplain: null,
    });
    expect(missing.blocked).toBe(true);
    expect(missing.message).toContain('시간적 선후관계 미확인');
    expect(assessAiCausalityUpgrade('Unassessable (평가불가)', 'Unassessable (평가불가)', {
      temporalOk: null, temporalState: 'missing_unverifiable',
    }).blocked).toBe(false);

    const contradictionAudit = verifyTier1GuidelineAudit({
      facts: factsPayload({ temporalOk: false, temporalState: 'contradictory' }),
      ruleWho: 'Unlikely (가능성 적음)',
      aiWho: 'Possible (가능함)',
    });
    expect(contradictionAudit.violations.some((item) => item.severity === 'error' && item.message.includes('시간 역전'))).toBe(true);

    const unverifiableAudit = verifyTier1GuidelineAudit({
      facts: factsPayload({ temporalOk: null, temporalState: 'missing_unverifiable', dechallengeImproved: null }),
      ruleWho: 'Unassessable (평가불가)',
      aiWho: 'Possible (가능함)',
    });
    expect(unverifiableAudit.violations.some((item) => item.severity === 'error' && item.message.includes('Unassessable'))).toBe(true);

    const gapAudit = verifyTier1GuidelineAudit({
      facts: factsPayload({ temporalOk: null, temporalState: 'missing_supplementable', dechallengeImproved: null }),
      ruleWho: 'Conditional (평가곤란)',
      aiWho: 'Possible (가능함)',
    });
    expect(gapAudit.violations.filter((item) => item.severity === 'error')).toEqual([]);
    expect(gapAudit.cards).toHaveLength(1);
    expect(gapAudit.warnings.some((item) => item.includes('다릅니다'))).toBe(true);
  });

  test('합성 PK 상호작용은 한국형 4번 +2·Naranjo Q5 +2·WHO Probable을 보존하고 기여 문구 오탐이 없다', async () => {
    const baseDetail =
      '2026-04-01 합성약 A 투여 후 2026-04-02 횡문근융해가 발생하였다. 합성약 B는 CYP3A4 억제제이며 병용약 B의 상호작용 기여 가능성이 검토되었다. 합성약 A 중단 후 호전되었다.';
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_pk_interaction',
      detail: baseDetail,
      adrRows: [adrRow({ term: '횡문근융해', startDate: '2026-04-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-04-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
      concomRows: [concomRow({ drug: '합성약 B', note: 'CYP3A4 억제 상호작용 상대약' })],
    };
    const facts = deriveClinicalFacts(c);
    expect(facts?.concomCanExplain).not.toBe(true);
    expect(facts?.nonDrugExplain).not.toBe(true);
    const result = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '횡문근융해',
        who: 'Probable (상당히 확실함)',
        korItems: korChecklist({ 4: { state: 'ok', score: 2, note: '상호작용으로 설명(+2)' } }),
        naranjoItems: naranjoChecklist({ 5: { state: 'ok', score: 2, note: '대체 원인 없음(+2)' } }),
      }),
    ]);
    expect(result[0].who).toBe('Probable (상당히 확실함)');
    expect(result[0].gradeConflict).toBeUndefined();
    expect(result[0].korItems?.[3]).toMatchObject({ score: 2, note: '상호작용으로 설명(+2)' });
    expect(result[0].naranjoItems?.[4]).toMatchObject({ score: 2, note: '대체 원인 없음(+2)' });

    const implyOnly: AdrCase = {
      ...createBlankCase(),
      id: 'synth_contribution_word_only',
      detail: '2026-04-01 합성약 A 투여 후 발진이 발생하였다. 병용약 B가 기여하였다. 기저질환이 기여하였다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-04-01', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-04-01', action: '투여중지' })],
    };
    expect(deriveClinicalFacts(implyOnly)?.concomCanExplain).toBeNull();
    expect(deriveClinicalFacts(implyOnly)?.nonDrugExplain).toBeNull();
  });

  test('합성 PD 상가 상호작용에서 한국형 4번 +2와 Naranjo Q5 -1의 공식 차이를 보존한다', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_pd_interaction',
      detail:
        '2026-04-01 합성약 A 투여 후 2026-04-02 상부위장관 출혈이 발생하였다. 합성약 B는 혈소판 억제로 출혈 위험을 높이는 약력학적 상가작용 상대약이다. 합성약 A 중단 후 출혈이 호전되었다.',
      adrRows: [adrRow({ term: '상부위장관 출혈', startDate: '2026-04-02', outcome: '회복됨', sae: '중대 (입원/연장)' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-04-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
      concomRows: [concomRow({ drug: '합성약 B', note: '약력학적 상가작용 상대약' })],
    };
    const result = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '상부위장관 출혈',
        sae: '중대 (입원/연장)',
        who: 'Probable (상당히 확실함)',
        korItems: korChecklist({ 4: { state: 'ok', score: 2, note: '병용약 상호작용(+2)' } }),
        naranjoItems: naranjoChecklist({
          5: { state: 'no', score: -1, note: '상대약 단독 출혈 위험(약력학적 상가작용, -1)' },
        }),
      }),
    ]);
    expect(result[0].who).toBe('Probable (상당히 확실함)');
    expect(result[0].gradeConflict).toBeUndefined();
    expect(result[0].korItems?.[3]).toMatchObject({ state: 'ok', score: 2 });
    expect(result[0].kor).toBe(`${formatKorSummary(result[0].korItems || [])}`);
    expect(result[0].naranjoItems?.[4]).toMatchObject({ state: 'no', score: -1 });
    expect(result[0].naranjo).toContain('4점 (Possible)');
    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', result[0].korItems)).toBeNull();
  });

  test('Flash 경량 모델의 비공식 점수·총합 오계산·누락 문항·잠금 문항과 AI 자기모순을 안전망이 바로잡는다', async () => {
    expect(KOR_ALLOWED_SCORES[4]).toEqual([2, 0, -3]);
    expect(KOR_ALLOWED_SCORES[6]).toEqual([3, 2, 0]);
    expect(NARANJO_ALLOWED_SCORES[5]).toEqual([2, 0, -1]);

    const rawKor: CausalityChecklistItem[] = [
      { label: '1. 시간적 선후관계', state: 'ok', score: 5, note: '비공식 점수' },
      { label: '4. 병용약물', state: 'ok', score: -3, note: '부호 모순' },
      { label: '7. 재투약', state: 'no', score: 0, note: '0점 no는 비공식' },
    ];
    const fallback: CausalityChecklistItem[] = [
      { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '중단 후 호전' },
      { label: '3. 이상사례 과거력', state: 'na', score: 0, note: '' },
    ];
    const sanitized = sanitizeAndScoreAiChecklist(rawKor, 'kor', undefined, fallback);
    expect(sanitized?.items).toHaveLength(8);
    expect(sanitized?.items[0]).toMatchObject({ state: 'ok', score: 3, note: `비공식 점수 (${OFF_SCALE_MARK} 5점을 3점으로 바꿈, 확인 필요)` });
    expect(sanitized?.items[1]).toMatchObject({ state: 'ok', score: 3, note: '중단 후 호전' });
    expect(sanitized?.items[3]).toMatchObject({ state: 'no', score: -3, note: '부호 모순' });
    expect(sanitized?.items[4]).toMatchObject({ state: 'na', score: 0 });
    expect(sanitized?.items[6]).toMatchObject({ state: 'na', score: 0, note: '0점 no는 비공식' });
    expect(sanitized?.total).toBe(3);
    expect(sanitized?.summary).toBe('3점 (Possible)');

    const locked = sanitizeAndScoreAiChecklist(
      rawKor,
      'kor',
      [{ label: '2. 감량 또는 중단', state: 'no', score: -2, note: '사용자 잠금', locked: true }],
      fallback,
    );
    expect(locked?.items[1]).toMatchObject({ state: 'no', score: -2, note: '사용자 잠금', locked: true });
    expect(locked?.items[0]).toMatchObject({ score: 3, note: expect.stringContaining('비공식 점수') });
    expect(locked?.total).toBe(-2);
    expect(locked?.summary).toBe('-2점 (Unlikely)');

    const rawNaranjo: CausalityChecklistItem[] = [
      { label: 'Q2. 의심약 투여 후 발생', state: 'ok', score: 5, note: '비공식' },
      { label: '5. 대체 원인 존재 여부', state: 'ok', score: -1, note: '부호 모순' },
    ];
    const naranjo = sanitizeAndScoreAiChecklist(rawNaranjo, 'naranjo');
    expect(naranjo?.items).toHaveLength(10);
    expect(naranjo?.items[1]).toMatchObject({ state: 'ok', score: 2 });
    expect(naranjo?.items[4]).toMatchObject({ state: 'no', score: -1 });
    expect(naranjo?.summary).toBe('1점 (Possible)');

    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', korChecklist({ 4: { state: 'no', score: -3 } }))).toContain('AI 자기모순');
    expect(hasChecklistSelfContradiction('Probable (상당히 확실함)', korChecklist({ 5: { state: 'no', score: -1 } }))).toContain('비약물요인');
    expect(hasChecklistSelfContradiction('Possible (가능함)', korChecklist({ 4: { state: 'no', score: -3 } }))).toBeNull();

    const c: AdrCase = {
      ...createBlankCase(),
      id: 'synth_flash_checklist',
      detail: '2026-05-01 합성약 A 투여 후 2026-05-02 발진이 발생했고 투여 중단 후 호전되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-05-02', outcome: '회복됨', sae: '비중대' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-05-01', action: '투여중지', rechallenge: '재투여하지 않음' })],
    };
    const contradiction = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Probable (상당히 확실함)',
        korItems: korChecklist({ 4: { state: 'no', score: -3, note: '병용약 단독 설명 가능(-3)' } }),
        naranjoItems: naranjoChecklist(),
      }),
    ]);
    expect(contradiction[0].who).not.toBe('Probable (상당히 확실함)');
    expect(contradiction[0].gradeConflict).toContain('AI 자기모순');
    // WHO 상향은 차단하되 유효한 AI 한국어·Naranjo 문항은 남으므로 출처는 ai다.
    expect(contradiction[0].source).toBe('ai');

    const lockedItem: CausalityChecklistItem = {
      label: '2. 감량 또는 중단', state: 'no', score: -2, note: '수동 잠금', locked: true,
    };
    const aiItems = korChecklist({
      1: { state: 'ok', score: 5, note: '비공식 점수' },
      2: { state: 'no', score: -2, note: '수동 잠금', locked: true },
    }).filter((item) => item.label !== '3. 이상사례 과거력');
    const merged = await buildPairEvalsForCase(c, 'clinical', [
      aiPair({
        term: '발진',
        who: 'Probable (상당히 확실함)',
        kor: '99점 (Certain)',
        naranjo: '99점 (Definite)',
        korItems: aiItems,
        naranjoItems: naranjoChecklist({ 2: { state: 'ok', score: 5, note: '비공식' } }),
      }),
    ]);
    expect(merged[0].who).toBe('Probable (상당히 확실함)');
    expect(merged[0].korItems).toHaveLength(8);
    expect(merged[0].korItems?.[0]).toMatchObject({ score: 3, note: `비공식 점수 (${OFF_SCALE_MARK} 5점을 3점으로 바꿈, 확인 필요)` });
    expect(merged[0].korItems?.[1]).toMatchObject(lockedItem);
    expect(merged[0].kor).toBe(formatKorSummary(merged[0].korItems || []));
    expect(merged[0].kor).not.toBe('99점 (Certain)');
    expect(merged[0].kor).toContain(`${computeKorGrade((merged[0].korItems || []).reduce((s, i) => s + i.score, 0))}`);
    expect(merged[0].naranjoItems?.[1]).toMatchObject({ score: 2 });
    expect(merged[0].naranjo).not.toBe('99점 (Definite)');
    expect(merged[0].naranjo).toBe('7점 (Probable)');
  });

  test('PairEvalDetail은 한국형 문항을 접힌 목록으로 보여 주고 AI 추정 반복 경고를 숨기며 검증 카드는 중립 문구를 쓴다', () => {
    const pe: PairEval = {
      id: 'pair_ui',
      term: '합성 발진',
      drug: '합성약 A',
      who: 'Probable (상당히 확실함)',
      kor: '5점 (Possible)',
      naranjo: '5점 (Probable)',
      ctcae: 'CTCAE G1 · 비중대',
      sae: '비중대',
      outcome: '회복됨',
      source: 'ai',
      korItems: [
        { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '투여 후 발현' },
        { label: '4. 병용약물', state: 'ok', score: 2, note: '병용약 단독 설명 불가' },
      ],
      naranjoItems: [{ label: '1. 기존 보고 여부', state: 'ok', score: 1, note: '문헌 보고' }],
    };
    const { container } = render(
      React.createElement('div', null,
        React.createElement(PairEvalGrid, { pe }),
        React.createElement(PairChecklistLists, { pe }),
      ),
    );
    expect(screen.queryByText('AI 추정 · 근거 확인 필요')).toBeNull();
    const korSummary = screen.getByText('한국형 v2.0 문항별 점수 (총 5점)');
    const korDetails = korSummary.closest('details');
    expect(korDetails).not.toBeNull();
    expect(korDetails?.open).toBe(false);
    expect(korSummary.closest('summary')).not.toBeNull();
    expect(screen.getByText('Naranjo 문항별 점수 (총 1점)')).toBeTruthy();
    expect(screen.getByText('병용약 단독 설명 불가')).toBeTruthy();
    expect(container.querySelector('details.pair-kor ul.kor-item-list')).not.toBeNull();

    const unassessableView = render(
      React.createElement(KorItemList, { items: pe.korItems, unassessable: true }),
    );
    expect(unassessableView.getByText('한국형 v2.0 문항별 참고 항목 (정보 부족 · 평가불가)')).toBeTruthy();
    unassessableView.unmount();

    const summary: ReviewVerificationSummary = {
      caseId: 'case_ui',
      source: 'single',
      violations: [],
      comparisonCards: [{
        kind: 'llm_vs_rule',
        scope: 'causality',
        llmGrade: 'Probable (상당히 확실함)',
        ruleGrade: 'Conditional (평가곤란)',
        llmSpans: [],
        missingCriteria: ['시간적 선후관계'],
        whatIf: [],
        actionable: 'choose',
      }],
      questions: [],
      repullHits: [],
      blockedRowKeys: [],
      causalityConflicts: [],
    };
    const summaryCard = render(React.createElement(VerificationSummaryCard, { summary }));
    expect(summaryCard.getByRole('region', { name: '검증 요약' })).toHaveTextContent(
      '평가 관점 참고 · 보수적 규칙 계산 Conditional (평가곤란) · AI 임상 판단 Probable (상당히 확실함)',
    );
    expect(summaryCard.container.textContent).not.toContain('공식 기준(규칙 확정)');
    expect(summaryCard.container.textContent).not.toContain('임상 판단 필요(AI 추정)');
    expect(summaryCard.container.querySelector('.dot-ind')).toHaveClass('green');
  });
});
