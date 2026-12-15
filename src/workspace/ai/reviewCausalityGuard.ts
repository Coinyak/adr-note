import type { AdrCase } from '../../types/adr';
import { reconcileOpinionCausality, shortNaranjoScore, shortWhoLabel } from '../../domain/evalChecklist';
import { drugNameMatches } from '../pairEvaluation';

type PairEval = NonNullable<AdrCase['evalSummary']['pairEvals']>[number];

/** Adds AI-vs-final grade warnings and reconciles opinion causality against final pair grades. */
export function applyReviewCausalityGuardrails(
  working: AdrCase,
  aiPairsBeforeRules: PairEval[],
  guardrailWarnings: Set<string>,
): AdrCase {
      for (const pair of working.evalSummary.pairEvals || []) {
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
        if (aiPair?.naranjo && aiPair.naranjo !== '미평가' && shortNaranjoScore(aiPair.naranjo) !== shortNaranjoScore(pair.naranjo)) {
          guardrailWarnings.add(
            `${pair.drug} — ${pair.term}의 AI Naranjo(${shortNaranjoScore(aiPair.naranjo)})와 최종 평가표(${shortNaranjoScore(pair.naranjo)})가 다릅니다.`,
          );
        }
      }

      if (working.opinion.trim()) {
        const pairList = working.evalSummary.pairEvals || [];
        const hasUniformWho =
          pairList.length <= 1 ||
          new Set(pairList.map((pair) => shortWhoLabel(pair.who))).size === 1;
        if (hasUniformWho || working.evalSummary.who.includes('Unassessable')) {
          const reconciled = reconcileOpinionCausality(working.opinion, working.evalSummary);
          if (reconciled.warnings.length > 0) {
            working = { ...working, opinion: reconciled.opinion };
            reconciled.warnings.forEach((warning) => guardrailWarnings.add(warning));
          }
        }
      }
  return working;
}
