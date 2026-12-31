import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type {
  AdrCase,
  CausalityChecklistItem,
  EvalCheckState,
  ExistingLockedItems,
  PolicyMode,
  WhoCheckItem,
} from '../types/adr';
import { getSeedWhoChecks } from '../data/seedWhoChecks';
import { ruleItemContext } from './ruleItemEvidence';
import { extractWhoKey } from './evalChecklistOpinion';
import { buildWhoChecksFromKorItems } from './whoEvidence';
import { deriveClinicalFacts } from './temporalFacts';
import {
  computeCtcaeSummary,
  computeDataSufficiency,
  computeEmrLabelAdvice,
  computeWhoGrade,
  effectiveTemporalOk,
  formatKorSummary,
  formatNaranjoSummary,
  resolveTemporalState,
} from './causalityRules';
export { buildDynamicConditions } from './conditionDisplay';
export { formatKorSummary, formatNaranjoSummary, shortCtcaeLabel, shortNaranjoScore } from './causalityRules';
export { extractWhoKey, formatCausalityScaleSummary, reconcileOpinionCausality, shortWhoLabel } from './evalChecklistOpinion';
export { deriveClinicalFacts, deriveClinicalFactsForPair, deriveDechallengeImproved, hasExplicitRecoveryEvidence, hasNoLocalTreatmentRecord, selectPairScopedDetail } from './temporalFacts';
export { extractClauseAncReading, hasObjectiveSevereEvidence, inferObjectiveCtcaeFromCase, buildDefaultCtcaeGrades, buildDefaultSaeItems, reconcileAdrSeverity, reconcileOpinionSeverity } from './severityInference';

export const WHO_SELECT_OPTIONS = [
  '미평가',
  'Certain (확실함)',
  'Probable (상당히 확실함)',
  'Possible (가능함)',
  'Unlikely (가능성 적음)',
  'Conditional (평가곤란)',
  'Unassessable (평가불가)',
] as const;

const WHO_KEY_TO_OPTION: Record<string, string> = {
  Certain: 'Certain (확실함)',
  Probable: 'Probable (상당히 확실함)',
  Possible: 'Possible (가능함)',
  Unlikely: 'Unlikely (가능성 적음)',
  Conditional: 'Conditional (평가곤란)',
  Unassessable: 'Unassessable (평가불가)',
};

export interface ScoreItemSpec {
  label: string;
  okScore: number;
  noScore: number;
}

export const KOR_SCORE_SPEC: ScoreItemSpec[] = [
  { label: '1. 시간적 선후관계', okScore: 3, noScore: -3 },
  { label: '2. 감량 또는 중단', okScore: 3, noScore: -2 },
  { label: '3. 이상사례 과거력', okScore: 1, noScore: -1 },
  { label: '4. 병용약물', okScore: 2, noScore: -3 },
  { label: '5. 비약물요인', okScore: 1, noScore: -1 },
  { label: '6. 약물에 대해 알려진 정보', okScore: 3, noScore: 0 },
  { label: '7. 재투약', okScore: 3, noScore: -2 },
  { label: '8. 특이적인 검사', okScore: 3, noScore: -1 },
];

export const NARANJO_SCORE_SPEC: ScoreItemSpec[] = [
  { label: '1. 기존 보고 여부', okScore: 1, noScore: 0 },
  { label: '2. 의심약 투여 후 발생', okScore: 2, noScore: -1 },
  { label: '3. 중단/길항제 후 호전', okScore: 1, noScore: 0 },
  { label: '4. 재투여 시 재발', okScore: 2, noScore: -1 },
  { label: '5. 대체 원인 존재 여부', okScore: 2, noScore: -1 },
  { label: '6. 위약 투여 시 재발', okScore: 1, noScore: -1 },
  { label: '7. 혈중 독성 농도', okScore: 1, noScore: 0 },
  { label: '8. 용량/속도 반응', okScore: 1, noScore: 0 },
  { label: '9. 과거 유사 반응', okScore: 1, noScore: 0 },
  { label: '10. 객관적 증거', okScore: 1, noScore: 0 },
];

export function formatWhoLabelFromKey(key: string): string {
  return WHO_KEY_TO_OPTION[key] || '미평가';
}

export function normalizeWhoSelectValue(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key ? formatWhoLabelFromKey(key) : '미평가';
}

export function cycleCheckState(state: EvalCheckState): EvalCheckState {
  if (state === 'ok') return 'no';
  if (state === 'no') return 'na';
  return 'ok';
}

/** 공식 8/10 문항을 모두 미응답·빈 메모 상태로 생성한다. */
export function buildUnansweredChecklistItems(kind: 'kor' | 'naranjo'): CausalityChecklistItem[] {
  const specs = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  return specs.map((sp) => ({
    label: sp.label,
    state: 'na',
    score: 0,
    note: '',
    locked: false,
    unanswered: true,
    okScore: sp.okScore,
    noScore: sp.noScore,
  }));
}

/** 저장된 부분 문항 배열을 공식 8/10 문항 순서로 채워 빈 슬롯을 미응답 행으로 보전한다. */
export function ensureAllChecklistSlots(
  items: readonly CausalityChecklistItem[],
  kind: 'kor' | 'naranjo',
): CausalityChecklistItem[] {
  const specs = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  const bySlot = new Map<number, CausalityChecklistItem>();
  for (const item of items) {
    const slot = Number.parseInt(item.label, 10);
    if (Number.isInteger(slot) && slot >= 1 && slot <= specs.length && !bySlot.has(slot)) {
      bySlot.set(slot, item);
    }
  }
  return specs.map((sp, idx) => (
    bySlot.get(idx + 1) ?? {
      label: sp.label,
      state: 'na',
      score: 0,
      note: '',
      locked: false,
      unanswered: true,
      okScore: sp.okScore,
      noScore: sp.noScore,
    }
  ));
}

function normalizeState(raw?: string): EvalCheckState {
  if (raw === 'ok' || raw === 'no' || raw === 'na') return raw;
  return 'na';
}

export function enrichChecklistItems(
  items: CausalityChecklistItem[],
  kind: 'kor' | 'naranjo'
): CausalityChecklistItem[] {
  const specList = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  return items.map((item, idx) => {
    const prefix = item.label.split('.')[0]?.trim();
    const matchedSpec =
      specList.find((sp) => sp.label === item.label || (prefix && sp.label.startsWith(`${prefix}.`))) ||
      specList[idx];
    return {
      label: item.label || matchedSpec?.label || `항목 ${idx + 1}`,
      state: normalizeState(item.state),
      score: typeof item.score === 'number' ? item.score : 0,
      note: item.note || '',
      locked: Boolean(item.locked),
      ...(item.unanswered ? { unanswered: true } : {}),
      okScore: item.okScore ?? matchedSpec?.okScore ?? 1,
      noScore: item.noScore ?? matchedSpec?.noScore ?? 0,
    };
  });
}

/** 새로 계산한 문항에 이전의 잠금 문항(점수·메모·상태)을 덮어씌운다. */
export function mergeLockedChecklistItems(
  generated: CausalityChecklistItem[],
  previous?: CausalityChecklistItem[]
): CausalityChecklistItem[] {
  if (!previous?.length) return generated;
  return generated.map((item) => {
    const prefix = item.label.split('.')[0]?.trim();
    const locked = previous.find(
      (old) =>
        old.locked &&
        (old.label === item.label || (prefix ? old.label.startsWith(`${prefix}.`) : false)),
    );
    if (!locked) return item;
    const { unanswered: _baseUnanswered, ...baseRest } = item;
    const { unanswered: lockedUnanswered, ...lockedRest } = locked;
    return { ...baseRest, ...lockedRest, locked: true, ...(lockedUnanswered ? { unanswered: true } : {}) };
  });
}

export function buildDefaultKorItems(
  facts?: ClinicalFactsPayload | null,
  curCase?: AdrCase
): CausalityChecklistItem[] {
  if (!facts) {
    return KOR_SCORE_SPEC.map((sp) => ({
      label: sp.label,
      state: 'na',
      score: 0,
      note: '작성·리뷰 후 판정 (0)',
      locked: false,
      okScore: sp.okScore,
      noScore: sp.noScore,
    }));
  }
  const ctx = ruleItemContext(curCase);
  const make = (
    idx: number,
    state: EvalCheckState,
    score: number,
    note: string
  ): CausalityChecklistItem => ({
    label: KOR_SCORE_SPEC[idx].label,
    state,
    score,
    note,
    locked: false,
    okScore: KOR_SCORE_SPEC[idx].okScore,
    noScore: KOR_SCORE_SPEC[idx].noScore,
  });

  const temporalOk = effectiveTemporalOk(facts);
  const t =
    temporalOk === true
      ? make(0, 'ok', 3, `${ctx.suspectNames} 투약 후 ${ctx.adrNames} 발현으로 시간적 선후관계 타당 (+3)`)
      : temporalOk === false
        ? make(0, 'no', -3, '투약 전 발현 등 선후관계 모순 (-3)')
        : make(0, 'na', 0, '선후관계 정보 없음 (0)');
  const isDoseReductionOnly = facts.discontinuationImproved !== true && facts.doseDependent === true;
  const dechActionLabel = isDoseReductionOnly
    ? '용량감소'
    : facts.discontinuationImproved === true || facts.discontinuationImproved === undefined
      ? (ctx.firstAction || '투여중지')
      : '감량·중단';
  const d = ctx.noDechallenge
    ? make(1, 'na', 0, `${ctx.noDechallenge} (0)`)
    : facts.dechallengeImproved === true
      ? make(1, 'ok', 3, `${dechActionLabel} 후 ${ctx.outcomeText || '임상적 호전'} (+3)`)
      : facts.dechallengeImproved === false
        ? make(1, 'no', -2, '감량/중단과 무관한 경과 (-2)')
        : make(1, 'na', 0, `${ctx.firstAction || '감량·중단'} 미시행 또는 중단 후 경과 불명확 (0)`);
  const p =
    facts.priorExposureAdr === true
      ? make(2, 'ok', 1, '동일/유사 약물 과거 이상사례 경험 (+1)')
      : facts.priorExposureAdr === false
        ? make(2, 'no', -1, '동일/유사 약물 과거 이상사례 없음 (-1)')
        : make(2, 'na', 0, '과거 동일/유사 약물 이상사례 정보 없음 (0)');
  const c =
    facts.concomCanExplain === false
      ? make(3, 'ok', 2, '병용약물 단독으로 설명 불가 (+2)')
      : facts.concomCanExplain === true
        ? make(3, 'no', -3, '병용약물 단독으로 설명 가능 (-3)')
        : make(
            3,
            'na',
            0,
            ctx.concomNames
              ? `병용약(${ctx.concomNames}) 가능성 감별 필요${ctx.concomNote ? ` (${ctx.concomNote})` : ''} (0)`
              : '병용약 설명 정보 부족/불명확 (0)'
          );
  const nd =
    facts.nonDrugExplain === false
      ? make(4, 'ok', 1, `비약물요인(기저질환 등)만으로 ${ctx.adrNames} 설명 어려움 (+1)`)
      : facts.nonDrugExplain === true
        ? make(4, 'no', -1, '비약물요인으로 설명 가능 (-1)')
        : make(4, 'na', 0, '비약물요인 정보 없음 (0)');
  const l =
    facts.labelStatus === 'labeled'
      ? make(5, 'ok', 3, `${ctx.evidenceSources || '허가사항(라벨/KPIC)'}에 반영됨 (+3)`)
      : facts.labelStatus === 'case_report'
        ? make(5, 'ok', 2, '허가사항 미반영이나 증례보고 존재 (+2)')
        : make(5, 'na', 0, '허가사항·문헌 근거 미조회 또는 알려진 바 없음 (0)');
  const r =
    facts.rechallengeRecurred === true
      ? make(6, 'ok', 3, `${ctx.suspectNames} 재투여 시 동일 ${ctx.adrNames} 재발 (+3)`)
      : facts.rechallengeRecurred === false
        ? make(6, 'no', -2, `재투여(${ctx.rechallengeText || '완료'}) 시 재발하지 않음 (-2)`)
        : make(6, 'na', 0, '재투여 미시행 또는 정보 없음 (0)');
  const sp =
    facts.specificTestPositive === true
      ? make(7, 'ok', 3, '특이 검사(유발/혈중농도) 양성 (+3)')
      : facts.specificTestPositive === false
        ? make(7, 'no', -1, '특이 검사 음성 (-1)')
        : make(7, 'na', 0, '특이 유발검사·혈중농도 측정 미시행 (0)');

  return [t, d, p, c, nd, l, r, sp];
}

export function buildDefaultNaranjoItems(
  facts?: ClinicalFactsPayload | null,
  curCase?: AdrCase
): CausalityChecklistItem[] {
  if (!facts) {
    return NARANJO_SCORE_SPEC.map((sp) => ({
      label: sp.label,
      state: 'na',
      score: 0,
      note: '작성·리뷰 후 판정 (0)',
      locked: false,
      okScore: sp.okScore,
      noScore: sp.noScore,
    }));
  }
  const ctx = ruleItemContext(curCase);
  const make = (
    idx: number,
    state: EvalCheckState,
    score: number,
    note: string
  ): CausalityChecklistItem => ({
    label: NARANJO_SCORE_SPEC[idx].label,
    state,
    score,
    note,
    locked: false,
    okScore: NARANJO_SCORE_SPEC[idx].okScore,
    noScore: NARANJO_SCORE_SPEC[idx].noScore,
  });

  const q1 =
    facts.labelStatus === 'labeled' || facts.labelStatus === 'case_report'
      ? make(0, 'ok', 1, `${ctx.evidenceSources || '허가사항·문헌'}에 기존 보고 존재 (+1)`)
      : make(0, 'na', 0, '모름/문헌 확인 전 (0)');
  const temporalOk = effectiveTemporalOk(facts);
  const q2 = temporalOk === true
    ? make(1, 'ok', 2, `${ctx.suspectNames} 투여 후 ${ctx.adrNames} 발생 (+2)`)
    : temporalOk === false
      ? make(1, 'no', -1, '투여 전 발생 (-1)')
      : make(1, 'na', 0, '모름 (0)');
  const naranjoDechallenge = facts.discontinuationImproved !== undefined
    ? facts.discontinuationImproved
    : facts.dechallengeImproved;
  const q3 = !ctx.noDechallenge && naranjoDechallenge === true
    ? make(2, 'ok', 1, `${ctx.firstAction === '용량감소' ? '중단/길항제' : ctx.firstAction || '중단'} 후 호전 (+1)`)
    : make(2, 'na', 0, `${ctx.noDechallenge || '중단/길항제 투여 후 호전 미확인'} (0)`);
  const q4 =
    facts.rechallengeRecurred === true
      ? make(3, 'ok', 2, '재투여 시 이상반응 재발 (+2)')
      : facts.rechallengeRecurred === false
        ? make(3, 'no', -1, '재투여 시 재발하지 않음 (-1)')
        : make(3, 'na', 0, '재투여 미시행/정보 없음 (0)');
  const q5 =
    facts.concomCanExplain === false && facts.nonDrugExplain === false
      ? make(4, 'ok', 2, '대체 원인(병용약·기저질환) 없음 (+2)')
      : facts.concomCanExplain === true || facts.nonDrugExplain === true
        ? make(4, 'no', -1, '대체 원인 존재 (-1)')
        : make(
            4,
            'na',
            0,
            ctx.concomNames ? `병용약(${ctx.concomNames}) 등 대체 원인 배제 불완전 (0)` : '대체 원인 배제 불완전 (0)'
          );
  const q6 =
    facts.placeboRecurred === true
      ? make(5, 'no', -1, '위약 재발 (-1)')
      : facts.placeboRecurred === false
        ? make(5, 'ok', 1, '위약 비재발 (+1)')
        : make(5, 'na', 0, '위약 투여 미시행 (Not done, 0)');
  const q7 =
    facts.toxicLevelDetected === true
      ? make(6, 'ok', 1, '독성 농도 검출 (+1)')
      : make(6, 'na', 0, '혈중 약물농도 미측정/해당없음 (0)');
  const q8 =
    facts.doseDependent === true
      ? make(7, 'ok', 1, '용량/속도 비례 변화 (+1)')
      : make(7, 'na', 0, '용량·속도 변화 정보 없음 (0)');
  const q9 =
    facts.priorExposureAdr === true
      ? make(8, 'ok', 1, '과거 유사 약물 반응 (+1)')
      : make(8, 'na', 0, '유사 약물 과거력 정보 없음 (0)');
  const q10 = facts.objectiveEvidence
    ? make(9, 'ok', 1, '임상 기록·검사수치 등 객관적 증거 확인 (+1)')
    : make(9, 'na', 0, '객관적 증거 미확인 (0)');

  return [q1, q2, q3, q4, q5, q6, q7, q8, q9, q10];
}

export function getCaseKorItems(curCase: AdrCase): CausalityChecklistItem[] {
  if (curCase.evalSummary.korItems && curCase.evalSummary.korItems.length > 0) {
    return enrichChecklistItems(curCase.evalSummary.korItems, 'kor');
  }
  return buildDefaultKorItems(deriveClinicalFacts(curCase), curCase);
}

export function getCaseNaranjoItems(curCase: AdrCase): CausalityChecklistItem[] {
  if (curCase.evalSummary.naranjoItems && curCase.evalSummary.naranjoItems.length > 0) {
    return enrichChecklistItems(curCase.evalSummary.naranjoItems, 'naranjo');
  }
  return buildDefaultNaranjoItems(deriveClinicalFacts(curCase), curCase);
}

/**
 * 저장된 표시가 없을 때 보여 주는 기준표. 등급에서 근거를 거꾸로 만들지 않고,
 * AI가 이미 작성한 한국형 v2.0 문항 근거(korItems)가 있을 때만 해당 기준에 투영한다.
 * 표시와 사유는 평가자가 직접 수정할 수 있으며, 시드 예시 문서는 사람이 적어 둔 메모를 보여 준다.
 */
export function buildDefaultWhoChecks(curCase: AdrCase): Record<string, WhoCheckItem[]> {
  return getSeedWhoChecks(curCase.id) ?? buildWhoChecksFromKorItems(curCase);
}

/**
 * causality.rs/causality_rules와 동일한 공식 기준으로 로컬 인과성을 계산한다.
 * 시간 정보가 없어도 모름(0점) 합산 점수와 등급을 보존하고 dataSufficiency를 분리한다.
 */
export function evaluateFactsLocalFallback(
  facts: ClinicalFactsPayload,
  p: PolicyMode,
  curCase?: AdrCase,
  existingLocked?: ExistingLockedItems,
) {
  const previousKor = existingLocked ? existingLocked.korItems : curCase?.evalSummary.korItems;
  const previousNaranjo = existingLocked ? existingLocked.naranjoItems : curCase?.evalSummary.naranjoItems;
  const korItems = mergeLockedChecklistItems(buildDefaultKorItems(facts, curCase), previousKor);
  const naranjoItems = mergeLockedChecklistItems(buildDefaultNaranjoItems(facts, curCase), previousNaranjo);
  return {
    who: computeWhoGrade(facts),
    kor: formatKorSummary(korItems),
    naranjo: formatNaranjoSummary(naranjoItems),
    ctcae: computeCtcaeSummary(facts),
    emrBox: computeEmrLabelAdvice(facts, p),
    korItems,
    naranjoItems,
    temporalState: resolveTemporalState(facts),
    dataSufficiency: computeDataSufficiency(facts),
  };
}
