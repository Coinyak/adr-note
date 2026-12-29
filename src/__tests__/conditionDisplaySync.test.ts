import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConditionShiftBox } from '../components/rightpanel/ConditionShiftBox';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import {
  WHAT_IF_TERM_RECHALLENGE,
  WHAT_IF_TERM_TEMPORAL,
} from '../domain/causalityRules';
import { resolveConditionsForDisplay } from '../domain/conditionDisplay';
import { buildDynamicConditions, deriveClinicalFacts } from '../domain/evalChecklist';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, ConditionShift, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { applyEvalSummaryPatch, choosePairWho } from '../workspace/whoChoice';

const CERTAIN = 'Certain (확실함)';
const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const CONDITIONAL = 'Conditional (평가곤란)';

const RECHALLENGE_RECURRED = '재투여함 - 이상사례 재발';
const RECHALLENGE_NOT_DONE = '재투여하지 않음';

function makeCase(over: Partial<AdrCase> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'cond_sync_2nd',
    isBlank: false,
    detail: '2026-09-01 합성약 A 10mg 투여. 2026-09-29 외래에서 2주 전부터 발목 부종 확인. 감량 후 호전.',
    suspectRows: [
      {
        drug: '합성약 A',
        kpicQuery: '',
        dose: '1',
        doseNote: '10mg',
        freq: '1',
        interval: '1',
        startDate: '2026-09-01',
        endDate: '',
        indication: '합성 적응증',
        meddraCode: '',
        action: '용량감소',
        rechallenge: RECHALLENGE_NOT_DONE,
        lot: '',
      },
    ],
    concomRows: [
      {
        drug: '합성병용약 B',
        kpicQuery: '',
        dose: '1',
        doseNote: '5mg',
        freq: '1',
        interval: '1',
        startDate: '2026-09-01',
        endDate: '',
        indication: '기저질환',
        meddraCode: '',
        action: '해당사항 없음',
        note: '',
      },
    ],
    adrRows: [
      {
        term: '말초부종',
        meddra: '',
        startDate: '',
        endDate: '',
        timeNote: '',
        outcome: '회복됨',
        sae: '비중대',
        action: '',
      },
    ],
    ...over,
  };
}

function makePair(who: string, ruleWho = CONDITIONAL): PairEval {
  return {
    id: 'p1',
    term: '말초부종',
    drug: '합성약 A',
    who,
    aiWho: who,
    ruleWho,
    kor: '6점 (Probable)',
    naranjo: '5점 (Probable)',
    ctcae: '',
    sae: '비중대',
    outcome: '회복됨',
    source: 'ai',
  };
}

function withWhoAndConditions(base: AdrCase, who: string, conditions: ConditionShift[], pairWho = who): AdrCase {
  return {
    ...base,
    evalSummary: {
      ...base.evalSummary,
      who,
      pairEvals: [makePair(pairWho)],
      conditions,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('단일 경로(buildDynamicConditions) 수동 하향/복원 및 생성-화면 일치', () => {
  test('Probable → Possible → Conditional 수동 하향과 자동 등급 복원 시 생성 결과와 동일하게 일괄 갱신된다', () => {
    const base = makeCase();
    const facts = deriveClinicalFacts(base);
    const savedAtProbable = buildDynamicConditions(base, facts, PROBABLE);
    expect(savedAtProbable.some((cd) => cd.term === WHAT_IF_TERM_RECHALLENGE)).toBe(true);
    expect(savedAtProbable.some((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)).toBe(false);

    const initial = withWhoAndConditions(base, PROBABLE, savedAtProbable);

    const toPossible = applyEvalSummaryPatch(initial, { who: POSSIBLE });
    expect(resolveConditionsForDisplay(toPossible)).toEqual(buildDynamicConditions(toPossible, facts, POSSIBLE));
    expect(resolveConditionsForDisplay(toPossible).some((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)).toBe(true);
    expect(resolveConditionsForDisplay(toPossible).some((cd) => cd.term === WHAT_IF_TERM_RECHALLENGE)).toBe(false);
    expect(resolveConditionsForDisplay(toPossible).some((cd) => cd.term === '재투여 정보 확보 시')).toBe(true);

    const toConditional = choosePairWho(toPossible, 'p1', CONDITIONAL);
    expect(resolveConditionsForDisplay(toConditional)).toEqual(buildDynamicConditions(toConditional, facts, CONDITIONAL));
    expect(resolveConditionsForDisplay(toConditional).find((cd) => cd.term === WHAT_IF_TERM_TEMPORAL)?.tip).toContain(`현재 ${CONDITIONAL}`);

    const reverted = choosePairWho(toConditional, 'p1', null);
    expect(reverted.evalSummary.who).toBe(PROBABLE);
    expect(resolveConditionsForDisplay(reverted)).toEqual(buildDynamicConditions(reverted, facts, PROBABLE));
    // 원본 저장 문구는 비파괴로 보존된다.
    expect(reverted.evalSummary.conditions).toEqual(savedAtProbable);
  });

  test('applyCaseCausalityFromFacts 재실행 시 기존 자동 문구는 새 대표 등급으로 갱신되고 화면과 동일하다', async () => {
    const base = makeCase();
    const staleAuto = buildDynamicConditions(base, deriveClinicalFacts(base), CONDITIONAL);
    const existing = withWhoAndConditions(base, CONDITIONAL, staleAuto, PROBABLE);
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue({
      policy: 'clinical',
      whoGrade: CONDITIONAL,
      korScore: 4,
      korGrade: 'Possible',
      naranjoScore: 3,
      naranjoGrade: 'Possible',
      ctcaeSummary: 'CTCAE 미평가 · 비중대',
      emrLabelAdvice: '',
    });

    const evaluated = await applyCaseCausalityFromFacts(existing, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(evaluated.evalSummary.who).toBe(PROBABLE);
    expect(evaluated.evalSummary.conditions).toEqual(
      buildDynamicConditions(evaluated, deriveClinicalFacts(evaluated), PROBABLE),
    );
    expect(resolveConditionsForDisplay(evaluated)).toEqual(evaluated.evalSummary.conditions);
  });

  test('ConditionShiftBox 렌더링 결과가 buildDynamicConditions 결과와 일치한다', () => {
    const base = makeCase();
    const staleAuto = buildDynamicConditions(base, deriveClinicalFacts(base), PROBABLE);
    const downgraded = withWhoAndConditions(base, POSSIBLE, staleAuto);

    render(React.createElement(ConditionShiftBox, { curCase: downgraded }));
    expect(screen.queryByText(WHAT_IF_TERM_RECHALLENGE)).not.toBeInTheDocument();
    expect(screen.getByText(WHAT_IF_TERM_TEMPORAL)).toBeInTheDocument();
    expect(screen.getByText(/현재 Possible \(가능함\)/)).toBeInTheDocument();
    expect(screen.getByText('Possible (가능함) 유지·하향')).toBeInTheDocument();
  });
});

describe('병용약·재투여 반례 (저장 한글 문구 역추론 금지)', () => {
  test('재투여 재발이 구조화 사실에 있으면 저장된 병용 문구에 Probable이 없어도 재발 기준으로 표시한다', () => {
    const base = makeCase();
    const recurred = makeCase({
      suspectRows: [{ ...base.suspectRows[0], rechallenge: RECHALLENGE_RECURRED }],
    });
    const staleWithoutProbable: ConditionShift[] = [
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
    ];

    const asProbable = withWhoAndConditions(recurred, PROBABLE, staleWithoutProbable);
    expect(resolveConditionsForDisplay(asProbable)).toEqual([
      {
        term: '병용약(합성병용약 B) 상호작용·감별',
        tip: '병용 투여된 합성병용약 B 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.',
        result: 'Probable (상당히 확실함) 유지·하향 검토',
      },
    ]);

    const asCertain = withWhoAndConditions(recurred, CERTAIN, staleWithoutProbable);
    expect(resolveConditionsForDisplay(asCertain)[0].result).toBe('Probable (상당히 확실함) 검토');

    const asPossible = withWhoAndConditions(recurred, POSSIBLE, staleWithoutProbable);
    expect(resolveConditionsForDisplay(asPossible).find((cd) => cd.term.startsWith('병용약('))?.result).toBe(
      '주 의심약 단일 설명력 약화 (하향 검토)',
    );
    expect(resolveConditionsForDisplay(asPossible).some((cd) => cd.term === '재투여 정보 확보 시')).toBe(false);
  });

  test('재투여 미시행이면 저장된 병용 문구에 Probable이 있어도 재발로 역추론하지 않는다', () => {
    const base = makeCase();
    const staleWithProbable: ConditionShift[] = [
      {
        term: '병용약(합성병용약 B) 상호작용·감별',
        tip: '병용 투여된 합성병용약 B 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.',
        result: 'Probable (상당히 확실함) 검토',
      },
    ];

    const asProbable = withWhoAndConditions(base, PROBABLE, staleWithProbable);
    const shown = resolveConditionsForDisplay(asProbable);
    expect(shown.find((cd) => cd.term.startsWith('병용약('))?.result).toBe('Possible (가능함)로 하향 검토');
    const rechallengeRows = shown.filter((cd) => cd.term.includes('재투여'));
    expect(rechallengeRows).toHaveLength(1);
    expect(shown.some((cd) => cd.term === '재투여 정보 확보 시')).toBe(false);
    const [merged] = rechallengeRows;
    expect(merged.term).toBe(WHAT_IF_TERM_RECHALLENGE);
    expect(merged.tip).toContain(`현재 ${PROBABLE}`);
    expect(merged.tip).toContain('미충족: ');
    expect(merged.tip).toContain('재투여 시 재발 확인');
    expect(merged.tip).toContain('Naranjo +2/-1');
    expect(merged.tip).toContain('재발 없음 시 Unlikely 검토');
    expect(merged.result).toBe(CERTAIN);
  });

  test('구조화 사실이 없는 빈 사례에서는 저장된 자동 문구를 추론으로 덮어쓰지 않고 거짓 현재 등급만 제거한다', () => {
    const blank = createBlankCase();
    const staleWhatIf: ConditionShift[] = [
      {
        term: WHAT_IF_TERM_TEMPORAL,
        tip: '현재 Conditional (평가곤란) · 미충족: 발현일과 투약 시작일의 명시적 선후관계',
        result: 'Possible (가능함) — 중단 후 호전·대체원인 배제 시 Probable 검토',
      },
    ];
    const unjudgedBlank: AdrCase = {
      ...blank,
      evalSummary: { ...blank.evalSummary, who: '미평가', conditions: staleWhatIf },
    };
    const shown = resolveConditionsForDisplay(unjudgedBlank, null);
    expect(shown).toHaveLength(1);
    expect(shown[0].tip).toBe('미충족: 발현일과 투약 시작일의 명시적 선후관계');
  });

  test('사용자 작성 문구와 미매칭 고정 포맷은 그대로 보존한다', () => {
    const base = makeCase();
    const custom: ConditionShift[] = [
      {
        term: WHAT_IF_TERM_TEMPORAL,
        tip: '현재 상태 관찰 중 · 미충족: 별도 메모',
        result: '임상 검토 유지',
      },
      {
        term: '병용약(합성병용약 B) 상호작용·감별',
        tip: '병용 투여된 합성병용약 B 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.',
        result: '담당자 직접 결론',
      },
    ];
    const c = withWhoAndConditions(base, CERTAIN, custom);
    expect(resolveConditionsForDisplay(c)).toEqual(custom);
  });
});
