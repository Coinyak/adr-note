import {
  computeWhoGrade,
  effectiveTemporalOk,
  resolveTemporalState,
} from '../causalityRules';
import { findAiRepairableSelfContradiction } from '../causalityScoring';
import { resolveChecklistSlot } from '../scaleTotal';
import { deriveRechallengeRecurred } from '../temporalFacts';
import { extractExplicitOpinionWhoKey } from '../opinionGradeContext';
import type {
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

/** 표의 재투여 칸이나 AI의 한국형 7번·Naranjo 4번이 재발을 적었는지. 의심약이 여럿이면 약마다 있어야 한다. */
function recurrenceRecorded(input: Tier1AuditInput): boolean {
  const scored = (items: readonly { label: string; score: number }[] | undefined, kind: 'kor' | 'naranjo', slot: number) =>
    Boolean(items?.some((item) => resolveChecklistSlot(item.label, kind) === slot && item.score > 0));
  if (scored(input.aiKorItems, 'kor', 7)) return true;
  const name = (drug: unknown) => String(drug ?? '').trim().toLowerCase();
  const fromRows = (input.suspectRows ?? []).filter((row) => deriveRechallengeRecurred(String(row.rechallenge ?? '')) === true);
  const fromPairs = (input.aiPairs ?? []).filter((pair) => scored(pair.korItems, 'kor', 7) || scored(pair.naranjoItems, 'naranjo', 4));
  const supported = [...fromRows, ...fromPairs].map((entry) => name(entry.drug));
  const drugs = new Set((input.suspectRows?.length ? input.suspectRows : input.aiPairs ?? []).map((entry) => name(entry.drug)));
  return drugs.size <= 1 ? supported.length > 0 : [...drugs].every((drug) => supported.includes(drug));
}

/** V5. Tier 1 Guideline Audit: 공식 기준 불변식을 검사한다. 규칙 등급과 AI 등급이 다르다는 것만으로는 알리지 않는다. */
export function verifyTier1GuidelineAudit(input: Tier1AuditInput): Tier1AuditResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const state = resolveTemporalState(input.facts);
  const temporalOk = effectiveTemporalOk(input.facts);
  const confirmed = input.authoritativeFacts ?? input.facts;
  const aiFacts = recurrenceRecorded(input) ? { ...confirmed, rechallengeRecurred: true } : confirmed;
  const aiState = resolveTemporalState(aiFacts);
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
    // AI 판정은 표·평가자 답변·잠금으로 확인된 객관적 모순만 차단하고 자유서술 단서는 쓰지 않는다.
    if (aiState === 'contradictory' && key !== 'unlikely') {
      officialViolations.push({ source, ruleKey: 'temporal_reversal', message: `${source} 판정 ${grade}: 투약 전 발현(시간 역전)인데 Unlikely로 평가하지 않았습니다.` });
    }
    if (aiState === 'missing_unverifiable' && key !== 'unassessable') {
      officialViolations.push({ source, ruleKey: 'missing_unverifiable', message: `${source} 판정 ${grade}: 보완 불가한 정보 부족은 Unassessable이어야 합니다.` });
    }
    // 확인하지 못한 기준(미상)은 오류가 아니다.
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
        details: { kind: 'ai_self_contradiction', subtype: selfContradiction.subtype },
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
      details: {
        kind: 'official_v5', source: item.source, ruleKey: item.ruleKey,
        ...(item.source === 'AI' && input.pairKey && (input.aiWho ?? input.aiEval?.who) ? { pairKey: input.pairKey } : {}),
      },
    });
  }
  return { code: 'V5', ok: violations.length === 0, violations, warnings };
}
