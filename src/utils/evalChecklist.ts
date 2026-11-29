import { WHO_OFFICIAL_CATS } from '../constants/kaers';
import type { ClinicalFactsPayload } from '../services/tauriBridge';
import type {
  AdrCase,
  CausalityChecklistItem,
  CtcaeGradeCheck,
  EvalCheckState,
  SaeCriterionCheck,
  WhoCheckItem,
} from '../types/adr';
import { getDerivedSeverityRank, isPlaceholderText } from './adrUpdate';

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

const CTCAE_GRADE_DEFS: Array<{ grade: number; label: string; definition: string }> = [
  { grade: 1, label: 'Grade 1 (경증)', definition: '무증상 또는 경미, 임상적·진단적 관찰만 필요하며 중재 불필요' },
  { grade: 2, label: 'Grade 2 (중등증)', definition: '최소·국소적 또는 비침습적 중재 필요, 수단적 일상생활(ADL) 제한' },
  { grade: 3, label: 'Grade 3 (중증)', definition: '의학적으로 중요하나 즉각 생명을 위협하지 않음, 투약 중단·입원/입원연장 필요' },
  { grade: 4, label: 'Grade 4 (생명 위협)', definition: '생명을 위협하는 결과, 긴급 생명유지 중재 필요' },
  { grade: 5, label: 'Grade 5 (사망)', definition: '이상사례와 관련된 사망' },
];

const SAE_CRITERIA_LABELS: string[] = [
  '① 사망 또는 생명 위협',
  '② 입원 또는 입원기간 연장',
  '③ 지속적·중대한 장애 또는 기능저하',
  '④ 선천적 기형 또는 이상',
  '⑤ 기타 의학적으로 중요한 상태',
];

/** Extracts canonical WHO-UMC key from English/Korean label strings. */
export function extractWhoKey(whoText: string): string | null {
  const s = (whoText || '').trim();
  if (!s || s === '미평가') return null;
  if (/unassessable/i.test(s) || /평가불가/.test(s)) return 'Unassessable';
  if (/conditional/i.test(s) || /평가곤란|조건부/.test(s)) return 'Conditional';
  if (/unlikely/i.test(s) || /가능성\s*적음/.test(s)) return 'Unlikely';
  if (/probable/i.test(s) || /상당히\s*확실함/.test(s)) return 'Probable';
  if (/possible/i.test(s) || /가능함/.test(s)) return 'Possible';
  if (/certain/i.test(s) || /확실함/.test(s)) return 'Certain';
  return null;
}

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

/** Derives ClinicalFactsPayload from an AdrCase for quantitative causality evaluation. */
export function deriveClinicalFacts(c: AdrCase): ClinicalFactsPayload | null {
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const realAdrs = c.adrRows.filter((a) => !isPlaceholderText(a.term));
  if (realSuspects.length === 0 && realAdrs.length === 0) {
    return null;
  }
  const firstSuspect = realSuspects[0] || c.suspectRows[0];
  const hasStopped =
    firstSuspect?.action === '투여중지' ||
    firstSuspect?.action === '용량감소' ||
    /중단|중지|감량/.test(c.detail);
  const rechallengeRecurred =
    firstSuspect?.rechallenge === '재투여함 - 이상사례 재발'
      ? true
      : firstSuspect?.rechallenge === '재투여함 - 재발 안됨'
        ? false
        : null;
  const saeText = c.adrRows.map((a) => a.sae).join(' ');
  const saeHosp = /입원/.test(saeText);
  const saeMedImp = /중대/.test(saeText) && !/비중대/.test(saeText);
  const saeDeath = /사망|생명/.test(saeText);
  const derivedRank = saeDeath ? 4 : saeHosp || saeMedImp ? 3 : 2;
  return {
    temporalOk: realSuspects.length > 0 || realAdrs.length > 0 ? true : null,
    dechallengeImproved: hasStopped ? true : null,
    priorExposureAdr: null,
    concomCanExplain: c.concomRows.filter((x) => !isPlaceholderText(x.drug)).length > 0 ? null : false,
    nonDrugExplain: false,
    labelStatus: c.evidence.length > 0 ? 'labeled' : 'unknown',
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: c.detail.length > 30,
    delayedAfterStop: /퇴원|지연|수일/.test(c.detail),
    firstDoseIrr: /주입관련반응|\bIRR\b|infusion[- ]related/i.test(`${c.title} ${c.detail}`),
    ctcaeGrade: c.severityRank > 1 ? c.severityRank : derivedRank,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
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

export function buildDefaultKorItems(facts?: ClinicalFactsPayload | null): CausalityChecklistItem[] {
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

  const t =
    facts.temporalOk === true
      ? make(0, 'ok', 3, '투약 후 시간적 선후관계 타당 (+3)')
      : facts.temporalOk === false
        ? make(0, 'no', -3, '투약 전 발현 등 선후관계 모순 (-3)')
        : make(0, 'na', 0, '선후관계 정보 없음 (0)');
  const d =
    facts.dechallengeImproved === true
      ? make(1, 'ok', 3, '감량 또는 투약 중단 후 임상적 호전 (+3)')
      : facts.dechallengeImproved === false
        ? make(1, 'no', -2, '감량/중단과 무관한 경과 (-2)')
        : make(1, 'na', 0, '감량·중단 미시행 또는 정보 없음 (0)');
  const p =
    facts.priorExposureAdr === true
      ? make(2, 'ok', 1, '동일/유사 약물 과거 이상사례 경험 (+1)')
      : facts.priorExposureAdr === false
        ? make(2, 'no', -1, '동일/유사 약물 과거 이상사례 없음 (-1)')
        : make(2, 'na', 0, '과거력 정보 없음 (0)');
  const c =
    facts.concomCanExplain === false
      ? make(3, 'ok', 2, '병용약물 단독으로 설명 불가 (+2)')
      : facts.concomCanExplain === true
        ? make(3, 'no', -3, '병용약물 단독으로 설명 가능 (-3)')
        : make(3, 'na', 0, '병용약 설명 정보 부족/불명확 (0)');
  const nd =
    facts.nonDrugExplain === false
      ? make(4, 'ok', 1, '비약물요인(기저질환 등)으로 설명 불가 (+1)')
      : facts.nonDrugExplain === true
        ? make(4, 'no', -1, '비약물요인으로 설명 가능 (-1)')
        : make(4, 'na', 0, '비약물요인 정보 없음 (0)');
  const l =
    facts.labelStatus === 'labeled'
      ? make(5, 'ok', 3, '허가사항(라벨/KPIC)에 반영됨 (+3)')
      : facts.labelStatus === 'case_report'
        ? make(5, 'ok', 2, '허가사항 미반영이나 증례보고 존재 (+2)')
        : make(5, 'na', 0, '알려진 바 없음 (0)');
  const r =
    facts.rechallengeRecurred === true
      ? make(6, 'ok', 3, '재투여 시 동일 이상사례 재발 (+3)')
      : facts.rechallengeRecurred === false
        ? make(6, 'no', -2, '재투여 시 재발하지 않음 (-2)')
        : make(6, 'na', 0, '재투여 미시행 또는 정보 없음 (0)');
  const sp =
    facts.specificTestPositive === true
      ? make(7, 'ok', 3, '특이 검사(유발/혈중농도) 양성 (+3)')
      : facts.specificTestPositive === false
        ? make(7, 'no', -1, '특이 검사 음성 (-1)')
        : make(7, 'na', 0, '특이 검사 미시행 또는 결과 모름 (0)');

  return [t, d, p, c, nd, l, r, sp];
}

export function buildDefaultNaranjoItems(facts?: ClinicalFactsPayload | null): CausalityChecklistItem[] {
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
      ? make(0, 'ok', 1, '기존 보고 존재 (+1)')
      : make(0, 'na', 0, '모름/없음 (0)');
  const q2 =
    facts.temporalOk === true
      ? make(1, 'ok', 2, '투여 후 이상사례 발생 (+2)')
      : facts.temporalOk === false
        ? make(1, 'no', -1, '투여 전 발생 (-1)')
        : make(1, 'na', 0, '모름 (0)');
  const q3 =
    facts.dechallengeImproved === true
      ? make(2, 'ok', 1, '중단/길항제 후 호전 (+1)')
      : make(2, 'na', 0, '아니오 또는 모름 (0)');
  const q4 =
    facts.rechallengeRecurred === true
      ? make(3, 'ok', 2, '재투여 시 재발 (+2)')
      : facts.rechallengeRecurred === false
        ? make(3, 'no', -1, '재투여 시 비재발 (-1)')
        : make(3, 'na', 0, '재투여 정보 없음 (0)');
  const q5 =
    facts.concomCanExplain === false && facts.nonDrugExplain === false
      ? make(4, 'ok', 2, '대체 원인 없음 (+2)')
      : facts.concomCanExplain === true || facts.nonDrugExplain === true
        ? make(4, 'no', -1, '대체 원인 존재 (-1)')
        : make(4, 'na', 0, '대체 원인 배제 불완전 (0)');
  const q6 =
    facts.placeboRecurred === true
      ? make(5, 'no', -1, '위약 재발 (-1)')
      : facts.placeboRecurred === false
        ? make(5, 'ok', 1, '위약 비재발 (+1)')
        : make(5, 'na', 0, '미시행 (0)');
  const q7 =
    facts.toxicLevelDetected === true
      ? make(6, 'ok', 1, '독성 농도 검출 (+1)')
      : make(6, 'na', 0, '미시행/해당없음 (0)');
  const q8 =
    facts.doseDependent === true
      ? make(7, 'ok', 1, '용량/속도 비례 변화 (+1)')
      : make(7, 'na', 0, '아니오/모름 (0)');
  const q9 =
    facts.priorExposureAdr === true
      ? make(8, 'ok', 1, '과거 유사 약물 반응 (+1)')
      : make(8, 'na', 0, '없음/모름 (0)');
  const q10 = facts.objectiveEvidence
    ? make(9, 'ok', 1, '객관적 증거 확인 (+1)')
    : make(9, 'na', 0, '객관적 증거 미확인 (0)');

  return [q1, q2, q3, q4, q5, q6, q7, q8, q9, q10];
}

export function getCaseKorItems(curCase: AdrCase): CausalityChecklistItem[] {
  if (curCase.evalSummary.korItems && curCase.evalSummary.korItems.length > 0) {
    return enrichChecklistItems(curCase.evalSummary.korItems, 'kor');
  }
  return buildDefaultKorItems(deriveClinicalFacts(curCase));
}

export function getCaseNaranjoItems(curCase: AdrCase): CausalityChecklistItem[] {
  if (curCase.evalSummary.naranjoItems && curCase.evalSummary.naranjoItems.length > 0) {
    return enrichChecklistItems(curCase.evalSummary.naranjoItems, 'naranjo');
  }
  return buildDefaultNaranjoItems(deriveClinicalFacts(curCase));
}

export function buildDefaultWhoChecks(
  curCase: AdrCase,
  overrideWhoKey?: string | null
): Record<string, WhoCheckItem[]> {
  const key = overrideWhoKey !== undefined ? overrideWhoKey : extractWhoKey(curCase.evalSummary.who);
  const blankLike = !key || curCase.isBlank;
  const facts = deriveClinicalFacts(curCase);
  const res: Record<string, WhoCheckItem[]> = {};

  for (const cat of WHO_OFFICIAL_CATS) {
    res[cat.key] = cat.items.map(() => ({
      state: 'na',
      note: blankLike ? '작성 후 판정' : '',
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

  if (key === 'Certain') {
    setCategory('Certain', [
      ['ok', '투약 후 전형적 발현 시점 확인'],
      ['ok', '다른 의약품·수반질환으로 설명 불가'],
      ['ok', '투약 중단/대처 후 임상적으로 합당한 호전'],
      ['ok', '재투여 양성 반응 또는 결정적 약물학적 근거'],
    ]);
    setCategory('Probable', [
      ['ok', '인과관계 타당'],
      ['ok', '대체 원인 가능성 적음'],
      ['ok', '중단 후 합당한 반응'],
      ['no', '재투여 정보 존재/결정적 사례로 Certain 충족'],
    ]);
  } else if (key === 'Probable') {
    setCategory('Certain', [
      ['ok', '투약 후 전형적 발현 시점 성립'],
      [facts?.concomCanExplain === false ? 'ok' : 'na', '병용약물·기저질환 감별 완료'],
      ['ok', '감량·중단 후 호전 확인'],
      [facts?.rechallengeRecurred === false ? 'no' : 'na', facts?.rechallengeRecurred === false ? '재투여 시 재발 없음' : '재투여 시행/양성 확인 없음'],
    ]);
    setCategory('Probable', [
      ['ok', '투여 후 전형적 발현 시점 성립'],
      ['ok', '다른 의약품이나 수반질환 가능성 적음'],
      ['ok', '투여 중단·대처 후 호전 확인'],
      ['ok', facts?.rechallengeRecurred === false ? '전처치·조절 후 재투여 무증상' : '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['ok', '시간적 관계 성립'],
      ['no', '타 원인보다 의심약 설명력 우위'],
      ['no', '중단 후 회복 확인됨'],
    ]);
  } else if (key === 'Possible') {
    setCategory('Certain', [
      ['ok', '시간적 관계 성립'],
      ['no', '병용약물 또는 수반질환 배제 불완전'],
      ['na', '투약 중단 정보 부족 또는 불분명'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Probable', [
      ['ok', '시간적 관계 성립'],
      ['no', '다른 약물·기저질환 가능성 배제 부족'],
      ['na', '중단 후 반응 불분명'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['ok', '시간적 선후관계 타당'],
      ['ok', '다른 의약품이나 수반질환 가능성 공존'],
      ['ok', '투약 중단 관련 정보 제한적'],
    ]);
  } else if (key === 'Unlikely') {
    setCategory('Unlikely', [
      ['ok', '인과관계 가능성이 낮은 시간적·임상적 양상'],
      ['ok', '다른 의약품이나 수반질환으로 타당한 설명 가능'],
    ]);
  } else if (key === 'Conditional') {
    setCategory('Conditional', [
      ['ok', '비정상적 임상·검사 소견 관찰'],
      ['ok', '정확한 평가를 위해 추가 자료 검토 중'],
    ]);
  } else if (key === 'Unassessable') {
    setCategory('Unassessable', [
      ['ok', '필수 투약력·경과 정보 불충분 또는 상충'],
    ]);
  }

  return res;
}

export function buildDefaultCtcaeGrades(curCase: AdrCase): CtcaeGradeCheck[] {
  const ctcaeText = (curCase.evalSummary.ctcae || '').trim();
  const m = ctcaeText.match(/G([1-5])/i);
  const rank = m ? Number(m[1]) : ctcaeText && ctcaeText !== '미평가' ? getDerivedSeverityRank(curCase) : 0;
  return CTCAE_GRADE_DEFS.map((def) => {
    const isMatch = rank > 0 && def.grade === rank;
    return {
      grade: def.grade,
      label: def.label,
      definition: def.definition,
      state: rank === 0 ? 'na' : isMatch ? 'ok' : 'no',
      note: isMatch ? `현재 판정 (${ctcaeText || `Grade ${rank}`})` : rank === 0 ? '작성 후 판정' : '해당 없음',
    };
  });
}

export function buildDefaultSaeItems(curCase: AdrCase): SaeCriterionCheck[] {
  const saeRowsText = curCase.adrRows.map((r) => r.sae).join(' ');
  const ctcaeText = curCase.evalSummary.ctcae || '';
  const hasSerious =
    (/중대/.test(saeRowsText) && !/^\s*비중대\s*$/.test(saeRowsText.trim())) ||
    (/중대/.test(ctcaeText) && !/비중대/.test(ctcaeText));
  const death = /사망|생명/.test(saeRowsText);
  const hosp = /입원/.test(saeRowsText);
  const disability = /장애/.test(saeRowsText);
  const congenital = /선천/.test(saeRowsText);
  const medImportant = /의학적으로\s*중요/.test(saeRowsText) || (hasSerious && !death && !hosp && !disability && !congenital);

  const flags = [death, hosp, disability, congenital, medImportant];
  return SAE_CRITERIA_LABELS.map((label, idx) => ({
    label,
    state: flags[idx] ? 'ok' : 'no',
    note: flags[idx] ? '본 사례 해당 (중대성 보고 검토)' : '해당 없음',
  }));
}

export function formatKorSummary(items: CausalityChecklistItem[]): string {
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  const grade = total >= 12 ? 'Certain' : total >= 6 ? 'Probable' : total >= 2 ? 'Possible' : 'Unlikely';
  return `${total}점 (${grade})`;
}

export function formatNaranjoSummary(items: CausalityChecklistItem[]): string {
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  const grade = total >= 9 ? 'Definite' : total >= 5 ? 'Probable' : total >= 1 ? 'Possible' : 'Doubtful';
  return `${total}점 (${grade})`;
}
