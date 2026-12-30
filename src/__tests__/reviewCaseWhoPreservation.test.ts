import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { applyParsedReview, applyReviewResponse } from '../workspace/reviewResult';
import { applyReviewCausalityGuardrails, CASE_LEVEL_AI_WHO_NOTICE } from '../workspace/ai/reviewCausalityGuard';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeSyntheticCase(overrides: Partial<AdrCase> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'synthetic_case_who_case',
    isBlank: false,
    detail: '2026-11-01 합성약 A 투여 시작. 2026-11-03 피부 발진 발생 후 중단하여 회복됨. 대체 원인 없음.',
    suspectRows: [{
      drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '50mg', freq: '1', interval: '1',
      startDate: '2026-11-01', endDate: '2026-11-03', indication: '합성 적응증', meddraCode: '',
      action: '투여중지', rechallenge: '재투여하지 않음', lot: '',
    }],
    adrRows: [{
      term: '피부 발진', meddra: '', startDate: '2026-11-03', endDate: '2026-11-05',
      timeNote: '', outcome: '회복됨', sae: '비중대', action: '투여중지',
    }],
    ...overrides,
  };
}

function makeParsed(payload: Record<string, unknown>) {
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
  if (!parsed.ok) throw new Error('failed to parse synthetic adr-update');
  return parsed;
}

describe('새 AI의 유효 평가쌍 없는 사례 단위 causality.who 보존', () => {
  test('재리뷰에서 이전 자동 쌍 등급이 이번 사례 판정을 가리지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeSyntheticCase();
    const old = applyReviewResponse(base, makeParsed({
      causality: { pairs: [{ drug: '합성약 A', term: '피부 발진', who: 'Probable' }] },
    }));
    expect(old.working.evalSummary.pairEvals?.[0].aiWho).toBe('Probable');
    const next = applyReviewResponse(old.working, makeParsed({
      causality: { who: 'Conditional', pairs: [] },
    }));
    const result = await applyCaseCausalityFromFacts(next.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: !next.hasNewAiPairs,
      aiCaseWho: next.aiCaseWho,
      newAiReview: true,
    });
    expect(result.evalSummary.who).toBe('Conditional');
    expect(result.evalSummary.pairEvals?.some((pair) => pair.aiWho)).toBe(false);
  });

  test('Conditional/Unassessable/조건부/평가불가 사례 등급을 규칙 등급으로 덮거나 쌍에 전사하지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);

    for (const who of [
      'Conditional (평가곤란)',
      'Conditional / Unclassified',
      '조건부',
      'Unassessable (평가불가)',
      '평가불가',
    ]) {
      const base = makeSyntheticCase();
      const parsed = makeParsed({
        opinion: `종합 인과성은 ${who}로 평가함.`,
        causality: { who },
      });
      const applied = applyParsedReview({
        working: base,
        parsed,
        sourceDetail: base.detail,
        sourceRawEmr: base.rawEmr,
        reportProgress: () => undefined,
      });

      expect(applied.hasNewAiPairs, who).toBe(false);
      expect(applied.aiCaseWho, who).toBe(who);
      expect(applied.working.evalSummary.who, who).toBe(who);

      const final = await applyCaseCausalityFromFacts(
        applied.working,
        'clinical',
        DEFAULT_REPORT_CONFIG,
        undefined,
        { recomputePairs: true, newAiReview: true, aiCaseWho: applied.aiCaseWho },
      );

      expect(final.evalSummary.who, who).toBe(who);
      // 임의의 평가쌍에 사례 단위 판정을 전사하지 않는다.
      for (const pair of final.evalSummary.pairEvals ?? []) {
        expect(pair.aiWho, `${who} should not transcribe to pair.aiWho`).toBeUndefined();
      }
    }
  });

  test('pairs가 빈 배열이거나 유효하지 않거나 미평가 링크만 있을 때도 사례 단위 causality.who를 보존한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeSyntheticCase();

    for (const pairs of [
      [],
      [{ term: '', drug: '합성약 A', who: 'Possible (가능함)' }],
      [{ term: '피부 발진', drug: '합성약 A' }],
    ]) {
      const parsed = makeParsed({
        opinion: '추가 확인이 필요하여 Conditional로 판단함.',
        causality: { who: 'Conditional (평가곤란)', pairs },
      });
      const applied = applyReviewResponse(base, parsed);
      expect(applied.aiCaseWho).toBe('Conditional (평가곤란)');

      const final = await applyCaseCausalityFromFacts(
        applied.working,
        'clinical',
        DEFAULT_REPORT_CONFIG,
        undefined,
        { recomputePairs: !applied.hasNewAiPairs, newAiReview: true, aiCaseWho: applied.aiCaseWho },
      );
      expect(final.evalSummary.who).toBe('Conditional (평가곤란)');
      for (const pair of final.evalSummary.pairEvals ?? []) {
        expect(pair.aiWho).toBeUndefined();
      }
    }
  });

  test('행이 없어 facts가 null이어도 명시적 평가불가/조건부는 미평가로 덮지 않고, 공란/미평가는 미평가로 남긴다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const emptyRowsCase = makeSyntheticCase({ suspectRows: [], adrRows: [], detail: '단편 기록' });

    const explicit = makeParsed({
      opinion: '핵심 정보 부족으로 평가불가로 판단함.',
      causality: { who: 'Unassessable (평가불가)' },
    });
    const appliedExplicit = applyReviewResponse(emptyRowsCase, explicit);
    expect(appliedExplicit.aiCaseWho).toBe('Unassessable (평가불가)');
    const finalExplicit = await applyCaseCausalityFromFacts(
      appliedExplicit.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true, newAiReview: true, aiCaseWho: appliedExplicit.aiCaseWho },
    );
    expect(finalExplicit.evalSummary.who).toBe('Unassessable (평가불가)');

    for (const blankWho of ['', '   ', '미평가']) {
      const blank = makeParsed({ causality: { who: blankWho } });
      const appliedBlank = applyReviewResponse(emptyRowsCase, blank);
      expect(appliedBlank.aiCaseWho).toBeUndefined();
      const finalBlank = await applyCaseCausalityFromFacts(
        appliedBlank.working,
        'clinical',
        DEFAULT_REPORT_CONFIG,
        undefined,
        { recomputePairs: true, newAiReview: true, aiCaseWho: appliedBlank.aiCaseWho },
      );
      expect(finalBlank.evalSummary.who).toBe('미평가');
    }
  });

  test('공란/미평가는 규칙 등급을 사용하고, 일반 재계산/규칙 모드에서는 이전 사례 등급을 규칙으로 재계산한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeSyntheticCase();

    const blankParsed = makeParsed({ causality: { who: '미평가' } });
    const appliedBlank = applyReviewResponse(base, blankParsed);
    expect(appliedBlank.aiCaseWho).toBeUndefined();
    const afterBlank = await applyCaseCausalityFromFacts(
      appliedBlank.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true, newAiReview: true, aiCaseWho: appliedBlank.aiCaseWho },
    );
    expect(afterBlank.evalSummary.who).not.toBe('미평가');
    expect(afterBlank.evalSummary.who).not.toBe('Unassessable (평가불가)');

    // 이후 일반 재계산(newAiReview 미지정)은 규칙 모드로 다시 계산한다.
    const carried = {
      ...base,
      evalSummary: { ...base.evalSummary, who: 'Conditional (평가곤란)' },
    };
    const recomputed = await applyCaseCausalityFromFacts(
      carried,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true },
    );
    expect(recomputed.evalSummary.who).toBe('Probable (상당히 확실함)');
  });

  test('실제 AI 쌍·표 밖 쌍·수동 고정(사례 잠금/쌍 잠금)이 기존대로 우선한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeSyntheticCase();

    // 실제 AI 쌍
    const withRealPair = makeParsed({
      opinion: '합성약 A와 피부 발진은 Possible로 평가함.',
      causality: {
        who: 'Conditional (평가곤란)',
        pairs: [{ term: '피부 발진', drug: '합성약 A', who: 'Possible (가능함)' }],
      },
    });
    const appliedReal = applyReviewResponse(base, withRealPair);
    expect(appliedReal.hasNewAiPairs).toBe(true);
    expect(appliedReal.aiCaseWho).toBeUndefined();
    const finalReal = await applyCaseCausalityFromFacts(
      appliedReal.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: false, newAiReview: true, aiCaseWho: appliedReal.aiCaseWho },
    );
    expect(finalReal.evalSummary.who).toBe('Possible (가능함)');

    // 표 밖 쌍
    const withOffTablePair = makeParsed({
      causality: {
        who: 'Conditional (평가곤란)',
        pairs: [{ term: '다른 증상', drug: '다른 약', who: 'Unlikely (가능성 적음)' }],
      },
    });
    const appliedOff = applyReviewResponse(base, withOffTablePair);
    expect(appliedOff.hasNewAiPairs).toBe(true);
    expect(appliedOff.aiCaseWho).toBeUndefined();
    const finalOff = await applyCaseCausalityFromFacts(
      appliedOff.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: false, newAiReview: true, aiCaseWho: appliedOff.aiCaseWho },
    );
    expect(finalOff.evalSummary.pairEvals?.some((p) => p.id.startsWith('off_'))).toBe(true);
    expect(finalOff.evalSummary.who).toBe('Unlikely (가능성 적음)');

    // 수동 사례 잠금
    const lockedCase = makeSyntheticCase({
      evalSummary: {
        ...base.evalSummary,
        who: 'Certain (확실함)',
        whoLockedFor: '피부 발진::합성약 a',
      },
    });
    const parsedCaseWho = makeParsed({ causality: { who: 'Conditional (평가곤란)' } });
    const appliedLocked = applyReviewResponse(lockedCase, parsedCaseWho);
    expect(appliedLocked.working.evalSummary.who).toBe('Certain (확실함)');
    const finalLocked = await applyCaseCausalityFromFacts(
      appliedLocked.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true, newAiReview: true, aiCaseWho: appliedLocked.aiCaseWho },
    );
    expect(finalLocked.evalSummary.who).toBe('Certain (확실함)');
    expect(finalLocked.evalSummary.whoLockedFor).toBe('피부 발진::합성약 a');

    // 수동 쌍 잠금
    const lockedPair: PairEval = {
      id: 'pair_manual',
      term: '피부 발진',
      drug: '합성약 A',
      who: 'Certain (확실함)',
      kor: '12점 (Certain)',
      naranjo: '9점 (Definite)',
      ctcae: 'G1',
      sae: '비중대',
      outcome: '회복됨',
      whoLocked: true,
    };
    const pairLockedCase = makeSyntheticCase({
      evalSummary: { ...base.evalSummary, pairEvals: [lockedPair] },
    });
    const appliedPairLocked = applyReviewResponse(pairLockedCase, parsedCaseWho);
    const finalPairLocked = await applyCaseCausalityFromFacts(
      appliedPairLocked.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true, newAiReview: true, aiCaseWho: appliedPairLocked.aiCaseWho },
    );
    expect(finalPairLocked.evalSummary.who).toBe('Certain (확실함)');
    expect(finalPairLocked.evalSummary.pairEvals?.[0].whoLocked).toBe(true);
  });

  test('쌍에 CTCAE·한국형·Naranjo 점수만 있고 WHO가 비어 있으면 쌍과 문항은 유지하면서 사례 WHO를 보존하고 출처 안내를 남긴다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeSyntheticCase();

    for (const pairPatch of [
      { ctcae: 'CTCAE G2' },
      { kor: '3점 (Possible)' },
      { naranjo: '4점 (Possible)' },
      {
        kor: '3점 (Possible)',
        korItems: [
          { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '합성 근거' },
          { label: '2. 감량 또는 중단', state: 'na', score: 0, note: '정보 부족' },
          { label: '3. 이상사례 과거력', state: 'na', score: 0, note: '정보 부족' },
          { label: '4. 병용약물', state: 'na', score: 0, note: '정보 부족' },
          { label: '5. 비약물요인', state: 'na', score: 0, note: '정보 부족' },
          { label: '6. 약물에 대해 알려진 정보', state: 'na', score: 0, note: '정보 부족' },
          { label: '7. 재투약', state: 'na', score: 0, note: '정보 부족' },
          { label: '8. 특이적인 검사', state: 'na', score: 0, note: '정보 부족' },
        ],
      },
    ]) {
      const parsed = makeParsed({
        opinion: '사례 전반으로 Conditional 평가함.',
        causality: {
          who: 'Conditional (평가곤란)',
          pairs: [{ term: '피부 발진', drug: '합성약 A', ...pairPatch }],
        },
      });
      const applied = applyParsedReview({
        working: base,
        parsed,
        sourceDetail: base.detail,
        sourceRawEmr: base.rawEmr,
        reportProgress: () => undefined,
      });

      expect(applied.hasNewAiPairs).toBe(true);
      expect(applied.aiCaseWho).toBe('Conditional (평가곤란)');

      const final = await applyCaseCausalityFromFacts(
        applied.working,
        'clinical',
        DEFAULT_REPORT_CONFIG,
        undefined,
        { recomputePairs: !applied.hasNewAiPairs, newAiReview: true, aiCaseWho: applied.aiCaseWho },
      );

      expect(final.evalSummary.who).toBe('Conditional (평가곤란)');
      const pair = final.evalSummary.pairEvals?.[0];
      expect(pair).toBeDefined();
      expect(pair?.aiWho).toBeUndefined();
      expect(pair?.ruleWho).toBe('Probable (상당히 확실함)');
      if ('ctcae' in pairPatch) expect(pair?.ctcae).toContain('G2');
      if ('kor' in pairPatch) expect(pair?.kor).toBe('3점 (Possible)');
      if ('naranjo' in pairPatch) expect(pair?.naranjo).toBe('4점 (Possible)');
      if ('korItems' in pairPatch) expect(pair?.korItems?.length).toBeGreaterThan(0);

      const warnings = new Set<string>();
      applyReviewCausalityGuardrails(final, applied.working.evalSummary.pairEvals || [], warnings, {
        aiCaseWho: applied.aiCaseWho,
      });
      expect(warnings.has(CASE_LEVEL_AI_WHO_NOTICE)).toBe(true);
      expect(Array.from(warnings).some((w) => w.includes('AI 인과성(미평가)'))).toBe(false);
    }
  });

  test('등급과 관계없는 placeholder가 섞여 있거나 다중 약물 링크만 있어도 보존해야 할 관계를 삭제하지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const twoDrugCase = makeSyntheticCase({
      suspectRows: [
        {
          drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '50mg', freq: '1', interval: '1',
          startDate: '2026-11-01', endDate: '2026-11-03', indication: '합성 적응증', meddraCode: '',
          action: '투여중지', rechallenge: '재투여하지 않음', lot: '',
        },
        {
          drug: '합성약 B', kpicQuery: '합성약 B', dose: '1', doseNote: '10mg', freq: '1', interval: '1',
          startDate: '2026-11-01', endDate: '', indication: '합성 적응증', meddraCode: '',
          action: '용량변경없음', rechallenge: '해당없음', lot: '',
        },
      ],
      adrRows: [
        {
          term: '피부 발진', meddra: '', startDate: '2026-11-03', endDate: '2026-11-05',
          timeNote: '', outcome: '회복됨', sae: '비중대', action: '투여중지',
        },
        {
          term: '합성 두통', meddra: '', startDate: '2026-11-03', endDate: '',
          timeNote: '', outcome: '회복중', sae: '비중대', action: '',
        },
      ],
    });

    // 1) 평가 점수 있는 쌍 + 등급 없는 placeholder 링크 쌍이 함께 온 경우
    const mixedParsed = makeParsed({
      causality: {
        who: 'Conditional (평가곤란)',
        pairs: [
          { term: '피부 발진', drug: '합성약 A', kor: '3점 (Possible)' },
          { term: '합성 두통', drug: '합성약 B' },
        ],
      },
    });
    const appliedMixed = applyReviewResponse(twoDrugCase, mixedParsed);
    expect(appliedMixed.aiCaseWho).toBe('Conditional (평가곤란)');
    expect(appliedMixed.working.evalSummary.pairEvals?.some((p) => p.term === '합성 두통' && p.drug === '합성약 B')).toBe(true);
    const finalMixed = await applyCaseCausalityFromFacts(
      appliedMixed.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: !appliedMixed.hasNewAiPairs, newAiReview: true, aiCaseWho: appliedMixed.aiCaseWho },
    );
    expect(finalMixed.evalSummary.who).toBe('Conditional (평가곤란)');
    expect(finalMixed.evalSummary.pairEvals?.some((p) => p.term === '합성 두통' && p.drug === '합성약 B')).toBe(true);

    // 2) 등급 없는 링크만 온 경우에도 빈 기존 쌍 목록이면 약-증상 연결을 보존한다
    const linkOnlyParsed = makeParsed({
      causality: {
        who: 'Conditional (평가곤란)',
        pairs: [{ term: '합성 두통', drug: '합성약 B' }],
      },
    });
    const appliedLinkOnly = applyReviewResponse(twoDrugCase, linkOnlyParsed);
    expect(appliedLinkOnly.aiCaseWho).toBe('Conditional (평가곤란)');
    expect(appliedLinkOnly.working.evalSummary.pairEvals?.some((p) => p.term === '합성 두통' && p.drug === '합성약 B')).toBe(true);

    // 3) 기존 잠긴 관계가 있는데 등급 없는 placeholder만 온 경우 기존 관계를 삭제하지 않는다
    const lockedPair: PairEval = {
      id: 'pair_locked_existing',
      term: '피부 발진',
      drug: '합성약 A',
      who: 'Certain (확실함)',
      kor: '12점 (Certain)',
      naranjo: '9점 (Definite)',
      ctcae: 'G1',
      sae: '비중대',
      outcome: '회복됨',
      whoLocked: true,
    };
    const withExisting = {
      ...twoDrugCase,
      evalSummary: { ...twoDrugCase.evalSummary, pairEvals: [lockedPair] },
    };
    const appliedPreserve = applyReviewResponse(withExisting, linkOnlyParsed);
    expect(appliedPreserve.working.evalSummary.pairEvals?.some((p) => p.id === 'pair_locked_existing' && p.whoLocked)).toBe(true);
    expect(appliedPreserve.guardrailWarnings.join(' ')).toContain('합성약 B');

    const previous = applyReviewResponse(twoDrugCase, makeParsed({
      causality: { pairs: [{ term: '피부 발진', drug: '합성약 A', who: 'Probable' }] },
    }));
    const moved = applyReviewResponse(previous.working, makeParsed({
      causality: { pairs: [{ term: '피부 발진', drug: '합성약 B' }] },
    }));
    const final = await applyCaseCausalityFromFacts(moved.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      newAiReview: true, recomputePairs: !moved.hasNewAiPairs,
    });
    expect(final.evalSummary.pairEvals?.filter((p) => p.term === '피부 발진').map((p) => p.drug)).toEqual(['합성약 B']);
  });

  test('사례 단위 AI WHO 안내 경고는 쌍별 실제 AI WHO나 수동 잠금이 우선할 때 남기지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeSyntheticCase();

    // 수동 사례 잠금 우선
    const lockedCase = makeSyntheticCase({
      evalSummary: {
        ...base.evalSummary,
        who: 'Certain (확실함)',
        whoLockedFor: '피부 발진::합성약 a',
      },
    });
    const parsedCaseOnly = makeParsed({ causality: { who: 'Conditional (평가곤란)' } });
    const appliedLocked = applyReviewResponse(lockedCase, parsedCaseOnly);
    const finalLocked = await applyCaseCausalityFromFacts(
      appliedLocked.working,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true, newAiReview: true, aiCaseWho: appliedLocked.aiCaseWho },
    );
    const wLocked = new Set<string>();
    applyReviewCausalityGuardrails(finalLocked, [], wLocked, { aiCaseWho: appliedLocked.aiCaseWho });
    expect(wLocked.has(CASE_LEVEL_AI_WHO_NOTICE)).toBe(false);

    // 실제 AI 쌍 WHO가 있으면 applyCaseCausalityFromFacts에 aiCaseWho를 넘겨도 쌍 WHO가 우선한다
    const withRealPair: PairEval = {
      id: 'ai_pair_0_피부 발진',
      term: '피부 발진',
      drug: '합성약 A',
      who: 'Possible (가능함)',
      aiWho: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '3점 (Possible)',
      ctcae: 'G1',
      sae: '비중대',
      outcome: '회복됨',
      source: 'ai',
    };
    const finalReal = await applyCaseCausalityFromFacts(
      makeSyntheticCase({ evalSummary: { ...base.evalSummary, pairEvals: [withRealPair] } }),
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: false, newAiReview: true, aiCaseWho: 'Conditional (평가곤란)' },
    );
    expect(finalReal.evalSummary.who).toBe('Possible (가능함)');
    const wReal = new Set<string>();
    applyReviewCausalityGuardrails(finalReal, [withRealPair], wReal, { aiCaseWho: 'Conditional (평가곤란)' });
    expect(wReal.has(CASE_LEVEL_AI_WHO_NOTICE)).toBe(false);
  });
});
