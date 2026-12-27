import {
  buildTemporalWhatIfMatrix,
  computeWhoGrade,
  effectiveTemporalOk,
  resolveTemporalState,
} from '../causalityRules';
import { findAiRepairableSelfContradiction } from '../causalityScoring';
import { extractExplicitOpinionWhoKey } from '../opinionGradeContext';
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

/** V5. Tier 1 Guideline Audit: 공식 기준 불변식을 차단하고 LLM·규칙 차이는 비교 카드로 제출한다. */
export function verifyTier1GuidelineAudit(input: Tier1AuditInput): Tier1AuditResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const cards: ComparisonCard[] = [];
  const state = resolveTemporalState(input.facts);
  const temporalOk = effectiveTemporalOk(input.facts);
  const aiFacts = input.authoritativeFacts ?? input.facts;
  const aiState = resolveTemporalState(aiFacts);
  const aiTemporalOk = effectiveTemporalOk(aiFacts);
  const ruleGrade = input.ruleWho ?? input.ruleEval?.who ?? computeWhoGrade(input.facts);
  const llmGrade = input.aiWho ?? input.aiEval?.who ?? extractExplicitOpinionWhoKey(input.opinion) ?? undefined;
  const officialViolations: Array<{ message: string; source: '규칙' | 'AI'; ruleKey: string }> = [];
  for (const [source, grade] of [['규칙', ruleGrade], ['AI', llmGrade]] as const) {
    const key = gradeKey(grade);
    if (!grade || !key) continue;
    const rank = GRADE_RANK[key];
    if (source === '규칙') {
      if (state === 'contradictory' && key !== 'unlikely') {
        officialViolations.push({ source, ruleKey: 'temporal_reversal', message: `${source} 판정 ${grade}: 투약 전 발현(시간 역전)인데 Unlikely로 평가하지 않았습니다.` });
      }
      if (state === 'missing_unverifiable' && key !== 'unassessable') {
        officialViolations.push({ source, ruleKey: 'missing_unverifiable', message: `${source} 판정 ${grade}: 보완 불가한 정보 부족은 Unassessable이어야 합니다.` });
      }
      if (state === 'missing_supplementable' || state === 'plausible_window_only') {
        if (rank >= 4) {
          officialViolations.push({ source, ruleKey: 'temporal_unconfirmed_high', message: `${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Probable 이상입니다.` });
        } else if (rank === 3) {
          officialViolations.push({ source, ruleKey: 'temporal_unconfirmed_possible', message: `${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Possible로 평가했습니다(공식 기준은 Conditional).` });
        }
      } else if (state !== 'contradictory' && state !== 'missing_unverifiable' && temporalOk !== true && rank >= 4) {
        officialViolations.push({ source, ruleKey: 'temporal_unconfirmed_high', message: `${source} 판정 ${grade}: 시간적 선후관계가 확정되지 않았는데 Probable 이상입니다.` });
      }
      if (input.facts.dechallengeImproved !== true && rank >= 4) {
        officialViolations.push({ source, ruleKey: 'dechallenge_no', message: `${source} 판정 ${grade}: 중단·감량 후 호전이 확인되지 않았는데 Probable 이상입니다.` });
      }
      if ((input.facts.concomCanExplain !== false || input.facts.nonDrugExplain !== false) && rank >= 4) {
        officialViolations.push({ source, ruleKey: 'alt_cause', message: `${source} 판정 ${grade}: 대체 원인이 배제되지 않았는데 Probable 이상입니다.` });
      }
      if (key === 'certain' && input.facts.rechallengeRecurred !== true) {
        officialViolations.push({ source, ruleKey: 'certain_unconfirmed', message: `${source} 판정 ${grade}: 재투여 시 재발이 확인되지 않았는데 Certain입니다.` });
      }
      continue;
    }
    // AI 판정은 표·평가자 답변·잠금으로 확인된 객관적 모순만 차단하고 자유서술 단서는 비교 카드·경고로 남긴다.
    if (aiState === 'contradictory' && key !== 'unlikely') {
      officialViolations.push({ source, ruleKey: 'temporal_reversal', message: `${source} 판정 ${grade}: 투약 전 발현(시간 역전)인데 Unlikely로 평가하지 않았습니다.` });
    }
    if (aiState === 'missing_unverifiable' && key !== 'unassessable') {
      officialViolations.push({ source, ruleKey: 'missing_unverifiable', message: `${source} 판정 ${grade}: 보완 불가한 정보 부족은 Unassessable이어야 합니다.` });
    }
    // 확인하지 못한 기준(미상)은 오류가 아니다. 아래 비교 카드의 부족한 기준으로만 보여 준다.
    if (aiFacts.dechallengeImproved === false && rank >= 4) {
      officialViolations.push({ source, ruleKey: 'dechallenge_no', message: `${source} 판정 ${grade}: 중단·감량 후 호전되지 않았는데 Probable 이상입니다.` });
    }
    if (key === 'certain' && aiFacts.rechallengeRecurred !== true && aiFacts.specificTestPositive !== true) {
      officialViolations.push({ source, ruleKey: 'certain_unconfirmed', message: `${source} 판정 ${grade}: 재투여 시 재발 또는 결정적 특이검사가 확인되지 않았는데 Certain입니다.` });
    }
    if ((aiFacts.concomCanExplain === true || aiFacts.nonDrugExplain === true) && rank >= 4) {
      officialViolations.push({ source, ruleKey: 'alt_cause', message: `${source} 판정 ${grade}: 단독으로 설명 가능한 대체 원인이 있는데 Probable 이상입니다.` });
    }
    const selfContradiction = findAiRepairableSelfContradiction(
      grade,
      input.aiKorItems,
      aiFacts,
      input.lockedKorItems,
      input.alternativeCauseAnswered,
    );
    if (selfContradiction) {
      violations.push({
        code: 'V5',
        severity: 'error',
        message: selfContradiction.message,
        details: { kind: 'ai_self_contradiction', subtype: selfContradiction.subtype, repairable: true },
      });
    }
  }
  const seenOfficial = new Set<string>();
  for (const item of officialViolations) {
    if (seenOfficial.has(item.message)) continue;
    seenOfficial.add(item.message);
    violations.push({
      code: 'V5',
      severity: 'error',
      message: item.message,
      details: { kind: 'official_v5', source: item.source, ruleKey: item.ruleKey },
    });
  }
  if (llmGrade && ruleGrade && gradeKey(llmGrade) !== gradeKey(ruleGrade)) {
    const current = computeWhoGrade(input.facts);
    const whatIf = buildTemporalWhatIfMatrix(input.facts, current);
    const missingCriteria: string[] = [];
    if (aiTemporalOk !== true) missingCriteria.push('시간적 선후관계');
    if (aiFacts.dechallengeImproved !== true) missingCriteria.push('중단 후 호전');
    if (aiFacts.concomCanExplain !== false) missingCriteria.push('병용약 설명 배제');
    if (aiFacts.nonDrugExplain !== false) missingCriteria.push('비약물 대체원인 배제');
    if (aiFacts.rechallengeRecurred !== true) missingCriteria.push('재투여 재발');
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
