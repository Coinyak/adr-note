import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { computeWhoGrade } from '../domain/causalityRules';
import {
  CAUSALITY_SCALE_GUIDANCE_RULE,
  sanitizeAndScoreAiChecklist,
} from '../domain/causalityScoring';
import { deriveClinicalFacts } from '../domain/evalChecklist';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import type { AdrCase, SuspectRow } from '../types/adr';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import { sanitizeClinicalDetail } from '../utils/detailDistill';

function makeSuspect(patch: Partial<SuspectRow>): SuspectRow {
  return {
    drug: '',
    dose: '',
    freq: '',
    interval: '',
    startDate: '',
    endDate: '',
    indication: '',
    action: '투여중지',
    rechallenge: '재투여하지 않음',
    kpicQuery: '',
    doseNote: '',
    meddraCode: '',
    lot: '',
    ...patch,
  };
}

function makeCase(patch: Partial<AdrCase>): AdrCase {
  return {
    ...createBlankCase(),
    id: 'synth_adversarial_case',
    dateSort: '2026-09-20',
    ...patch,
  };
}

describe('모순·모호 적대적 사례와 결정론·LLM 유도리 경계', () => {
  test('1. 달력 발현일 미기재라도 투여 후 발현 선후가 명시되면 plausible_narrative를 유지하고, 선후 자체가 불명한 추적 기록만 plausible_window_only로 분기한다', () => {
    const explicitNarrative = makeCase({
      detail: '2026-09-01 합성약A 추가 후 며칠 뒤부터 근육통이 발생함(정확한 달력 발현일 미기재). 2026-09-12 중단 후 호전.',
      adrRows: [{ term: '근육통', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '10mg', freq: '1', interval: '1',
        startDate: '2026-09-01', endDate: '2026-09-12',
        action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    });
    const narrativeFacts = deriveClinicalFacts(explicitNarrative)!;
    const narrativeRuleWho = computeWhoGrade(narrativeFacts);

    expect(narrativeFacts.temporalOk).toBe(true);
    expect(narrativeFacts.temporalState).toBe('plausible_narrative');
    expect(narrativeRuleWho).toBe('Possible (가능함)');

    const v5NarrativeProbable = verifyTier1GuidelineAudit({
      facts: narrativeFacts,
      ruleWho: narrativeRuleWho,
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(v5NarrativeProbable.ok).toBe(true);
    expect(v5NarrativeProbable.cards).toHaveLength(1);

    const unclearSequence = makeCase({
      detail: '2026-09-01 합성약A 처방. 2026-09-12 외래 내원 시 근육통 호소(발현 시점 불명).',
      adrRows: [{ term: '근육통', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '10mg', freq: '1', interval: '1',
        startDate: '2026-09-01', endDate: '2026-09-12',
        action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    });
    const windowFacts = deriveClinicalFacts(unclearSequence)!;
    const windowRuleWho = computeWhoGrade(windowFacts);

    expect(windowFacts.temporalOk).toBeNull();
    expect(windowFacts.temporalState).toBe('plausible_window_only');
    expect(windowRuleWho).toBe('Conditional (평가곤란)');

    const v5WindowPossible = verifyTier1GuidelineAudit({
      facts: windowFacts,
      ruleWho: windowRuleWho,
      aiWho: 'Possible (가능함)',
    });
    expect(v5WindowPossible.ok).toBe(true);
    expect(v5WindowPossible.cards).toHaveLength(1);
    expect(v5WindowPossible.cards[0].ruleGrade).toBe('Conditional (평가곤란)');
    expect(v5WindowPossible.cards[0].llmGrade).toBe('Possible (가능함)');

    const guardWindowProbable = assessAiCausalityUpgrade(windowRuleWho, 'Probable (상당히 확실함)', {
      ...windowFacts,
      hasRecoveryEvidence: true,
    });
    // 발현일을 찾지 못한 것(미상)은 AI가 틀렸다는 근거가 아니다. 막지 않고 알린다.
    expect(guardWindowProbable.blocked).toBe(false);
    expect(guardWindowProbable.unconfirmed).toContain('시간적 선후관계 미확인');
    const v5WindowProbable = verifyTier1GuidelineAudit({
      facts: windowFacts,
      ruleWho: windowRuleWho,
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(v5WindowProbable.ok).toBe(true);
    expect(v5WindowProbable.cards[0].missingCriteria).toContain('시간적 선후관계');
  });

  test('2. 정규 오더 유지(용량변경없음)와 환자 자가중단·호전이 충돌하면 규칙은 보수적 Possible·AI 유연 Probable은 비교카드로 허용한다', () => {
    const c = makeCase({
      detail: '2026-06-01 합성약A 시작. 2026-06-05 어지럼 발생. 정규 오더는 용량변경없음 유지였으나 환자가 6/6부터 자가중단 후 6/8 증상 소실됨.',
      adrRows: [{ term: '어지럼', meddra: '', startDate: '2026-06-05', endDate: '2026-06-08', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '10mg', freq: '1', interval: '1',
        startDate: '2026-06-01', endDate: '',
        action: '용량변경없음', rechallenge: '재투여하지 않음',
      })],
    });
    const facts = deriveClinicalFacts(c)!;
    const ruleWho = computeWhoGrade(facts);

    expect(facts.dechallengeImproved).toBeNull();
    expect(ruleWho).toBe('Possible (가능함)');

    const guardProbable = assessAiCausalityUpgrade(ruleWho, 'Probable (상당히 확실함)', {
      ...facts,
      hasRecoveryEvidence: true,
    });
    expect(guardProbable.blocked).toBe(false);

    const v5Probable = verifyTier1GuidelineAudit({
      facts,
      ruleWho,
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(v5Probable.ok).toBe(true);
    expect(v5Probable.cards).toHaveLength(1);
    expect(v5Probable.cards[0].llmGrade).toBe('Probable (상당히 확실함)');
  });

  test('3. 감량 후 일시 호전 뒤 중단 후에도 지속(회복되지 않음)이면 dechallengeImproved=false이고 AI Probable을 차단한다', () => {
    const c = makeCase({
      detail: '2026-05-01 합성약A 시작. 2026-05-03 발진 발생하여 감량 후 일시 호전 보였으나, 2026-05-10 중단 후에도 발진이 지속됨.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-05-03', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '10mg', freq: '1', interval: '1',
        startDate: '2026-05-01', endDate: '2026-05-10',
        action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    });
    const facts = deriveClinicalFacts(c)!;
    const ruleWho = computeWhoGrade(facts);

    expect(facts.dechallengeImproved).toBe(false);
    const guardProbable = assessAiCausalityUpgrade(ruleWho, 'Probable (상당히 확실함)', {
      ...facts,
      hasRecoveryEvidence: false,
    });
    expect(guardProbable.blocked).toBe(true);
    expect(guardProbable.message).toContain('중단 후 호전 없음');
  });

  test('4. 약물 중단 없이 동일 용량 유지 중 자연 호전(적응)이면 dechallengeImproved=null과 객관 근거를 유지한다', () => {
    const c = makeCase({
      detail: '2026-07-01 합성약A 시작. 2026-07-05 ALT 210 U/L (참고치 0-40) 상승. 합성약A 중단 없이 동일 용량 유지하며 경과관찰 중 2026-07-15 ALT 38 U/L로 자연 호전됨.',
      adrRows: [{ term: '간수치 상승', meddra: '', startDate: '2026-07-05', endDate: '2026-07-15', timeNote: '', outcome: '회복됨', sae: '비중대', action: '경과관찰' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '20mg', freq: '1', interval: '1',
        startDate: '2026-07-01', endDate: '',
        action: '용량변경없음', rechallenge: '재투여하지 않음',
      })],
    });
    const facts = deriveClinicalFacts(c)!;

    expect(facts.dechallengeImproved).toBeNull();
    expect(facts.objectiveEvidence).toBe(true);
    expect(computeWhoGrade(facts)).toBe('Possible (가능함)');
  });

  test('5. 과거력 r/o 아나필락시스·부정 표현과 다른 증상(구역) 호전은 현 사안의 호전이나 중증도·SAE로 오탐하지 않는다', () => {
    const c = makeCase({
      detail: '과거력: 2022년 타원 합성약B 발진(r/o 아나필락시스, 에피네프린 투여력 없음). 이번 2026-06-01 합성약A 투여 후 2026-06-02 발진 지속, 구역은 호전됨. 아나필락시스 아님.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-06-02', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '10mg', freq: '1', interval: '1',
        startDate: '2026-06-01', endDate: '2026-06-03',
        action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    });
    const facts = deriveClinicalFacts(c)!;

    expect(facts.dechallengeImproved).toBe(false);
    expect(facts.ctcaeGrade).toBe(0);
    expect(facts.saeMedicallyImportant).toBe(false);
    expect(computeWhoGrade(facts)).toBe('Possible (가능함)');
  });

  test('6. 투여 종료 후 지연 발현(DRESS)은 시간 역전으로 강등하지 않고 temporalOk=true와 dechallengeImproved=null을 유지한다', () => {
    const c = makeCase({
      detail: '2026-01-01~2026-01-14 합성약A 투여 후 종료. 2026-01-25(중단 11일 후) 발열 39.2℃, 호산구증가, 전신 발진(DRESS 의심) 발현하여 입원 후 스테로이드 치료로 회복중.',
      adrRows: [{ term: 'DRESS 증후군', meddra: '', startDate: '2026-01-25', endDate: '', timeNote: '', outcome: '회복중', sae: '중대 (입원/연장)', action: '스테로이드' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '100mg', freq: '1', interval: '1',
        startDate: '2026-01-01', endDate: '2026-01-14',
        action: '해당사항 없음', rechallenge: '재투여하지 않음',
      })],
    });
    const facts = deriveClinicalFacts(c)!;

    expect(facts.temporalOk).toBe(true);
    expect(facts.temporalState).toBe('plausible_dated');
    expect(facts.dechallengeImproved).toBeNull();
    expect(computeWhoGrade(facts)).toBe('Possible (가능함)');
  });

  test('7. 패혈증 쇼크 등 비약물 혼재 사례에서 단순 AI Probable은 비교카드로 허용하되 AI 자기모순(5번 -1 + Probable)은 차단한다', () => {
    const c = makeCase({
      detail: '2026-04-01 패혈증 쇼크로 ICU 입원. 2026-04-02 합성항생제A 시작. 2026-04-05 Cr 2.9 mg/dL 급성신손상 발생. 패혈증에 의한 AKI 가능성도 배제할 수 없음. 2026-04-06 합성항생제A 중단 후 2026-04-12 Cr 1.3으로 호전.',
      adrRows: [{ term: '급성신손상', meddra: '', startDate: '2026-04-05', endDate: '2026-04-12', timeNote: '', outcome: '회복됨', sae: '중대 (입원/연장)', action: '약물중단' }],
      suspectRows: [makeSuspect({
        drug: '합성항생제A', dose: '1g', freq: '2', interval: '1',
        startDate: '2026-04-02', endDate: '2026-04-06', indication: '패혈증',
        action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    });
    const facts = deriveClinicalFacts(c)!;
    const ruleWho = computeWhoGrade(facts);

    expect(facts.nonDrugExplain).toBeNull();
    expect(facts.dechallengeImproved).toBe(true);
    expect(ruleWho).toBe('Possible (가능함)');

    const v5Probable = verifyTier1GuidelineAudit({
      facts,
      ruleWho,
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(v5Probable.ok).toBe(true);
    expect(v5Probable.cards).toHaveLength(1);

    const selfContradictKor = sanitizeAndScoreAiChecklist([
      { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '투여 후 발생' },
      { label: '5. 비약물요인', state: 'no', score: -1, note: '패혈증 쇼크 단독 설명 가능' },
    ], 'kor')!;
    const guardSelfContradict = assessAiCausalityUpgrade(ruleWho, 'Probable (상당히 확실함)', {
      ...facts,
      hasRecoveryEvidence: true,
      aiKorItems: selfContradictKor.aiAuthoredItems,
    });
    expect(guardSelfContradict.blocked).toBe(true);
    expect(guardSelfContradict.message).toContain('AI 자기모순');
  });

  test('8. PK 상호작용에서 한국형 4번(+2)과 Naranjo Q5(-1)를 분리 채점하고 비공식 점수 스냅 및 무근거 Certain을 이중 차단한다', () => {
    const korPk = sanitizeAndScoreAiChecklist([
      { label: '1. 시간적 선후관계', state: 'ok', score: 5, note: '비공식 점수 +5를 공식 +3으로 스냅' },
      { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '중단 후 호전' },
      { label: '4. 병용약물', state: 'ok', score: 2, note: 'CYP3A4 PK 상호작용' },
      { label: '5. 비약물요인', state: 'na', score: 0, note: '정보 부족' },
      { label: '6. 약물에 대해 알려진 정보', state: 'ok', score: 3, note: '허가사항 명시' },
    ], 'kor')!;
    const naranjoPk = sanitizeAndScoreAiChecklist([
      { label: '1. 기존 보고 여부', state: 'ok', score: 1, note: '문헌 보고' },
      { label: '2. 투여 후 발현', state: 'ok', score: 2, note: '병용 후 발현' },
      { label: '3. 중단 후 호전', state: 'ok', score: 1, note: '중단 후 호전' },
      { label: '5. 대체 원인', state: 'no', score: -1, note: '기여 가능 상대약·탈수 존재' },
      { label: '10. 객관적 증거', state: 'ok', score: 1, note: '검사 수치 확인' },
    ], 'naranjo')!;

    expect(korPk.items[0].score).toBe(3);
    expect(korPk.total).toBe(11);
    expect(korPk.grade).toBe('Probable');
    expect(naranjoPk.total).toBe(4);
    expect(naranjoPk.grade).toBe('Possible');

    const baseFacts = deriveClinicalFacts(makeCase({
      detail: '2026-09-01 합성약A 시작 후 2026-09-05 이상반응 발생, 2026-09-06 중단 후 호전.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-09-05', endDate: '2026-09-10', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      suspectRows: [makeSuspect({
        drug: '합성약A', dose: '10mg', freq: '1', interval: '1',
        startDate: '2026-09-01', endDate: '2026-09-06',
        action: '투여중지', rechallenge: '재투여하지 않음',
      })],
    }))!;
    const ruleWho = computeWhoGrade(baseFacts);
    const guardCertain = assessAiCausalityUpgrade(ruleWho, 'Certain (확실함)', {
      ...baseFacts,
      hasRecoveryEvidence: true,
      aiKorItems: korPk.aiAuthoredItems,
    });
    const v5Certain = verifyTier1GuidelineAudit({
      facts: baseFacts,
      ruleWho,
      aiWho: 'Certain (확실함)',
    });
    expect(guardCertain.blocked).toBe(true);
    expect(v5Certain.ok).toBe(false);
  });

  test('9. 적대적 sanitizeClinicalDetail은 서식·식별자만 벗기고 불확실·부정·과거 의미와 임상 괄호·가명 토큰을 보존한다', () => {
    const adversarial = [
      '## 임상 경과 요약',
      '**요약:** 68세 남성(추정 사구체여과율 eGFR 38 mL/min, 확인된 알레르기 없음)이 2026-09-01 합성약A 시작(확인 필요: 정확한 시각).',
      '근거: 2026-09-05 ALT 210 U/L (정상치 0-40, 기준치 대비 6배) 상승(근거: CK 4820 U/L)(추정: 9/4경 시작)(원문 근거 없음)(기록 불명확).',
      '합성약A 중단(중단 후 3일째 호전) 및 수액 투여(문헌상 보고됨)(참고: 차트 확인). [PATIENT_1] [REG_1]',
      '※ 주의: 추가 차트 확인 권고',
    ].join('\n');

    const cleaned = sanitizeClinicalDetail(adversarial);
    expect(cleaned).not.toContain('임상 경과 요약');
    expect(cleaned).not.toContain('**요약:**');
    expect(cleaned).not.toContain('확인 필요: 정확한 시각');
    expect(cleaned).not.toContain('참고: 차트 확인');
    expect(cleaned).not.toContain('※');
    expect(cleaned).not.toContain('\n근거:');
    expect(cleaned).toContain('원문 근거 없음');
    expect(cleaned).toContain('기록 불명확');
    expect(cleaned).toContain('문헌상 보고됨');
    expect(cleaned).toContain('추정: 9/4경 시작');
    expect(cleaned).toContain('추가 차트 확인 권고');
    expect(cleaned).toContain('\n2026-09-05 ALT 210 U/L');
    expect(cleaned).toContain('(CK 4820 U/L)');
    expect(cleaned).toContain('(추정 사구체여과율 eGFR 38 mL/min, 확인된 알레르기 없음)');
    expect(cleaned).toContain('(정상치 0-40, 기준치 대비 6배)');
    expect(cleaned).toContain('(중단 후 3일째 호전)');
    expect(cleaned).toContain('[PATIENT_1] [REG_1]');
  });

  test('10. CAUSALITY_SCALE_GUIDANCE_RULE은 공식 가이드라인(선후 명시 존중·Naranjo Q3 길항제·대증처치/비약물 요인 분리)을 반영한다', () => {
    for (const grade of ['Certain', 'Probable', 'Possible', 'Unlikely', 'Conditional', 'Unassessable']) expect(CAUSALITY_SCALE_GUIDANCE_RULE).toMatch(new RegExp(`· ${grade} \\([가-힣 ]+\\): \\S`));
    expect(CAUSALITY_SCALE_GUIDANCE_RULE).toContain('정규 오더와 간호일지·환자 진술이 충돌');
    expect(CAUSALITY_SCALE_GUIDANCE_RULE).toContain('정확한 달력 날짜가 없더라도 시간적 선후관계');
    expect(CAUSALITY_SCALE_GUIDANCE_RULE).toContain('Naranjo Q3는 특이 길항제');
    expect(CAUSALITY_SCALE_GUIDANCE_RULE).toContain('대증처치가 중단과 동시에 시행돼');
    expect(CAUSALITY_SCALE_GUIDANCE_RULE).toContain('강력한 비약물 대체원인이 공존');
  });

  test('11. 라벨 괄호 안의 임상 수치(확인 필요 뒤 혈압 등)와 가명 토큰([PATIENT_1]/[REG_1])을 손상 없이 보존한다', () => {
    const input = [
      '저혈압 발생(확인 필요: 투여 직전 혈압 80/50 mmHg).',
      '합성약A 시작(확인 필요: 정확한 시각).',
      '(근거: [PATIENT_1] 발진) 및 [근거: [REG_1] 검사 결과] 확인.',
    ].join('\n');

    const cleaned = sanitizeClinicalDetail(input);
    expect(cleaned).toContain('저혈압 발생(확인 필요: 투여 직전 혈압 80/50 mmHg).');
    expect(cleaned).toContain('합성약A 시작.');
    expect(cleaned).not.toContain('정확한 시각');
    expect(cleaned).toContain('([PATIENT_1] 발진)');
    expect(cleaned).toContain('([REG_1] 검사 결과)');
  });
});
