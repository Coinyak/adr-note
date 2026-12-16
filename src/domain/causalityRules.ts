import type { CausalityChecklistItem } from '../types/adr';
import type {
  ClinicalFactsPayload,
  DataSufficiency,
  TemporalEvidenceState,
} from '../services/tauri/clinical';

/**
 * TS와 Rust(causality.rs / causality_temporal.rs)가 공유하는 단일 판정 기준(SSOT).
 * 공식 척도 점수·WHO-UMC 6범주·CTCAE 요약·라벨 안내를 같은 규칙으로 계산한다.
 */
export function effectiveTemporalOk(facts: ClinicalFactsPayload): boolean | null {
  if (facts.temporalOk === true) return true;
  if (facts.temporalOk === false) return false;
  if (facts.temporalState === 'plausible_dated' || facts.temporalState === 'plausible_narrative') {
    return true;
  }
  if (facts.temporalState === 'contradictory') return false;
  return null;
}

export function resolveTemporalState(facts: ClinicalFactsPayload): TemporalEvidenceState {
  const temporalOk = effectiveTemporalOk(facts);
  if (temporalOk === false) return 'contradictory';
  if (temporalOk === true) {
    return facts.temporalState === 'plausible_narrative' ? 'plausible_narrative' : 'plausible_dated';
  }
  return facts.temporalState ?? 'missing_unverifiable';
}

export function computeDataSufficiency(facts: ClinicalFactsPayload): DataSufficiency {
  const state = resolveTemporalState(facts);
  if (state === 'plausible_dated' || state === 'plausible_narrative' || state === 'contradictory') {
    return 'sufficient';
  }
  if (state === 'plausible_window_only' || state === 'missing_supplementable') {
    return 'partial_temporal_gap';
  }
  return 'insufficient';
}

/**
 * 병용약 단독 설명 가능 여부를 상호작용 축과 합성한 유효값.
 * 공식 척도의 병용약 항목은 "단독으로 설명" 기준(Naranjo Q5, 한국형 4번)이고
 * ICH E2B(R3)는 interacting 약을 전부 suspect로 취급하므로,
 * 확인된 상호작용(known)은 단독 설명 불가(false)와 동일하게,
 * 의심 상호작용(suspected)은 감점 없는 미상(null)으로 취급한다.
 * 상호작용 축이 배제 케이스보다 등급을 올리는 경우는 없다.
 */
export function effectiveConcomCanExplain(facts: ClinicalFactsPayload): boolean | null {
  if (facts.interactionContribution === 'known') return false;
  if (facts.interactionContribution === 'suspected') {
    return facts.concomCanExplain === false ? false : null;
  }
  return facts.concomCanExplain;
}

/** 병용약 항목 메모. 상호작용 축이 점수에 반영된 이유를 자연어로 남긴다. */
export function concomItemNote(
  facts: ClinicalFactsPayload,
  scale: 'kor' | 'naranjo',
  fallback: string,
): string {
  const effective = effectiveConcomCanExplain(facts);
  if (effective === false) {
    if (facts.interactionContribution === 'known') {
      return scale === 'kor'
        ? '확인된 약물상호작용 기여 — 병용약물 단독으로 설명 불가 (+2)'
        : '확인된 상호작용 기여 — 단독 대체 원인 없음 (+2)';
    }
    return scale === 'kor' ? '병용약물 단독으로 설명 불가 (+2)' : '대체 원인(병용약·기저질환) 없음 (+2)';
  }
  if (effective === true) {
    return scale === 'kor' ? '병용약물 단독으로 설명 가능 (-3)' : '대체 원인 존재 (-1)';
  }
  if (facts.interactionContribution === 'suspected') {
    return scale === 'kor'
      ? '상호작용 기여 의심 — 병용약 단독 설명으로 감점하지 않음 (0)'
      : '상호작용 기여 의심 — 단독 대체 원인으로 감점하지 않음 (0)';
  }
  return fallback;
}

export function computeWhoGrade(facts: ClinicalFactsPayload): string {
  const state = resolveTemporalState(facts);
  if (state === 'contradictory') return 'Unlikely (가능성 적음)';
  if (state === 'missing_unverifiable') return 'Unassessable (평가불가)';
  if (state === 'missing_supplementable' || state === 'plausible_window_only') {
    return 'Conditional (평가곤란)';
  }
  if (
    facts.dechallengeImproved === true &&
    effectiveConcomCanExplain(facts) === false &&
    facts.nonDrugExplain === false &&
    facts.rechallengeRecurred === true
  ) {
    return 'Certain (확실함)';
  }
  if (
    facts.dechallengeImproved === true &&
    effectiveConcomCanExplain(facts) === false &&
    facts.nonDrugExplain === false
  ) {
    return 'Probable (상당히 확실함)';
  }
  return 'Possible (가능함)';
}

export function computeKorGrade(score: number): string {
  return score >= 12 ? 'Certain' : score >= 6 ? 'Probable' : score >= 2 ? 'Possible' : 'Unlikely';
}

export function computeNaranjoGrade(score: number): string {
  return score >= 9 ? 'Definite' : score >= 5 ? 'Probable' : score >= 1 ? 'Possible' : 'Doubtful';
}

export function computeCtcaeSummary(facts: ClinicalFactsPayload): string {
  const saeText =
    facts.saeHospitalization || facts.saeMedicallyImportant
      ? '중대성(SAE) 검토'
      : '비중대';
  const validGrade =
    Number.isInteger(facts.ctcaeGrade) && facts.ctcaeGrade >= 1 && facts.ctcaeGrade <= 5
      ? facts.ctcaeGrade
      : 0;
  return `CTCAE ${validGrade ? `G${validGrade}` : '미평가'} · ${saeText}`;
}

/** 1차 주입반응(firstDoseIrr) 편향 없이 재투여·정책만으로 라벨 안내를 결정한다. */
export function computeEmrLabelAdvice(facts: ClinicalFactsPayload, policy: 'clinical' | 'strict'): string {
  if (policy === 'strict' || facts.rechallengeRecurred === true) {
    return '주의 경고 라벨 등록 검토 (보수적 규제 기준)';
  }
  return '임상 경과 및 재투여 여부에 따라 알레르기 라벨 판단';
}

export interface WhatIfCondition {
  condition: string;
  current: string;
  ifSatisfied: string;
  missingCriteria: string[];
}

/** 경계 사례에서 등급이 바뀌는 조건(민감도 What-If)을 결정론적으로 계산한다. */
export function buildTemporalWhatIfMatrix(facts: ClinicalFactsPayload, currentWho: string): WhatIfCondition[] {
  const state = resolveTemporalState(facts);
  const temporalOk = effectiveTemporalOk(facts);
  const missing: string[] = [];
  if (temporalOk !== true) missing.push('발현일과 투약 시작일의 명시적 선후관계');
  if (facts.dechallengeImproved !== true) missing.push('중단·감량 후 호전 확인');
  if (effectiveConcomCanExplain(facts) !== false) missing.push('병용약 단독 설명 배제');
  if (facts.nonDrugExplain !== false) missing.push('비약물 대체원인 배제');
  if (facts.rechallengeRecurred !== true) missing.push('재투여 시 재발 확인');
  const rows: WhatIfCondition[] = [];
  if (state === 'missing_supplementable' || state === 'plausible_window_only') {
    rows.push({
      condition: '추가 차트·질의로 발현일이 투약 시작 이후로 확인됨',
      current: currentWho,
      ifSatisfied: 'Possible (가능함) — 중단 후 호전·대체원인 배제 시 Probable 검토',
      missingCriteria: missing,
    });
  }
  if (temporalOk === true && currentWho.startsWith('Possible')) {
    rows.push({
      condition: '중단 후 호전과 대체원인 배제가 모두 명시됨',
      current: currentWho,
      ifSatisfied: 'Probable (상당히 확실함)',
      missingCriteria: missing,
    });
  }
  if (currentWho.startsWith('Probable')) {
    rows.push({
      condition: '동일 약물 재투여 후 재발 확인',
      current: currentWho,
      ifSatisfied: 'Certain (확실함)',
      missingCriteria: missing,
    });
  }
  return rows;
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
