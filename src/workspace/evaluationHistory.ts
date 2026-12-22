import type {
  AdrCase,
  EvaluationHistoryEntry,
  EvaluationPairSnapshot,
  EvaluationRuleSetSnapshot,
  PolicyMode,
  ReportConfig,
  WritingSettings,
} from '../types/adr';
import { shortWhoLabel } from '../domain/evalChecklist';
import { computeReviewHash } from '../domain/adrUpdate';
import { getActiveEvaluationProfile } from '../utils/reportConfig';
import { analyzeRuleApplicationPlan } from '../utils/ruleApplication';
import { rebuildCaseTexts } from '../utils/ruleEngine';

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
  writingSettings?: WritingSettings;
  provider: string;
  model: string;
  aiOpinion?: boolean;
  reviewedAt?: string;
  reviewedHash?: string;
}): EvaluationHistoryEntry {
  const { curCase, reportConfig, caseRules, policy, writingSettings, provider, model, reviewedAt, reviewedHash } = params;
  const profileId = reportConfig.activeEvaluationProfileId ?? null;
  const profile = getActiveEvaluationProfile(reportConfig.evaluationProfiles, reportConfig.activeEvaluationProfileId);
  const criteria = (
    reportConfig.activeEvaluationCriteria !== undefined
      ? reportConfig.activeEvaluationCriteria
      : profile?.criteria ?? ''
  ).trim();
  const delivered = analyzeRuleApplicationPlan({ reportConfig, caseRules, policy: policy ?? 'clinical', writingSettings, requestScope: 'review' })
    .applied.filter((rule) => rule.source !== 'system' && rule.scope !== 'fallback');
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
    deliveredRules: delivered.map(({ scope, text }) => ({ scope, text })),
    evalTools: { ...reportConfig.evalTools },
    ...(writingSettings?.format ? { writingFormat: writingSettings.format } : {}),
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
    ...(params.aiOpinion === false ? { aiOpinion: false } : {}),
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

/** Applies the evaluation-history entry, model, and applied-rule label after a review. */
export function finalizeEvaluationMetadata(
  curCase: AdrCase,
  params: {
    reportConfig: ReportConfig;
    caseRules: readonly string[];
    policy?: PolicyMode;
    writingSettings?: WritingSettings;
    provider: string;
    model: string;
    aiOpinion?: boolean;
  },
): AdrCase {
  const entry = buildEvaluationHistoryEntry({
    curCase,
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
    provider: params.provider,
    model: params.model,
    aiOpinion: params.aiOpinion,
    reviewedAt: curCase.reviewedAt,
    reviewedHash: curCase.reviewedHash,
  });
  const ruleSummary = analyzeRuleApplicationPlan({
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
    requestScope: 'review',
  });
  return {
    ...curCase,
    lastReviewModel: { provider: params.provider, model: params.model },
    reviewRuleSetLabel: [
      params.reportConfig.activeEvaluationProfileName || '평가 방식 없음',
      `요청 전달 ${ruleSummary.applied.length}건`,
      ...(ruleSummary.notApplied.length ? [`제외 ${ruleSummary.notApplied.length}건`] : []),
    ].join(' · '),
    evaluationHistory: [...(curCase.evaluationHistory || []), entry],
  };
}

/** Rebuilds a rule-evaluated case and records the evaluation history entry in one step. */
export function rebuildCaseWithRuleHistory(params: {
  current: AdrCase;
  nextCase: AdrCase;
  reportConfig: ReportConfig;
  caseRules: readonly string[];
  policy?: PolicyMode;
  writingSettings?: WritingSettings;
}): AdrCase {
  const rebuilt = rebuildCaseTexts(
    {
      ...params.current,
      adrRows: params.nextCase.adrRows,
      evalSummary: params.nextCase.evalSummary,
      aiCausalityNote: undefined,
    },
    params.reportConfig,
    false,
  );
  const historyEntry = buildEvaluationHistoryEntry({
    curCase: rebuilt,
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
    provider: 'rules',
    model: 'local',
  });
  return {
    ...rebuilt,
    evaluationHistory: [...(rebuilt.evaluationHistory || []), historyEntry],
  };
}

export interface EvaluationSnapshot {
  hash: string;
  evalSummary: string;
  evidence: string;
}

export function evaluationSnapshot(source: AdrCase): EvaluationSnapshot {
  return {
    hash: computeReviewHash(source),
    evalSummary: JSON.stringify(source.evalSummary),
    evidence: JSON.stringify(source.evidence),
  };
}

export function evaluationSnapshotMatches(snapshot: EvaluationSnapshot, current: AdrCase): boolean {
  return computeReviewHash(current) === snapshot.hash &&
    JSON.stringify(current.evalSummary) === snapshot.evalSummary &&
    JSON.stringify(current.evidence) === snapshot.evidence;
}
