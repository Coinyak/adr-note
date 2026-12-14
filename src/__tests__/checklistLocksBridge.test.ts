
import { type ClinicalFactsPayload } from '../services/tauri/clinical';
import { evaluateCausalitySafe } from '../services/tauri/clinical';import { afterEach, describe, expect, test, vi } from 'vitest';


const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}));


const facts: ClinicalFactsPayload = {
  temporalOk: true,
  dechallengeImproved: true,
  priorExposureAdr: null,
  concomCanExplain: false,
  nonDrugExplain: false,
  labelStatus: 'labeled',
  rechallengeRecurred: null,
  specificTestPositive: null,
  placeboRecurred: null,
  toxicLevelDetected: null,
  doseDependent: null,
  objectiveEvidence: true,
  delayedAfterStop: false,
  firstDoseIrr: false,
  ctcaeGrade: 2,
  saeHospitalization: false,
  saeMedicallyImportant: false,
};

const remoteResult = {
  policy: 'clinical',
  whoGrade: 'Possible (가능함)',
  korScore: 1,
  korGrade: 'Possible',
  korItems: [],
  naranjoScore: 1,
  naranjoGrade: 'Possible',
  naranjoItems: [],
  ctcaeSummary: 'CTCAE G2',
  emrLabelAdvice: '',
};

describe('evaluateCausalitySafe lock payload', () => {
  afterEach(() => {
    mockInvoke.mockReset();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  test('desktop call forwards only locked checklist items as existingLocked', async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    mockInvoke.mockResolvedValue(remoteResult);
    await evaluateCausalitySafe(facts, 'clinical', {
      korItems: [
        { label: '1. 시간적 선후관계', state: 'no', score: -3, note: '잠금 메모', locked: true },
        { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '열린 문항', locked: false },
      ],
      naranjoItems: [
        { label: '10. 객관적 증거', state: 'ok', score: 1, note: '나란조 잠금', locked: true },
      ],
    });
    expect(mockInvoke).toHaveBeenCalledWith('evaluate_causality_cmd', {
      facts,
      policy: 'clinical',
      existingLocked: {
        korItems: [
          { label: '1. 시간적 선후관계', state: 'no', score: -3, note: '잠금 메모', locked: true },
        ],
        naranjoItems: [
          { label: '10. 객관적 증거', state: 'ok', score: 1, note: '나란조 잠금', locked: true },
        ],
      },
    });
  });

  test('omitting the third argument keeps the previous null payload', async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    mockInvoke.mockResolvedValue(remoteResult);
    await evaluateCausalitySafe(facts, 'clinical');
    expect(mockInvoke).toHaveBeenCalledWith('evaluate_causality_cmd', {
      facts,
      policy: 'clinical',
      existingLocked: null,
    });
  });

  test('web fallback returns null without invoking the desktop command', async () => {
    await expect(evaluateCausalitySafe(facts, 'clinical')).resolves.toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
