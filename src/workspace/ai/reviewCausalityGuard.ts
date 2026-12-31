import type { AdrCase, PolicyMode, ReportConfig, WritingSettings } from '../../types/adr';
import { reconcileOpinionCausality, shortWhoLabel } from '../../domain/evalChecklist';
import { severityRecordNotices } from '../../domain/severityInference';
import type { OpinionCausalityConflict } from '../../domain/evalChecklistOpinion';
import type { GradeRecheckEvent } from './gradeRecheck';
import { buildLocalProseOpinion } from '../../utils/ruleEngine';
import { validAiWhoGrade } from '../caseCausality';
import { classifyDrugMatch, normalizePairPart, pairKey } from '../pairEvaluation';

type PairEval = NonNullable<AdrCase['evalSummary']['pairEvals']>[number];

export const MISSING_AI_OPINION_NOTICE =
  'AI 응답에 검토의견이 없어 비워 두었습니다. 다시 리뷰하거나 직접 작성해 주세요.';
export const KEPT_EXISTING_OPINION_NOTICE =
  '새 AI 응답에 검토의견이 빠져 기존 의견을 유지했습니다. 다시 리뷰하거나 직접 수정해 주세요.';
export const CASE_LEVEL_AI_WHO_NOTICE =
  '사례 단위 판정이며 약물·이상반응별 AI 등급이 없어 쌍별 규칙 판정과 다를 수 있습니다.';

/**
 * 성공한 새 AI 응답이 검토의견을 누락하면 기존 의견(수동·자동 모두)을 유지하고 안내만 남기며,
 * 빈칸이면 로컬 문장으로 채우지 않고 누락 안내만 남긴다.
 * skipAi·오프라인·실패·형식 오류(newAiReview=false)에서만 기존 규칙 검토의견을 생성한다.
 */
export function applyReviewOpinionFallback(params: {
  working: AdrCase;
  newAiReview: boolean;
  opinionMissing?: boolean;
  aiOpinionError: string;
  reportConfig: ReportConfig;
  caseRules: readonly string[];
  writingSettings?: WritingSettings;
  policy: PolicyMode;
  guardrailWarnings: Set<string>;
  /** 등급 재확인에서 이미 통합 안내를 생성한 사건 목록. */
  recheckEvents?: readonly GradeRecheckEvent[];
}): { working: AdrCase; changed: boolean } {
  const { working, newAiReview, opinionMissing, aiOpinionError, guardrailWarnings, recheckEvents } = params;
  if (aiOpinionError) return { working, changed: false };
  if (newAiReview && opinionMissing) {
    if (working.opinion.trim()) {
      const alreadyNoticed = Boolean(recheckEvents?.some((event) => event.kind === 'kept_existing_opinion_on_grade_change'));
      if (!alreadyNoticed) guardrailWarnings.add(KEPT_EXISTING_OPINION_NOTICE);
    } else if (!working.customOpinionEdited) {
      guardrailWarnings.add(MISSING_AI_OPINION_NOTICE);
    }
    return { working, changed: false };
  }
  if (working.opinion.trim() || working.customOpinionEdited) {
    return { working, changed: false };
  }
  if (newAiReview) {
    guardrailWarnings.add(MISSING_AI_OPINION_NOTICE);
    return { working, changed: false };
  }
  if (working.evalSummary.who === '미평가') {
    return { working, changed: false };
  }
  const localOpinion = buildLocalProseOpinion(working, params.reportConfig, {
    caseRules: params.caseRules,
    writingSettings: params.writingSettings,
    policy: params.policy,
  });
  if (!localOpinion) return { working, changed: false };
  return { working: { ...working, opinion: localOpinion, showOpinion: true }, changed: true };
}

export interface ReviewCausalityGuardResult {
  working: AdrCase;
  conflicts: OpinionCausalityConflict[];
}

export interface ReviewCausalityGuardOptions {
  /** 기존 의견을 유지해야 할 때(의견 누락·형식 오류·오프라인·실패) reconcile 변경을 생략한다. */
  preserveOpinion?: boolean;
  /** 유효 쌍별 WHO 없이 새 AI가 반환한 사례 단위 WHO 등급. */
  aiCaseWho?: string;
  /** 등급 재확인에서 이미 같은 (약, 이상반응) 쌍의 WHO 불일치를 알렸는지 확인하는 사건 목록. */
  recheckEvents?: readonly GradeRecheckEvent[];
}

function isCoveredByRecheckEvent(
  conflict: OpinionCausalityConflict,
  recheckEvents: readonly GradeRecheckEvent[] | undefined,
): boolean {
  if (conflict.field !== 'who' || !recheckEvents?.length) return false;
  const targetKey = conflict.pairKey === 'case' ? null : pairKey(conflict.term, conflict.drug);
  return recheckEvents.some((event) => {
    if (event.kind !== 'opinion_fix_incomplete') return false;
    if (targetKey === null) return event.changed.length > 0;
    return event.changed.some((item) => pairKey(item.term, item.drug) === targetKey);
  });
}

/** Adds AI-vs-final grade warnings and reconciles opinion causality against final pair grades. */
export function applyReviewCausalityGuardrails(
  working: AdrCase,
  aiPairsBeforeRules: PairEval[],
  guardrailWarnings: Set<string>,
  opts?: ReviewCausalityGuardOptions,
): ReviewCausalityGuardResult {
      severityRecordNotices(working).forEach((notice) => guardrailWarnings.add(notice));
      const pairEvals = working.evalSummary.pairEvals || [];
      for (const pair of pairEvals) {
        // AI가 등록명의 일부만 돌려주거나 반대로 더 긴 표기를 돌려줘도 충돌 없이 유일할 때만 같은 쌍으로 본다.
        const termKey = normalizePairPart(pair.term);
        const sameTermAi = aiPairsBeforeRules.filter((item) => normalizePairPart(item.term) === termKey);
        const exact = sameTermAi.filter((item) => classifyDrugMatch(pair.drug, item.drug) === 'exact');
        const candidates = exact.length > 0
          ? exact
          : sameTermAi.filter((item) => classifyDrugMatch(pair.drug, item.drug) === 'compatible');
        const uniqueBack = candidates.length === 1
          && pairEvals.filter((p) => {
            if (normalizePairPart(p.term) !== termKey) return false;
            const kind = classifyDrugMatch(p.drug, candidates[0].drug);
            return kind === 'exact' || kind === 'compatible';
          }).length === 1;
        const aiPair = exact.length === 1 || uniqueBack ? candidates[0] : undefined;
        if (aiPair?.who && validAiWhoGrade(aiPair.who) && shortWhoLabel(aiPair.who) !== shortWhoLabel(pair.who)) {
          guardrailWarnings.add(
            `${pair.drug} — ${pair.term}의 AI 인과성(${shortWhoLabel(aiPair.who)})과 최종 평가표(${shortWhoLabel(pair.who)})가 다릅니다. 검토의견의 등급을 확인하세요.`,
          );
        }
      }
      const validCaseWho = validAiWhoGrade(opts?.aiCaseWho);
      if (validCaseWho) {
        const hasRealAiPairWho = pairEvals.some((pair) => Boolean(validAiWhoGrade(pair.aiWho)));
        const hasManualLock = Boolean(working.evalSummary.whoLockedFor) || pairEvals.some((pair) => pair.whoLocked);
        const hasRuleEvaluatedPair = pairEvals.some((pair) => Boolean(validAiWhoGrade(pair.ruleWho)));
        if (!hasRealAiPairWho && !hasManualLock && hasRuleEvaluatedPair && working.evalSummary.who === validCaseWho) {
          guardrailWarnings.add(CASE_LEVEL_AI_WHO_NOTICE);
        }
      }

      let conflicts: OpinionCausalityConflict[] = [];
      if (!opts?.preserveOpinion && working.opinion.trim()) {
        // 혼합 다중 쌍은 자동 덮어쓰지 않고 문장별 충돌을 UI 선택 적용 카드로 전달한다.
        const reconciled = reconcileOpinionCausality(working.opinion, working.evalSummary);
        if (reconciled.warnings.length > 0) {
          if (reconciled.conflicts.length > 0) {
            conflicts = reconciled.conflicts;
          } else if (reconciled.opinion !== working.opinion) {
            working = { ...working, opinion: reconciled.opinion };
          }
          const suppressedWarnings = new Set(
            reconciled.conflicts
              .filter((conflict) => isCoveredByRecheckEvent(conflict, opts?.recheckEvents))
              .map((conflict) => conflict.warningText)
              .filter((text): text is string => Boolean(text)),
          );
          reconciled.warnings.forEach((warning) => {
            if (!suppressedWarnings.has(warning)) guardrailWarnings.add(warning);
          });
        }
      }
  return { working, conflicts };
}
