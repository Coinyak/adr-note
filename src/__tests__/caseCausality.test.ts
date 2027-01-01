import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { buildDefaultKorItems, deriveClinicalFacts } from '../domain/evalChecklist';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, PairEval } from '../types/adr';
import {
  applyCaseCausalityFromFacts,
  selectRepresentativeCausalitySummary,
} from '../workspace/caseCausality';

function makeSyntheticCausalityCase(overrides: Partial<AdrCase> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'synthetic_causality_case',
    isBlank: false,
    detail: '가상약 X 투여 1일 뒤 피부 발진이 발생하였고 투여 중단 후 증상이 호전됨. 감염 등 대체 원인 없음.',
    suspectRows: [
      {
        drug: '가상약 X',
        kpicQuery: '가상약',
        dose: '100mg',
        doseNote: '100mg 경구',
        freq: 'qd',
        interval: '1일',
        startDate: '2026-10-01',
        endDate: '2026-10-02',
        indication: '합성 적응증',
        meddraCode: '',
        action: '투여중지',
        rechallenge: '재투여 안함',
        lot: '',
      },
    ],
    adrRows: [
      {
        term: '피부 발진',
        meddra: 'Rash (10037844)',
        startDate: '2026-10-02',
        endDate: '2026-10-04',
        timeNote: '투여 1일 뒤',
        outcome: '회복됨',
        sae: '비중대',
        action: '투여중지',
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('workspace/caseCausality', () => {
  test('falls back to local calculation and preserves manually locked checklist items when Rust evaluation fails', async () => {
    const base = makeSyntheticCausalityCase();
    const facts = deriveClinicalFacts(base)!;
    const defaultKor = buildDefaultKorItems(facts, base);
    const lockedLabel = defaultKor[0].label;
    const lockedKor = defaultKor.map((item, idx) =>
      idx === 0 ? { ...item, score: -1, state: 'no' as const, locked: true, note: '수동 보정 근거' } : item,
    );
    const targetCase = makeSyntheticCausalityCase({
      evalSummary: {
        ...base.evalSummary,
        korItems: lockedKor,
      },
    });

    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockRejectedValue(new Error('rust bridge error'));

    const progress: string[] = [];
    const result = await applyCaseCausalityFromFacts(targetCase, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      onProgress: (msg) => progress.push(msg),
    });

    expect(progress.some((line) => line.includes('시간관계'))).toBe(true);
    expect(result.evalSummary.who).not.toBe('미평가');
    const keptItem = result.evalSummary.korItems?.find((item) => item.label === lockedLabel);
    expect(keptItem).toMatchObject({ score: -1, state: 'no', locked: true, note: '수동 보정 근거' });
    expect(result.evalSummary.pairEvals).toHaveLength(1);
    expect(result.evalSummary.pairEvals?.[0].term).toBe('피부 발진');
  });

  test('recomputes pair evaluations while retaining locked pair checklist items', async () => {
    const base = makeSyntheticCausalityCase();
    const facts = deriveClinicalFacts(base)!;
    const pairItem = buildDefaultKorItems(facts, base)[0];
    const lockedPairItem: CausalityChecklistItem = {
      ...pairItem,
      state: 'no',
      score: -1,
      locked: true,
      note: '쌍 수동 잠금',
    };
    const lockedPair: PairEval = {
      id: 'pair_1',
      drug: '가상약 X',
      term: '피부 발진',
      who: 'Certain (확실함)',
      kor: '12점 (Certain)',
      naranjo: '9점 (Definite)',
      ctcae: 'G1 (비중대)',
      sae: '비중대',
      outcome: '회복됨',
      source: 'rule',
      korItems: [lockedPairItem],
    };
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);

    const updated = await applyCaseCausalityFromFacts(
      makeSyntheticCausalityCase({
        evalSummary: { ...base.evalSummary, pairEvals: [lockedPair] },
      }),
      'strict',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { recomputePairs: true },
    );

    expect(updated.evalSummary.pairEvals).toHaveLength(1);
    const nextPair = updated.evalSummary.pairEvals![0];
    const retained = nextPair.korItems?.find((item) => item.label === pairItem.label);
    expect(retained?.locked).toBe(true);
    expect(retained?.note).toBe('쌍 수동 잠금');
  });

  test('selectRepresentativeCausalitySummary keeps unanimous pair, uses the highest of mixed pairs, guards Unassessable, and respects case locks', () => {
    const korItems: CausalityChecklistItem[] = [
      { label: '1. 투여 후 발현 시간관계', state: 'ok', score: 3, note: '시간 합당', locked: true },
      { label: '2. 감량 또는 중단', state: 'na', score: 0, note: '정보 부족', locked: false },
      { label: '3. 이상사례 과거력', state: 'na', score: 0, note: '정보 부족', locked: false },
      { label: '4. 병용약물', state: 'na', score: 0, note: '정보 부족', locked: false },
      { label: '5. 비약물요인', state: 'na', score: 0, note: '정보 부족', locked: false },
      { label: '6. 약물에 대해 알려진 정보', state: 'na', score: 0, note: '정보 부족', locked: false },
      { label: '7. 재투약', state: 'na', score: 0, note: '정보 부족', locked: false },
      { label: '8. 특이적인 검사', state: 'na', score: 0, note: '정보 부족', locked: false },
    ];
    const naranjoItems: CausalityChecklistItem[] = [
      { label: '1. 이전 보고 여부', state: 'ok', score: 1, note: '보고 있음', locked: false },
    ];
    const computed = {
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '3점 (Possible)',
      ctcae: 'Grade 2 · 비중대',
      emrBox: '-',
      korItems,
      naranjoItems,
    };
    const ctcaeSummary = {
      ctcae: 'Grade 2 · 비중대',
      ctcaeReason: '객관 근거',
      ctcaeSource: 'auto' as const,
    };

    const unanimous: PairEval[] = [
      { id: 'p1', drug: '가상약 A', term: '발진', who: 'Probable (상당히 확실함)', kor: '7점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복됨', source: 'rule' },
      { id: 'p2', drug: '가상약 A', term: '소양감', who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G2', sae: '비중대', outcome: '회복됨', source: 'rule' },
    ];
    const withKorLock = selectRepresentativeCausalitySummary({
      computed,
      existingLocked: { korItems, naranjoItems },
      nextPairEvals: unanimous,
      ctcaeSummary,
    });
    expect(withKorLock.who).toBe('Probable (상당히 확실함)');
    expect(withKorLock.kor).toBe('3점 (Possible)');
    expect(withKorLock.naranjo).toBe('6점 (Probable)');

    const mixed: PairEval[] = [
      unanimous[0],
      { ...unanimous[1], who: 'Possible (가능함)', kor: '3점 (Possible)' },
    ];
    const mixedSummary = selectRepresentativeCausalitySummary({
      computed,
      existingLocked: {},
      nextPairEvals: mixed,
      ctcaeSummary,
    });
    expect(mixedSummary.who).toBe('Probable (상당히 확실함)');

    const unassessableComputed = { ...computed, who: 'Unassessable (평가불가)' };
    const guarded = selectRepresentativeCausalitySummary({
      computed: unassessableComputed,
      existingLocked: {},
      nextPairEvals: [unanimous[0]],
      ctcaeSummary,
    });
    expect(guarded.who).toBe('Unassessable (평가불가)');
  });

  test('remoteEval.emrLabelAdvice가 비면 과거 앱 자동 안내만 제거하고 AI·사용자 작성값은 보존한다', async () => {
    const emptyRemote: tauriClinical.CausalityEvaluationResult = {
      policy: 'clinical',
      whoGrade: 'Probable (상당히 확실함)',
      korScore: 8,
      korGrade: 'Probable',
      naranjoScore: 6,
      naranjoGrade: 'Probable',
      ctcaeSummary: 'CTCAE 미평가 · 비중대',
      emrLabelAdvice: '',
    };
    const evalSpy = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(emptyRemote);

    for (const staleAuto of [
      '주의 경고 라벨 등록 검토 (보수적 규제 기준)',
      '임상 경과 및 재투여 여부에 따라 알레르기 라벨 판단',
    ]) {
      const base = makeSyntheticCausalityCase();
      const result = await applyCaseCausalityFromFacts(
        { ...base, evalSummary: { ...base.evalSummary, emrBox: staleAuto } },
        'clinical',
        DEFAULT_REPORT_CONFIG,
      );
      expect(result.evalSummary.emrBox, staleAuto).toBe('');
    }

    evalSpy.mockResolvedValue({ ...emptyRemote, emrLabelAdvice: '   ' });
    const base = makeSyntheticCausalityCase();
    const blankAdvice = await applyCaseCausalityFromFacts(
      { ...base, evalSummary: { ...base.evalSummary, emrBox: '주의 경고 라벨 등록 검토 (보수적 규제 기준)' } },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    expect(blankAdvice.evalSummary.emrBox).toBe('');

    evalSpy.mockResolvedValue(emptyRemote);
    const customAdvice = 'AI가 작성한 맞춤 주의 안내 (추후 재투여 전 협진 권장)';
    const kept = await applyCaseCausalityFromFacts(
      { ...base, evalSummary: { ...base.evalSummary, emrBox: customAdvice } },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    expect(kept.evalSummary.emrBox).toBe(customAdvice);

    const strictAdvice = '주의 경고 라벨 등록 검토 (보수적 규제 기준)';
    evalSpy.mockResolvedValue({ ...emptyRemote, policy: 'strict', emrLabelAdvice: strictAdvice });
    const strictResult = await applyCaseCausalityFromFacts(
      { ...base, evalSummary: { ...base.evalSummary, emrBox: customAdvice } },
      'strict',
      DEFAULT_REPORT_CONFIG,
    );
    expect(strictResult.evalSummary.emrBox).toBe(strictAdvice);
  });
});
