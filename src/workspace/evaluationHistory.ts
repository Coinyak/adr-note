import type {
  AdrCase,
  EvaluationHistoryEntry,
  EvaluationPairSnapshot,
  EvaluationRuleSetSnapshot,
  PolicyMode,
  ReportConfig,
} from '../types/adr';
import { shortWhoLabel } from '../domain/evalChecklist';
import { getActiveEvaluationProfile } from '../utils/reportConfig';

function pairKey(drug: string, term: string): string {
  return `${drug.trim()}::${term.trim()}`;
}

function unique(values: readonly string[]): string[] {
  return Array.from(new Set(values.map((item) => item.trim()).filter(Boolean)));
}

export function buildEvaluationHistoryEntry(params: {
  curCase: AdrCase;
  reportConfig: ReportConfig;
  caseRules: readonly string[];
  policy?: PolicyMode;
  provider: string;
  model: string;
  reviewedAt?: string;
  reviewedHash?: string;
}): EvaluationHistoryEntry {
  const { curCase, reportConfig, caseRules, policy, provider, model, reviewedAt, reviewedHash } = params;
  const profileId = reportConfig.activeEvaluationProfileId ?? null;
  const profile = getActiveEvaluationProfile(reportConfig.evaluationProfiles, reportConfig.activeEvaluationProfileId);
  const criteria = (
    reportConfig.activeEvaluationCriteria !== undefined
      ? reportConfig.activeEvaluationCriteria
      : profile?.criteria ?? ''
  ).trim();
  const ruleSet: EvaluationRuleSetSnapshot = {
    profileId,
    profileName: reportConfig.activeEvaluationProfileName || profile?.name || undefined,
    commonRuleIds: reportConfig.customRules.filter((rule) => rule.enabled).map((rule) => rule.id),
    caseRules: unique(caseRules),
    profileRuleIds: unique(reportConfig.activeEvaluationStyleRules ?? profile?.styleRules ?? []),
    ...(criteria ? { criteria } : {}),
    ...(policy ? { policy } : {}),
    // Keep the text as well as the id: a later edit can reuse an id or change it.
    commonRules: reportConfig.customRules
      .filter((rule) => rule.enabled)
      .map((rule) => ({ id: rule.id, text: rule.text.trim() }))
      .filter((rule) => rule.text),
  };
  const pairs: EvaluationPairSnapshot[] = (curCase.evalSummary.pairEvals || []).map((pair) => ({
    key: pairKey(pair.drug, pair.term),
    term: pair.term,
    drug: pair.drug,
    who: shortWhoLabel(pair.who),
    sae: pair.sae,
    ...(pair.ctcae ? { ctcae: pair.ctcae } : {}),
  }));
  return {
    id: `eval_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
    evaluatedAt: reviewedAt || new Date().toISOString(),
    model: { provider: provider || 'rules', model: model || 'local' },
    ruleSet,
    pairs,
    severity: curCase.evalSummary.ctcae || pairs[0]?.ctcae || '미평가',
    opinion: curCase.opinion,
    ...(reviewedHash ? { reviewedHash } : {}),
  };
}

export function appendEvaluationHistory(
  curCase: AdrCase,
  entry: EvaluationHistoryEntry,
): AdrCase {
  return {
    ...curCase,
    evaluationHistory: [...(curCase.evaluationHistory || []), entry],
  };
}
