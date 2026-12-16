import {
  buildTemporalWhatIfMatrix,
  computeWhoGrade,
  effectiveTemporalOk,
  resolveTemporalState,
} from '../causalityRules';
import type {
  ComparisonCard,
  Tier1AuditInput,
  Tier1AuditResult,
  VerificationViolation,
} from './types';

type GradeKey = 'certain' | 'probable' | 'possible' | 'unlikely' | 'conditional' | 'unassessable';

const GRADE_RANK: Record<GradeKey, number> = {
  certain: 5,
  probable: 4,
  possible: 3,
  conditional: 2,
  unlikely: 1,
  unassessable: 0,
};

function gradeKey(grade?: string): GradeKey | null {
  const key = (grade ?? '').match(/(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/i)?.[1]?.toLowerCase();
  return key && key in GRADE_RANK ? key as GradeKey : null;
}

function explicitOpinionWho(opinion?: string): string | undefined {
  const text = opinion ?? '';
  const match = text.match(
    /(?:WHO[-\s]?UMC(?:\s*기준)?(?:\s*(?:으로는|로는|에서는|에서|상|은|는|이|가|[:：]))?|인과성\s*등급\s*(?:은|는|이|가|[:：])?)\s*(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)\b/i,
  );
  return match?.[1];
}

/** V5. Tier 1 Guideline Audit: 공식 기준 불변식을 차단하고 LLM·규칙 차이는 비교 카드로 제출한다. */
export function verifyTier1GuidelineAudit(input: Tier1AuditInput): Tier1AuditResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const cards: ComparisonCard[] = [];
  const state = resolveTemporalState(input.facts);
  const temporalOk = effectiveTemporalOk(input.facts);
  const ruleGrade = input.ruleWho ?? input.ruleEval?.who ?? computeWhoGrade(input.facts);
  const llmGrade = input.aiWho ?? input.aiEval?.who ?? explicitOpinionWho(input.opinion);
  const officialViolations: string[] = [];
  for (const [source, grade] of [['규칙', ruleGrade], ['AI', llmGrade]] as const) {
    const key = gradeKey(grade);
    if (!grade || !key) continue;
    const rank = GRADE_RANK[key];
    if (source === '규칙') {
      if (state === 'contradictory' && key !== 'unlikely') {
        officialViolations.push(`${source} 판정 ${grade}: 투약 전 발현(시간 역전)인데 Unlikely로 평가하지 않았습니다.`);
      }
      if (state === 'missing_unverifiable' && key !== 'unassessable') {
        officialViolations.push(`${source} 판정 ${grade}: 보완 불가한 정보 부족은 Unassessable이어야 합니다.`);
      }
      if (state === 'missing_supplementable' || state === 'plausible_window_only') {
        if (rank >= 4) {
          officialViolations.push(`${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Probable 이상입니다.`);
        } else if (rank === 3) {
          officialViolations.push(`${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Possible로 평가했습니다(공식 기준은 Conditional).`);
        }
      } else if (state !== 'contradictory' && state !== 'missing_unverifiable' && temporalOk !== true && rank >= 4) {
        officialViolations.push(`${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Probable 이상입니다.`);
      }
      if (input.facts.dechallengeImproved !== true && rank >= 4) {
        officialViolations.push(`${source} 판정 ${grade}: 중단·감량 후 호전이 확인되지 않았는데 Probable 이상입니다.`);
      }
      if ((input.facts.concomCanExplain !== false || input.facts.nonDrugExplain !== false) && rank >= 4) {
        officialViolations.push(`${source} 판정 ${grade}: 대체 원인이 배제되지 않았는데 Probable 이상입니다.`);
      }
      if (key === 'certain' && input.facts.rechallengeRecurred !== true) {
        officialViolations.push(`${source} 판정 ${grade}: 재투여 시 재발이 확인되지 않았는데 Certain입니다.`);
      }
      continue;
    }
    // AI 판정은 객관적 모순만 차단하고, 보완 가능하거나 주관 해석 차이는 비교 카드로 전달한다.
    if (state === 'contradictory' && key !== 'unlikely') {
      officialViolations.push(`${source} 판정 ${grade}: 투약 전 발현(시간 역전)인데 Unlikely로 평가하지 않았습니다.`);
    }
    if (state === 'missing_unverifiable' && key !== 'unassessable') {
      officialViolations.push(`${source} 판정 ${grade}: 보완 불가한 정보 부족은 Unassessable이어야 합니다.`);
    }
    if (state !== 'contradictory' && state !== 'missing_unverifiable' && temporalOk !== true && rank >= 4) {
      officialViolations.push(`${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Probable 이상입니다.`);
    }
    const noRecovery = input.facts.dechallengeImproved === false
      || (input.facts.dechallengeImproved !== true && !input.hasRecoveryEvidence);
    if (noRecovery && rank >= 4) {
      officialViolations.push(`${source} 판정 ${grade}: 중단·감량 후 호전이 확인되지 않았는데 Probable 이상입니다.`);
    }
    if (key === 'certain' && input.facts.rechallengeRecurred !== true && input.facts.specificTestPositive !== true) {
      officialViolations.push(`${source} 판정 ${grade}: 재투여 시 재발 또는 결정적 특이검사가 확인되지 않았는데 Certain입니다.`);
    }
    if ((input.facts.concomCanExplain === true || input.facts.nonDrugExplain === true) && rank >= 4) {
      officialViolations.push(`${source} 판정 ${grade}: 단독으로 설명 가능한 대체 원인이 있는데 Probable 이상입니다.`);
    }
  }
  for (const message of Array.from(new Set(officialViolations))) {
    violations.push({ code: 'V5', severity: 'error', message });
  }
  if (llmGrade && ruleGrade && gradeKey(llmGrade) !== gradeKey(ruleGrade)) {
    const current = computeWhoGrade(input.facts);
    const whatIf = buildTemporalWhatIfMatrix(input.facts, current);
    const missingCriteria: string[] = [];
    if (temporalOk !== true) missingCriteria.push('시간적 선후관계');
    if (input.facts.dechallengeImproved !== true) missingCriteria.push('중단 후 호전');
    if (input.facts.concomCanExplain !== false) missingCriteria.push('병용약 설명 배제');
    if (input.facts.nonDrugExplain !== false) missingCriteria.push('비약물 대체원인 배제');
    if (input.facts.rechallengeRecurred !== true) missingCriteria.push('재투여 재발');
    cards.push({
      kind: 'llm_vs_rule',
      scope: 'causality',
      llmGrade,
      ruleGrade,
      llmSpans: [],
      missingCriteria,
      whatIf,
      actionable: 'choose',
    });
    warnings.push(`AI 추론(${llmGrade})과 공식 규칙 계산(${ruleGrade})이 다릅니다. 평가자가 근거 스팬과 미충족 기준을 비교해 선택하세요.`);
  }
  return { code: 'V5', ok: violations.length === 0, violations, warnings, cards };
}

export function verifyV5Tier1GuidelineAudit(input: Tier1AuditInput): Tier1AuditResult {
  return verifyTier1GuidelineAudit(input);
}
