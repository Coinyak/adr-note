import type { AdrCase } from '../../types/adr';
import { OFF_SCALE_MARK, sanitizeAndScoreAiChecklist } from '../../domain/causalityScoring';
import { reconcileOpinionCausality, shortNaranjoScore, shortWhoLabel } from '../../domain/evalChecklist';
import { severityRecordNotices } from '../../domain/severityInference';
import type { OpinionCausalityConflict } from '../../domain/evalChecklistOpinion';
import { drugNameMatches } from '../pairEvaluation';

type PairEval = NonNullable<AdrCase['evalSummary']['pairEvals']>[number];

export interface ReviewCausalityGuardResult {
  working: AdrCase;
  conflicts: OpinionCausalityConflict[];
}

/** Adds AI-vs-final grade warnings and reconciles opinion causality against final pair grades. */
export function applyReviewCausalityGuardrails(
  working: AdrCase,
  aiPairsBeforeRules: PairEval[],
  guardrailWarnings: Set<string>,
): ReviewCausalityGuardResult {
      severityRecordNotices(working).forEach((notice) => guardrailWarnings.add(notice));
      for (const pair of working.evalSummary.pairEvals || []) {
        for (const [scale, items] of [['한국형', pair.korItems], ['Naranjo', pair.naranjoItems]] as const) {
          const changed = items?.filter((item) => !item.locked && item.note?.includes(OFF_SCALE_MARK)) ?? [];
          if (changed.length > 0) {
            guardrailWarnings.add(
              `${pair.drug} — ${pair.term}의 ${scale} ${changed.map((item) => item.label).join(', ')}: AI가 ${OFF_SCALE_MARK}를 주어 더 높지 않은 공식 점수로 바꿨습니다. 평가표에서 확인하세요.`,
            );
          }
        }
        // AI가 등록명의 일부만 돌려주거나 반대로 더 긴 표기를 돌려줘도 같은 쌍으로 본다.
        const candidates = aiPairsBeforeRules.filter(
          (item) =>
            item.term === pair.term &&
            (drugNameMatches(pair.drug, item.drug) || drugNameMatches(item.drug, pair.drug)),
        );
        const aiPair = candidates.length === 1 ? candidates[0] : undefined;
        if (aiPair?.who && shortWhoLabel(aiPair.who) !== shortWhoLabel(pair.who)) {
          guardrailWarnings.add(
            `${pair.drug} — ${pair.term}의 AI 인과성(${shortWhoLabel(aiPair.who)})과 최종 평가표(${shortWhoLabel(pair.who)})가 다릅니다. 검토의견의 등급을 확인하세요.`,
          );
        }
      }
      for (const pair of working.evalSummary.pairEvals || []) {
        const candidates = aiPairsBeforeRules.filter(
          (item) =>
            item.term === pair.term &&
            (drugNameMatches(pair.drug, item.drug) || drugNameMatches(item.drug, pair.drug)),
        );
        const aiPair = candidates.length === 1 ? candidates[0] : undefined;
        const sanitizedAiNaranjo = aiPair?.naranjoItems?.length
          ? sanitizeAndScoreAiChecklist(
              aiPair.naranjoItems,
              'naranjo',
              pair.naranjoItems?.filter((item) => item.locked),
              pair.naranjoItems,
            )?.summary
          : undefined;
        const aiNaranjo = sanitizedAiNaranjo || (aiPair?.naranjo !== '미평가' ? aiPair?.naranjo : '');
        if (aiNaranjo && shortNaranjoScore(aiNaranjo) !== shortNaranjoScore(pair.naranjo)) {
          guardrailWarnings.add(
            `${pair.drug} — ${pair.term}의 AI Naranjo(${shortNaranjoScore(aiNaranjo)})와 최종 평가표(${shortNaranjoScore(pair.naranjo)})가 다릅니다.`,
          );
        }
      }

      let conflicts: OpinionCausalityConflict[] = [];
      if (working.opinion.trim()) {
        // 혼합 다중 쌍은 자동 덮어쓰지 않고 문장별 충돌을 UI 선택 적용 카드로 전달한다.
        const reconciled = reconcileOpinionCausality(working.opinion, working.evalSummary);
        if (reconciled.warnings.length > 0) {
          if (reconciled.conflicts.length > 0) {
            conflicts = reconciled.conflicts;
          } else if (reconciled.opinion !== working.opinion) {
            working = { ...working, opinion: reconciled.opinion };
          }
          reconciled.warnings.forEach((warning) => guardrailWarnings.add(warning));
        }
      }
  return { working, conflicts };
}
