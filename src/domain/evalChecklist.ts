import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { WHO_OFFICIAL_CATS } from '../constants/kaers';
import type {
  AdrCase,
  CausalityChecklistItem,
  ConditionShift,
  EvalCheckState,
  ExistingLockedItems,
  PolicyMode,
  WhoCheckItem,
} from '../types/adr';
import { getSeedWhoChecks } from '../data/seedWhoChecks';
import { extractCaseContext } from './evalContext';
import { extractWhoKey } from './evalChecklistOpinion';
import { deriveClinicalFacts } from './temporalFacts';
import {
  buildTemporalWhatIfMatrix,
  computeCtcaeSummary,
  computeDataSufficiency,
  computeEmrLabelAdvice,
  computeKorGrade,
  computeNaranjoGrade,
  computeWhoGrade,
  effectiveTemporalOk,
  resolveTemporalState,
} from './causalityRules';
export { extractWhoKey, formatCausalityScaleSummary, isInsufficientCausalityFacts, reconcileOpinionCausality, shortWhoLabel } from './evalChecklistOpinion';
export { deriveClinicalFacts, deriveClinicalFactsForPair, deriveDechallengeImproved, deriveTemporalEvidence, hasExplicitRecoveryEvidence, hasNoLocalTreatmentRecord } from './temporalFacts';
export { extractClauseAncReading, hasObjectiveSevereEvidence, hasObjectiveSevereEvidenceForTerm, hasNarrativeSeriousOutcome, inferObjectiveCtcaeFromCase, buildDefaultCtcaeGrades, buildDefaultSaeItems, reconcileAdrSeverity, reconcileOpinionSeverity } from './severityInference';
export type { AncBoundKind, AncReading } from './severityInference';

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
    return locked ? { ...item, ...locked, locked: true } : item;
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
  const ctx = extractCaseContext(curCase);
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
  const d =
    facts.dechallengeImproved === true
      ? make(1, 'ok', 3, `${ctx.firstAction || '감량·중단'} 및 ${ctx.adrActionText || '대처'} 후 ${ctx.outcomeText || '임상적 호전'} (+3)`)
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
  const ctx = extractCaseContext(curCase);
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
  const q2 =
    temporalOk === true
      ? make(1, 'ok', 2, `${ctx.suspectNames} 투여 후 ${ctx.adrNames} 발생 (+2)`)
      : temporalOk === false
        ? make(1, 'no', -1, '투여 전 발생 (-1)')
        : make(1, 'na', 0, '모름 (0)');
  const q3 =
    facts.dechallengeImproved === true
      ? make(2, 'ok', 1, `${ctx.firstAction || '중단'}·처치 후 호전 (+1)`)
      : make(2, 'na', 0, '중단/길항제 투여 후 호전 미확인 (0)');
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

export function buildDefaultWhoChecks(
  curCase: AdrCase,
  overrideWhoKey?: string | null
): Record<string, WhoCheckItem[]> {
  const seed = getSeedWhoChecks(curCase.id, overrideWhoKey);
  if (seed) return seed;
  const key = overrideWhoKey !== undefined ? overrideWhoKey : extractWhoKey(curCase.evalSummary.who);
  const blankLike = !key || curCase.isBlank;

  const ctx = extractCaseContext(curCase);
  const facts = deriveClinicalFacts(curCase);
  const res: Record<string, WhoCheckItem[]> = {};

  for (const cat of WHO_OFFICIAL_CATS) {
    res[cat.key] = cat.items.map(() => ({
      state: 'na',
      note: '작성·리뷰 실행 후 각 항목 사유가 자동 채워집니다.',
    }));
  }
  if (blankLike) {
    return res;
  }

  const setCategory = (catKey: string, items: Array<[EvalCheckState, string]>) => {
    const target = res[catKey];
    if (!target) return;
    items.forEach(([state, note], idx) => {
      if (target[idx]) target[idx] = { state, note };
    });
  };

  const temporalOkMsg = `${ctx.suspectNames} 투약 후 ${ctx.adrNames} 발현으로 시간적 선후관계 타당`;
  const dechallengeMsg = `${ctx.firstAction || '투약 중단·조치'} 및 ${ctx.adrActionText || '대처'} 후 ${ctx.outcomeText || '임상적으로 합당한 호전'}`;
  const concomExist = Boolean(ctx.concomNames);
  const rechallengePos = facts?.rechallengeRecurred === true;

  if (key === 'Certain') {
    setCategory('Certain', [
      ['ok', temporalOkMsg],
      ['ok', concomExist ? `병용약(${ctx.concomNames})·기저질환 배제 후 ${ctx.suspectNames} 우위` : `다른 의약품·수반질환으로 ${ctx.adrNames} 설명 불가`],
      ['ok', dechallengeMsg],
      ['ok', rechallengePos ? `${ctx.suspectNames} 재투여 시 동일 이상사례 재발 확인` : '약물학적·임상적으로 결정적 근거 충족(수동 선택 포함)'],
    ]);
    setCategory('Probable', [
      ['ok', temporalOkMsg],
      ['ok', '대체 원인 가능성 적음'],
      ['ok', dechallengeMsg],
      ['no', 'Certain 기준(결정적 근거 또는 재투여 양성)이 이미 충족됨'],
    ]);
    setCategory('Possible', [
      ['ok', temporalOkMsg],
      ['no', '타 약물·수반질환으로 설명할 수 있는 여지가 작음'],
      ['no', '투여 중단 후 경과 및 회복 정보가 충분히 확인됨'],
    ]);
    setCategory('Unlikely', [
      ['no', `${ctx.suspectNames} 투약과의 인과관계 타당`],
      ['no', '질병·타 약물만으로 설명되지 않음'],
    ]);
    setCategory('Conditional', [
      ['no', '단독 비정상 검사소견이 아닌 임상 증상 사례임'],
      ['no', '핵심 투약력·발현 시점·회복 경과 확보됨'],
    ]);
    setCategory('Unassessable', [
      ['no', '필수 투약·경과 정보가 확보되어 인과성 평가 가능'],
    ]);
  } else if (key === 'Probable') {
    setCategory('Certain', [
      ['ok', temporalOkMsg],
      [concomExist ? 'no' : 'ok', concomExist ? `병용약물(${ctx.concomNames}) 병용 중${ctx.concomNote ? ` (${ctx.concomNote})` : ''}` : '타 의약품 단독 설명 가능성 낮음'],
      ['ok', dechallengeMsg],
      ['no', facts?.rechallengeRecurred === false ? '재투여 시 재발 없음(음성)' : '재투여 양성 반응 미시행/미확인'],
    ]);
    setCategory('Probable', [
      ['ok', temporalOkMsg],
      ['ok', concomExist ? `병용약(${ctx.concomNames})·기저질환 단독 가능성 낮음` : '다른 의약품이나 수반질환 가능성 적음'],
      ['ok', dechallengeMsg],
      ['ok', facts?.rechallengeRecurred === false ? `재투여(${ctx.rechallengeText}) 시 재발 없음` : '재투여 시행 정보 없음'],
    ]);
    setCategory('Possible', [
      ['ok', temporalOkMsg],
      ['no', `주 의심약(${ctx.suspectNames}) 설명력이 우세함`],
      ['no', '투여 중단 후 회복·조치 경과 확인됨'],
    ]);
    setCategory('Unlikely', [
      ['no', `${ctx.suspectNames} 투여와 ${ctx.adrNames}의 인과관계가 낮지 않음`],
      ['no', '질병·타 약물만으로 완전 설명되지 않음'],
    ]);
    setCategory('Conditional', [
      ['no', '핵심 투약 및 발현 시점이 확인된 사례임'],
      ['no', '현재 자료로 Probable 수준 평가 가능'],
    ]);
    setCategory('Unassessable', [
      ['no', '필수 임상 경과 정보가 확보되어 판단 가능'],
    ]);
  } else if (key === 'Possible') {
    const dechallengeState: EvalCheckState =
      facts?.dechallengeImproved === true
        ? 'ok'
        : facts?.dechallengeImproved === false
          ? 'no'
          : 'na';
    const dechallengeUnknownOrNo =
      facts?.dechallengeImproved === false
        ? '투여 중단 후 호전 없음 확인'
        : '중단 반응 정보 불분명';
    setCategory('Certain', [
      ['ok', temporalOkMsg],
      ['no', concomExist ? `병용약(${ctx.concomNames}) 또는 기저질환 감별 필요` : '수반질환 등 대체 원인 완전 배제 미흡'],
      [dechallengeState, facts?.dechallengeImproved === true ? dechallengeMsg : dechallengeUnknownOrNo],
      ['no', '재투여 양성 반응 정보 없음'],
    ]);
    setCategory('Probable', [
      ['ok', temporalOkMsg],
      ['no', concomExist ? `병용약(${ctx.concomNames}) 등 대체 원인 가능성 잔존` : '다른 의약품·기저질환 배제 불완전'],
      [
        dechallengeState,
        facts?.dechallengeImproved === true
          ? dechallengeMsg
          : facts?.dechallengeImproved === false
            ? '투여 중단 후 호전 없음 확인'
            : '투여 중단 후 경과 불명확',
      ],
      ['ok', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['ok', temporalOkMsg],
      ['ok', concomExist ? `병용약(${ctx.concomNames}) 또는 기저질환에 의한 설명 가능성 공존` : '수반질환·타 요인 설명 여지 존재'],
      [
        'ok',
        facts?.dechallengeImproved === true
          ? '감별 불확실성으로 Possible 적용'
          : facts?.dechallengeImproved === false
            ? '투여 중단 후 호전 없음이 확인되어 Possible 적용'
            : '투약 중단 관련 정보 부족 또는 불분명',
      ],
    ]);
    setCategory('Unlikely', [
      ['no', '시간적 선후관계가 성립하여 인과관계 배제 어려움'],
      ['no', `${ctx.suspectNames} 원인 가능성을 배제할 수 없음`],
    ]);
    setCategory('Conditional', [
      ['no', '임상 증상과 투약 시점이 확인됨'],
      ['na', '추가 병용약·검사 자료 확인 시 상위/하위 조정 가능'],
    ]);
    setCategory('Unassessable', [
      ['no', '기본 투약·발현 정보는 확보되어 평가 가능'],
    ]);
  } else if (key === 'Unlikely') {
    setCategory('Certain', [
      ['no', '시간적 선후관계 또는 약물학적 인과관계 부적합'],
      ['no', '타 약물 또는 기저질환으로 설명 가능'],
      ['no', '투여 중단 반응과 무관'],
      ['no', '재투여 양성 근거 없음'],
    ]);
    setCategory('Probable', [
      ['no', '인과관계 타당성 부족'],
      ['no', '대체 원인 가능성이 더 높음'],
      ['no', '중단 반응 연관성 미흡'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['no', '약물과의 시간적 연관성이 낮음'],
      ['no', '다른 의약품이나 수반질환으로 충분히 설명됨'],
      ['no', '투약 중단과 무관한 경과'],
    ]);
    setCategory('Unlikely', [
      ['ok', `${ctx.suspectNames} 투약과의 인과관계가 낮아 보이는 일시적 사례`],
      ['ok', '기저질환 또는 병용약물로 타당한 설명 가능'],
    ]);
    setCategory('Conditional', [
      ['no', 'Unlikely 판정에 충분한 경과 확인'],
      ['no', '추가 검사 대기 사례 아님'],
    ]);
    setCategory('Unassessable', [
      ['no', '정보가 확보되어 평가 가능'],
    ]);
  } else if (key === 'Conditional') {
    setCategory('Certain', [
      ['na', '선후관계 추가 확인 필요'],
      ['na', '대체 원인 배제 전'],
      ['na', '중단 경과 관찰 중'],
      ['no', '재투여 정보 없음'],
    ]);
    setCategory('Probable', [
      ['na', '인과관계 추가 자료 검토 중'],
      ['na', '병용약·질환 감별 보완 필요'],
      ['na', '중단 경과 확인 필요'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['na', '시간적 관계 추가 확인 중'],
      ['na', '대체 원인 설명 여부 확인 중'],
      ['na', '중단 여부 정보 제한적'],
    ]);
    setCategory('Unlikely', [
      ['no', '인과성 배제 전 추가 자료 검토 중'],
      ['no', '타 원인만으로 단정하기 이름'],
    ]);
    setCategory('Conditional', [
      ['ok', '비정상적 임상·실험실 소견으로 추가 판정 필요'],
      ['ok', '적정한 평가를 위해 추가 자료를 검토 중인 상태'],
    ]);
    setCategory('Unassessable', [
      ['no', '보완·확인 가능한 추가 자료 존재'],
    ]);
  } else if (key === 'Unassessable') {
    setCategory('Certain', [
      ['na', '투약일·발현일 정보 부족'],
      ['na', '병용약·수반질환 감별 정보 부족'],
      ['na', '투약 중단 여부 미확인'],
      ['no', '재투여 정보 없음'],
    ]);
    setCategory('Probable', [
      ['na', '시간적 선후관계 확인 불가'],
      ['na', '대체 원인 감별 불가'],
      ['na', '중단 후 경과 미확인'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['na', '투약·발현 정보 불충분'],
      ['na', '병용약·기저질환 정보 불명확'],
      ['na', '중단 정보 누락'],
    ]);
    setCategory('Unlikely', [
      ['na', '정보 부족으로 배제도 단정 어려움'],
      ['na', '대체 원인 자료 불충분'],
    ]);
    setCategory('Conditional', [
      ['na', '추가 자료 확보 자체가 어려운 상태'],
      ['no', '자료 보완 가능성 제한적'],
    ]);
    setCategory('Unassessable', [
      ['ok', '필수 투약력·증상 발현일 등 핵심 정보가 불충분하여 판단 불가'],
    ]);
  }

  return res;
}

export function buildDynamicConditions(
  curCase: AdrCase,
  facts: ClinicalFactsPayload | null,
): ConditionShift[] {
  if (!facts) return [];
  const ctx = extractCaseContext(curCase);
  const out: ConditionShift[] = [];
  if (ctx.concomNames) {
    out.push({
      term: `병용약(${ctx.concomNames.split(',')[0].trim()}) 상호작용·감별`,
      tip: `병용 투여된 ${ctx.concomNames} 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.`,
      result: facts.rechallengeRecurred ? 'Probable (상당히 확실함) 검토' : 'Possible (가능함) 유지·하향',
    });
  }
  if (!facts.rechallengeRecurred) {
    out.push({
      term: '재투여 정보 확보 시',
      tip: '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 WHO-UMC Certain 상향 또는 Naranjo +2/-1 변동됩니다.',
      result: 'Certain 상향 또는 Unlikely 검토',
    });
  }
  for (const whatIf of buildTemporalWhatIfMatrix(facts, computeWhoGrade(facts))) {
    out.push({
      term: whatIf.condition,
      tip: `현재 ${whatIf.current} · 미충족: ${whatIf.missingCriteria.join(', ') || '없음'}`,
      result: whatIf.ifSatisfied,
    });
  }
  return out;
}

export function formatKorSummary(items: CausalityChecklistItem[]): string {
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  return `${total}점 (${computeKorGrade(total)})`;
}

export function formatNaranjoSummary(items: CausalityChecklistItem[]): string {
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  return `${total}점 (${computeNaranjoGrade(total)})`;
}

/** "CTCAE G3 · 중대성(SAE) 검토" → "G3" */
export function shortCtcaeLabel(ctcaeText: string): string {
  const m = (ctcaeText || '').match(/G([1-5])/i);
  return m ? `G${m[1]}` : (ctcaeText || '').trim() || '미평가';
}

/** "4점 (Possible)" → "4점", "평가불가 (정보 부족)" → "평가불가" */
export function shortNaranjoScore(naranjoText: string): string {
  if ((naranjoText || '').includes('평가불가')) return '평가불가';
  const m = (naranjoText || '').match(/(-?\d+)\s*점/);
  return m ? `${m[1]}점` : (naranjoText || '미평가').trim();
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
