import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { applyFactAnswerOverrides, NO_ANSWER_OVERRIDES } from '../domain/clinicalFactAuthority';
import { deriveDechallengeEvidence } from '../domain/dechallengeFacts';
import { buildDefaultKorItems, buildDefaultNaranjoItems } from '../domain/evalChecklist';
import { deriveClinicalFacts, deriveClinicalFactsForPair } from '../domain/temporalFacts';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase } from '../types/adr';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';

afterEach(() => {
  vi.restoreAllMocks();
});

const makeCase = (detail: string, action = '투여중지', outcome = '회복중'): AdrCase => ({
  ...createBlankCase(),
  id: 'synth_scale_independence',
  rawEmr: detail,
  detail,
  isBlank: false,
  adrRows: [{
    term: '하지 부종',
    startDate: '2026-10-04',
    endDate: '',
    outcome,
    sae: '비중대',
    action: '',
    meddra: '',
    timeNote: '',
  }],
  suspectRows: [{
    drug: '가상정 해밀 80mg',
    startDate: '2026-10-01',
    endDate: action === '투여중지' ? '2026-10-10' : '',
    action,
    rechallenge: '모름',
    dose: '80mg',
    freq: '',
    indication: '',
    meddraCode: '',
    doseNote: '',
    interval: '',
    kpicQuery: '',
    lot: '',
  }],
});

describe('K2·N3·N8 처치 유형 분리 및 척도 독립성', () => {
  test('감량 후 호전만 확인되면 K2=+3, N3=0, N8=+1로 분리된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase('2026-10-06 40mg 감량 후 하지 부종 절반으로 호전됨.', '용량감소', '회복중');
    const facts = deriveClinicalFacts(c)!;
    expect(facts.dechallengeImproved).toBe(true);
    expect(facts.discontinuationImproved).toBeNull();
    expect(facts.doseDependent).toBe(true);

    const kor = buildDefaultKorItems(facts, c);
    const nar = buildDefaultNaranjoItems(facts, c);
    expect(kor[1].score).toBe(3);
    expect(nar[2].score).toBe(0);
    expect(nar[7].score).toBe(1);

    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(pair.korItems?.[1].score).toBe(3);
    expect(pair.naranjoItems?.[2].score).toBe(0);
    expect(pair.naranjoItems?.[7].score).toBe(1);
    expect(pair.gradeConflict).toBeUndefined();
  });

  test('감량 후 부분 호전 + 완전 중단 후 경과 미기록 시 K2=+3, N3=0, N8=+1을 유지한다', () => {
    const c = makeCase(
      '2026-10-06 40mg 감량 후 하지 부종 호전됨. 2026-10-10 완전 중단함.',
      '투여중지',
      '회복중',
    );
    const facts = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
    expect(facts.dechallengeImproved).toBe(true);
    expect(facts.discontinuationImproved).toBeNull();
    expect(facts.doseDependent).toBe(true);

    const kor = buildDefaultKorItems(facts, c);
    const nar = buildDefaultNaranjoItems(facts, c);
    expect(kor[1].score).toBe(3);
    expect(nar[2].score).toBe(0);
    expect(nar[7].score).toBe(1);
  });

  test('감량 후 부분 호전 + 완전 중단 후 추가 호전 확인 시 K2=+3, N3=+1, N8=+1이 된다', () => {
    const c = makeCase(
      '2026-10-06 40mg 감량 후 하지 부종 호전됨. 2026-10-10 완전 중단 후 하지 부종 소실됨.',
      '투여중지',
      '회복됨',
    );
    const facts = deriveClinicalFactsForPair(c, c.adrRows[0], c.suspectRows[0]);
    expect(facts.dechallengeImproved).toBe(true);
    expect(facts.discontinuationImproved).toBe(true);
    expect(facts.doseDependent).toBe(true);

    const kor = buildDefaultKorItems(facts, c);
    const nar = buildDefaultNaranjoItems(facts, c);
    expect(kor[1].score).toBe(3);
    expect(nar[2].score).toBe(1);
    expect(nar[7].score).toBe(1);
  });

  test('같은 완전 중단 유형 내 1차 호전 + 2차 미상 충돌은 두 채널 모두 null로 보류한다', () => {
    const ev = deriveDechallengeEvidence(
      true,
      '회복중',
      '1차 중단 후 하지 부종 호전됨. 2차 중단 후 하지 부종 호전 여부 미상.',
      '하지 부종',
    );
    expect(ev).toEqual({
      anyDechallengeImproved: null,
      discontinuationImproved: null,
      doseReductionImproved: null,
    });
  });

  test('감량 후 호전 + 중단 후 미상(명시적 기록없음)에서 K2는 감량 근거를 유지하고 N3는 null로 보류한다', () => {
    const ev = deriveDechallengeEvidence(
      true,
      '회복중',
      '감량 후 하지 부종 호전됨. 완전 중단 후 하지 부종 경과 미상.',
      '하지 부종',
    );
    expect(ev).toEqual({
      anyDechallengeImproved: true,
      discontinuationImproved: null,
      doseReductionImproved: true,
    });
  });

  test('평가자 명시 답변은 처치 범위별로 dechallengeImproved와 discontinuationImproved를 독립 갱신한다', () => {
    const base = { dechallengeImproved: true, discontinuationImproved: null, doseDependent: null, rechallengeRecurred: null, nonDrugExplain: null, concomCanExplain: null };
    expect(applyFactAnswerOverrides(base, { ...NO_ANSWER_OVERRIDES, dechallenge: 'yes', discontinuation: 'yes' })).toMatchObject({
      dechallengeImproved: true,
      discontinuationImproved: true,
    });
    expect(applyFactAnswerOverrides(base, { ...NO_ANSWER_OVERRIDES, dechallenge: 'no', discontinuation: 'no' })).toMatchObject({
      dechallengeImproved: false,
      discontinuationImproved: false,
    });
    expect(applyFactAnswerOverrides(base, { ...NO_ANSWER_OVERRIDES, dechallenge: 'yes', discontinuation: 'none', doseReduction: 'yes' })).toMatchObject({
      dechallengeImproved: true,
      discontinuationImproved: null,
      doseDependent: true,
    });
    expect(applyFactAnswerOverrides(base, { ...NO_ANSWER_OVERRIDES, continued: true })).toMatchObject({
      dechallengeImproved: null,
      discontinuationImproved: null,
    });
  });

  test('구버전 사실 객체(discontinuationImproved 생략)는 dechallengeImproved로 호환 폴백한다', () => {
    const c = makeCase('합성', '투여중지', '회복됨');
    const legacyFacts = { ...deriveClinicalFacts(c)!, dechallengeImproved: true };
    delete legacyFacts.discontinuationImproved;
    const nar = buildDefaultNaranjoItems(legacyFacts, c);
    expect(nar[2].score).toBe(1);
  });
});
