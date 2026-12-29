import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { RightPanel } from '../components/RightPanel';
import { createBlankCase, DEFAULT_REPORT_CONFIG, SAMPLE_CASES } from '../data/seedCases';
import {
  buildTemporalWhatIfMatrix,
  WHAT_IF_TERM_DECHALLENGE_EXCL,
  WHAT_IF_TERM_RECHALLENGE,
  WHAT_IF_TERM_TEMPORAL,
} from '../domain/causalityRules';
import { resolveConditionsForDisplay } from '../domain/conditionDisplay';
import { buildDynamicConditions, deriveClinicalFacts } from '../domain/evalChecklist';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, ConditionShift, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { applyEvalSummaryPatch, choosePairWho } from '../workspace/whoChoice';

const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const CONDITIONAL = 'Conditional (평가곤란)';
const CERTAIN = 'Certain (확실함)';
const UNLIKELY = 'Unlikely (가능성 적음)';
const UNASSESSABLE = 'Unassessable (평가불가)';

function makeFacts(over: Partial<NonNullable<ReturnType<typeof deriveClinicalFacts>>> = {}) {
  return {
    temporalOk: null,
    temporalState: 'plausible_window_only' as const,
    dechallengeImproved: null,
    priorExposureAdr: null,
    concomCanExplain: null,
    nonDrugExplain: null,
    labelStatus: 'unknown' as const,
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

function makeCase(over: Partial<AdrCase> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'cond_sync_synth',
    isBlank: false,
    detail: '2026-09-01 합성약 A 10mg 투여. 2026-09-29 외래에서 2주 전부터 발목 부종 확인. 감량 후 호전.',
    suspectRows: [{
      drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '10mg', freq: '1', interval: '1',
      startDate: '2026-09-01', endDate: '', indication: '합성 적응증', meddraCode: '',
      action: '용량감소', rechallenge: '재투여하지 않음', lot: '',
    }],
    concomRows: [{
      drug: '합성병용약 B', kpicQuery: '', dose: '1', doseNote: '5mg', freq: '1', interval: '1',
      startDate: '2026-09-01', endDate: '', indication: '기저질환', meddraCode: '',
      action: '해당사항 없음', note: '',
    }],
    adrRows: [{
      term: '말초부종', meddra: '', startDate: '', endDate: '', timeNote: '',
      outcome: '회복됨', sae: '비중대', action: '',
    }],
    ...over,
  };
}

const noop = () => {};
const BASE_PANEL_PROPS = {
  curStep: 3 as const,
  policy: 'clinical' as const,
  onChangePolicy: noop,
  customDict: [],
  setStep: noop,
  onClose: noop,
  onRunEdit: noop,
  onRunReview: noop,
  onOpenReportConfig: noop,
  onOpenEvalModal: noop,
  onOpenRefModal: noop,
  onApplyFix: noop,
  onUndoFix: noop,
  onApplyAllFixes: noop,
  onUndoAllFixes: noop,
  onApplyProposal: noop,
  onRejectProposal: noop,
  onAddDictWord: noop,
  onApplySafeAbbr: noop,
  onAskDoubt: noop,
  onToggleDoubt: noop,
  onApplyMeddraTerm: noop,
  onCopyText: noop,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('buildTemporalWhatIfMatrix 현재 등급 기준 및 도달 목표 제외', () => {
  test('판정이 없으면(미평가/빈 값) 거짓 현재 등급이나 조건을 만들지 않는다', () => {
    expect(buildTemporalWhatIfMatrix(makeFacts(), '미평가')).toEqual([]);
    expect(buildTemporalWhatIfMatrix(makeFacts(), '')).toEqual([]);
  });

  test('Conditional에서는 Possible/Probable 상향 조건을, Possible에서는 이미 도달한 Possible을 재제안하지 않는다', () => {
    const condRows = buildTemporalWhatIfMatrix(makeFacts(), CONDITIONAL);
    expect(condRows).toHaveLength(1);
    expect(condRows[0]).toMatchObject({ condition: WHAT_IF_TERM_TEMPORAL, current: CONDITIONAL });
    expect(condRows[0].ifSatisfied).toContain('Possible');

    const possRows = buildTemporalWhatIfMatrix(makeFacts(), POSSIBLE);
    expect(possRows).toHaveLength(1);
    expect(possRows[0].current).toBe(POSSIBLE);
    expect(possRows[0].ifSatisfied).not.toContain('Possible');
    expect(possRows[0].ifSatisfied).toContain('Probable');

    const possReady = buildTemporalWhatIfMatrix(
      makeFacts({ dechallengeImproved: true, concomCanExplain: false, nonDrugExplain: false }),
      POSSIBLE,
    );
    expect(possReady[0].ifSatisfied).toBe(PROBABLE);
  });

  test('Probable에서는 Possible/Probable을 다시 제안하지 않고 Certain 조건만 남긴다', () => {
    const rows = buildTemporalWhatIfMatrix(makeFacts(), PROBABLE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      condition: WHAT_IF_TERM_RECHALLENGE,
      current: PROBABLE,
      ifSatisfied: CERTAIN,
    });
    expect(rows[0].missingCriteria).toContain('발현일과 투약 시작일의 명시적 선후관계');
    expect(buildTemporalWhatIfMatrix(makeFacts({ rechallengeRecurred: true }), PROBABLE)).toEqual([]);
  });

  test('Certain에서는 더 높은 등급을 다시 제안하지 않고 한글 전용 표기도 인식한다', () => {
    expect(buildTemporalWhatIfMatrix(makeFacts({ temporalOk: true }), CERTAIN)).toEqual([]);
    expect(buildTemporalWhatIfMatrix(makeFacts({ temporalOk: true }), '확실함')).toEqual([]);
    const korProbable = buildTemporalWhatIfMatrix(makeFacts({ temporalOk: true }), '상당히 확실함');
    expect(korProbable).toHaveLength(1);
    expect(korProbable[0]).toMatchObject({ current: '상당히 확실함', ifSatisfied: CERTAIN });
  });
});

describe('buildDynamicConditions 및 AI 평가 직후 대표 등급 일치', () => {
  test('판정이 없으면 거짓 현재 등급 문구를 생성하지 않는다', () => {
    const conditions = buildDynamicConditions(makeCase(), makeFacts());
    expect(conditions.some((cd) => cd.tip.startsWith('현재 '))).toBe(false);
    expect(conditions.find((cd) => cd.term.includes('병용약('))?.result).not.toContain('Possible (가능함) 유지');
  });

  test('AI 평가 직후 대표 등급(Probable)이 규칙 등급(Conditional)과 달라도 변동 조건이 대표 등급과 일치한다', async () => {
    const base = makeCase();
    const aiPair: PairEval = {
      id: 'ai_pair_0_말초부종', term: '말초부종', drug: '합성약 A', who: PROBABLE, aiWho: PROBABLE,
      kor: '6점 (Probable)', naranjo: '5점 (Probable)', ctcae: '', sae: '비중대', outcome: '회복됨', source: 'ai',
    };
    const withAiPair = { ...base, evalSummary: { ...base.evalSummary, who: PROBABLE, pairEvals: [aiPair], conditions: [] } };
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue({
      policy: 'clinical', whoGrade: CONDITIONAL, korScore: 4, korGrade: 'Possible',
      naranjoScore: 3, naranjoGrade: 'Possible', ctcaeSummary: 'CTCAE 미평가 · 비중대', emrLabelAdvice: '',
    });

    const evaluated = await applyCaseCausalityFromFacts(withAiPair, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(evaluated.evalSummary.who).toBe(PROBABLE);
    const whatIf = evaluated.evalSummary.conditions.filter((cd) => cd.tip.startsWith('현재 '));
    expect(whatIf.some((cd) => cd.tip.includes(CONDITIONAL))).toBe(false);
    expect(whatIf.some((cd) => cd.tip.startsWith(`현재 ${PROBABLE}`))).toBe(true);
    expect(evaluated.evalSummary.conditions.some((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)).toBe(false);
    expect(evaluated.evalSummary.conditions.some((cd) => cd.term === WHAT_IF_TERM_RECHALLENGE)).toBe(true);
  });

  test('Certain 등급에서는 재투여 정보 확보 시 문구가 Certain 상향을 다시 제안하지 않는다', () => {
    const base = makeCase();
    const c = makeCase({ evalSummary: { ...base.evalSummary, who: CERTAIN } });
    const rechallenge = buildDynamicConditions(c, makeFacts({ temporalOk: true })).find((cd) => cd.term === '재투여 정보 확보 시');
    expect(rechallenge).toBeDefined();
    expect(rechallenge?.result).not.toContain('Certain 상향');
    expect(rechallenge?.tip).not.toContain('Certain 상향');
  });
});

describe('수동 변경 및 저장된 이전 결과 표시 경로', () => {
  const staleConditions: ConditionShift[] = [
    {
      term: '병용약(합성병용약 B) 상호작용·감별',
      tip: '병용 투여된 합성병용약 B 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.',
      result: 'Possible (가능함) 유지·하향',
    },
    {
      term: '재투여 정보 확보 시',
      tip: '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 WHO-UMC Certain 상향 또는 Naranjo +2/-1 변동됩니다.',
      result: 'Certain 상향 또는 Unlikely 검토',
    },
    {
      term: WHAT_IF_TERM_TEMPORAL,
      tip: '현재 Conditional (평가곤란) · 미충족: 발현일과 투약 시작일의 명시적 선후관계, 중단·감량 후 호전 확인, 재투여 시 재발 확인',
      result: 'Possible (가능함) — 중단 후 호전·대체원인 배제 시 Probable 검토',
    },
  ];

  test('저장된 이전 결과의 현재 등급이 대표 등급(Probable)과 다르면 표시 시점에 현재 등급과 목표를 맞춘다', () => {
    const base = makeCase();
    const saved = makeCase({ evalSummary: { ...base.evalSummary, who: PROBABLE, conditions: staleConditions } });
    const shown = resolveConditionsForDisplay(saved);
    expect(shown.some((cd) => cd.tip.includes(`현재 ${CONDITIONAL}`))).toBe(false);
    expect(shown.some((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)).toBe(false);
    expect(shown.find((cd) => cd.term === WHAT_IF_TERM_RECHALLENGE)?.tip).toContain(`현재 ${PROBABLE}`);
    expect(shown.find((cd) => cd.term === WHAT_IF_TERM_RECHALLENGE)?.result).toBe(CERTAIN);
    expect(shown.find((cd) => cd.term.includes('병용약('))?.result).toBe('Possible (가능함)로 하향 검토');
  });

  test('applyEvalSummaryPatch와 choosePairWho로 등급을 바꿨다 되돌려도 화면이 일치하고 저장 문구는 비파괴 보존된다', () => {
    const base = makeCase();
    const pair: PairEval = {
      id: 'p1', term: '말초부종', drug: '합성약 A', who: PROBABLE, aiWho: PROBABLE, ruleWho: CONDITIONAL,
      kor: '6점 (Probable)', naranjo: '5점 (Probable)', ctcae: '', sae: '비중대', outcome: '회복됨', source: 'ai',
    };
    const initial = makeCase({ evalSummary: { ...base.evalSummary, who: PROBABLE, pairEvals: [pair], conditions: staleConditions } });

    const toCertain = applyEvalSummaryPatch(initial, { who: CERTAIN });
    const certainShown = resolveConditionsForDisplay(toCertain);
    expect(certainShown.some((cd) => [WHAT_IF_TERM_TEMPORAL, WHAT_IF_TERM_DECHALLENGE_EXCL, WHAT_IF_TERM_RECHALLENGE].includes(cd.term))).toBe(false);
    expect(certainShown.find((cd) => cd.term === '재투여 정보 확보 시')?.result).toBe('재발 없음 시 Unlikely 검토');
    expect(toCertain.evalSummary.conditions).toEqual(staleConditions);

    const backToConditional = choosePairWho(initial, 'p1', CONDITIONAL);
    expect(resolveConditionsForDisplay(backToConditional).find((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)?.tip).toContain(`현재 ${CONDITIONAL}`);

    const toUnlikely = applyEvalSummaryPatch(initial, { who: UNLIKELY });
    const unlikelyShown = resolveConditionsForDisplay(toUnlikely);
    expect(unlikelyShown.find((cd) => cd.term === '재투여 정보 확보 시')?.result).toBe('재발 확인 시 Certain 상향 검토');
    expect(unlikelyShown.find((cd) => cd.term.includes('병용약('))?.result).toBe('주 의심약 단일 설명력 약화 (하향 검토)');
  });

  test('판정이 없는(미평가) 저장 문서는 거짓 현재 등급 접두사를 숨기고 미충족 정보만 보존한다', () => {
    const base = makeCase();
    const unjudged = makeCase({ evalSummary: { ...base.evalSummary, who: '미평가', conditions: staleConditions } });
    const temporal = resolveConditionsForDisplay(unjudged).find((cd) => cd.term === WHAT_IF_TERM_TEMPORAL);
    expect(temporal?.tip).not.toContain('현재 ');
    expect(temporal?.tip).toContain('미충족: 발현일과 투약 시작일의 명시적 선후관계');

    const unassessable = makeCase({ evalSummary: { ...base.evalSummary, who: UNASSESSABLE, conditions: staleConditions } });
    const shown = resolveConditionsForDisplay(unassessable);
    expect(shown.find((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)?.tip).toContain(`현재 ${UNASSESSABLE}`);
    expect(shown.find((cd) => cd.term.includes('병용약('))?.result).toBe('주 의심약 단일 설명력 약화 (하향 검토)');
  });

  test('시드 문구와 사용자가 직접 수정한 조건 문구는 덮어쓰거나 삭제하지 않는다', () => {
    const seedCase: AdrCase = { ...SAMPLE_CASES[0], evalSummary: { ...SAMPLE_CASES[0].evalSummary, who: CERTAIN } };
    expect(resolveConditionsForDisplay(seedCase)).toEqual(SAMPLE_CASES[0].evalSummary.conditions);

    const customEdited: ConditionShift[] = [
      { term: WHAT_IF_TERM_TEMPORAL, tip: '사용자가 직접 작성한 검토 메모', result: '임상팀 회의 후 확정' },
      { term: '재투여 정보 확보 시', tip: '내부 지침 기준 재투여 메모', result: '담당 전문의 상의' },
      { term: '병용약(합성병용약 B) 상호작용·감별', tip: '병용약 B 관련 사용자 직접 분석', result: '유지 권고' },
      { term: WHAT_IF_TERM_RECHALLENGE, tip: '현재 Probable (상당히 확실함) · 미충족: 재투여 시 재발 확인', result: '사용자 수정 목표' },
    ];
    const base = makeCase();
    const shown = resolveConditionsForDisplay(makeCase({ evalSummary: { ...base.evalSummary, who: CERTAIN, conditions: customEdited } }));
    expect(shown).toHaveLength(4);
    expect(shown.slice(0, 3)).toEqual(customEdited.slice(0, 3));
    expect(shown[3].result).toBe('사용자 수정 목표');
    expect(shown[3].tip).not.toContain(`현재 ${PROBABLE}`);
  });

  test('RightPanel 화면에서 WHO-UMC 대표 등급과 변동 조건의 현재 등급이 일치한다', () => {
    const base = makeCase();
    const saved = makeCase({ evalSummary: { ...base.evalSummary, who: PROBABLE, conditions: staleConditions } });
    render(React.createElement(RightPanel, { ...BASE_PANEL_PROPS, curCase: saved }));
    expect(screen.getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent(PROBABLE);
    expect(screen.queryByText(/현재 Conditional/)).not.toBeInTheDocument();
    expect(screen.getByText(/현재 Probable \(상당히 확실함\)/)).toBeInTheDocument();
    expect(screen.getByText(CERTAIN)).toBeInTheDocument();
  });
});
