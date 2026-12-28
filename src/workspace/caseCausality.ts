import {
  deriveSaeStatus,
  extractCtcaeGradeNumber,
  formatCtcaeSummary,
} from '../constants/ctcaeGuideline';
import { computeWhoGrade } from '../domain/causalityRules';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  buildDynamicConditions,
  deriveClinicalFacts,
  enrichChecklistItems,
  evaluateFactsLocalFallback,
  extractWhoKey,
  formatCausalityScaleSummary,
  inferObjectiveCtcaeFromCase,
  mergeLockedChecklistItems,
  reconcileAdrSeverity,
} from '../domain/evalChecklist';
import { evaluateCausalitySafe, type CausalityEvaluationResult } from '../services/tauri/clinical';
import { keptWho } from './whoChoice';
import type {
  AdrCase,
  CausalityChecklistItem,
  ExistingLockedItems,
  PairEval,
  PolicyMode,
  ReportConfig,
} from '../types/adr';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import { representativePair } from '../domain/gradeStatus';
import { buildPairEvalsForCase, resolveRepresentativePairFacts } from './pairEvaluation';
import { deriveCaseFactsWithSources } from './scopedFactAuthority';

export interface ComputedCaseCausality {
  who: string;
  kor: string;
  naranjo: string;
  ctcae: string;
  emrBox: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
}

export interface ResolvedCtcaeSummary {
  ctcae: string;
  ctcaeReason: string | undefined;
  ctcaeSource: 'ai' | 'auto' | 'manual' | undefined;
}

export interface CasePanelCausalitySummary extends ComputedCaseCausality {
  ctcaeReason: string | undefined;
  ctcaeSource: 'ai' | 'auto' | 'manual' | undefined;
}

/**
 * Resolves the top-level CTCAE grade, SAE wording, source provenance, and reason
 * from Rust/local evaluation, pair evaluations, objective clinical evidence, and manual locks.
 */
export function resolveCtcaeSummary(params: {
  merged: AdrCase;
  facts: NonNullable<ReturnType<typeof deriveClinicalFacts>>;
  remoteEval: CausalityEvaluationResult | null;
  computed: ComputedCaseCausality;
  nextPairEvals: PairEval[];
}): ResolvedCtcaeSummary {
  const { merged, facts, remoteEval, computed, nextPairEvals } = params;
  const objectiveCtcae = inferObjectiveCtcaeFromCase(merged);
  const remoteCtcaeRaw = remoteEval?.ctcaeSummary?.trim() || '';
  const isCustomRemoteCtcae = Boolean(remoteCtcaeRaw && !/^CTCAE\s/i.test(remoteCtcaeRaw));
  const remoteGrade = extractCtcaeGradeNumber(remoteCtcaeRaw);
  const mergedGrade = extractCtcaeGradeNumber(merged.evalSummary.ctcae);
  const pairGrade = nextPairEvals.reduce(
    (max, pair) => Math.max(max, extractCtcaeGradeNumber(pair.ctcae)),
    0,
  );
  const aiPairGrade = nextPairEvals.reduce(
    (max, pair) => (pair.source === 'ai' ? Math.max(max, extractCtcaeGradeNumber(pair.ctcae)) : max),
    0,
  );
  const prevCtcaeSource = merged.evalSummary.ctcaeSource;
  const isManualOrAiSource = prevCtcaeSource === 'manual' || prevCtcaeSource === 'ai';
  const isAutoSource = prevCtcaeSource === 'auto';
  const resolvedGrade =
    remoteGrade ||
    (isManualOrAiSource
      ? mergedGrade || pairGrade || objectiveCtcae?.grade || 0
      : isAutoSource
        ? objectiveCtcae?.grade || aiPairGrade || 0
        : objectiveCtcae?.grade || mergedGrade || pairGrade || 0);
  const isSeriousCtcae =
    facts.saeHospitalization || facts.saeMedicallyImportant || /중대성\(SAE\)/.test(computed.ctcae);
  const seriousLabel = /중대성\(SAE\)\s*해당/.test(computed.ctcae)
    ? '중대성(SAE) 해당'
    : '중대성(SAE) 검토';
  const saeStatus = deriveSaeStatus(merged.adrRows, isSeriousCtcae);
  const hasAdrInput = merged.adrRows.some((row) => Boolean(row.term?.trim() || row.sae?.trim()));
  const ctcae = isCustomRemoteCtcae
    ? computed.ctcae
    : resolvedGrade > 0 || hasAdrInput
      ? formatCtcaeSummary(resolvedGrade, saeStatus, seriousLabel)
      : computed.ctcae;
  const usingFreshObjective =
    !remoteGrade && !isManualOrAiSource && Boolean(objectiveCtcae && objectiveCtcae.grade === resolvedGrade);
  const ctcaeSource: 'ai' | 'auto' | 'manual' | undefined = isCustomRemoteCtcae
    ? prevCtcaeSource
    : usingFreshObjective
      ? 'auto'
      : isManualOrAiSource && mergedGrade > 0
        ? prevCtcaeSource
        : resolvedGrade > 0
          ? (objectiveCtcae?.grade === resolvedGrade
              ? 'auto'
              : isManualOrAiSource
                ? prevCtcaeSource
                : 'ai')
          : undefined;
  const ctcaeReason =
    resolvedGrade === 0
      ? undefined
      : usingFreshObjective
        ? objectiveCtcae?.reason
        : merged.evalSummary.ctcaeReason?.trim() ||
          (objectiveCtcae?.grade === resolvedGrade ? objectiveCtcae.reason : undefined);
  return { ctcae, ctcaeReason, ctcaeSource };
}

/**
 * Selects the representative grade summary for the case panel from unanimous
 * pair evaluations while guarding manual locks and unassessable case rulings.
 */
export function selectRepresentativeCausalitySummary(params: {
  computed: ComputedCaseCausality;
  existingLocked: ExistingLockedItems;
  nextPairEvals: PairEval[];
  ctcaeSummary: ResolvedCtcaeSummary;
  authoritativeCaseWho?: string;
}): CasePanelCausalitySummary {
  const { computed, existingLocked, nextPairEvals, ctcaeSummary, authoritativeCaseWho } = params;
  // 상단 판정 카드는 가장 높은 쌍의 값을 보여 준다. AI 쌍은 본문 전언 기반 평가불가로 덮지 않는다.
  const computedWhoKey = extractWhoKey(computed.who);
  const authWhoKey = authoritativeCaseWho ? extractWhoKey(authoritativeCaseWho) : null;
  const rawRepresentative = computedWhoKey !== null ? representativePair(nextPairEvals) : null;
  const isProtectedAiPair = Boolean(
    rawRepresentative && (
      rawRepresentative.source === 'ai'
      || rawRepresentative.aiWho
      || rawRepresentative.whoBlocked
      || rawRepresentative.whoLocked
    ),
  );
  const representative =
    rawRepresentative &&
    (isProtectedAiPair
      ? authWhoKey !== 'Unassessable' || extractWhoKey(rawRepresentative.who) === 'Unassessable'
      : computedWhoKey !== 'Unassessable' || extractWhoKey(rawRepresentative.who) === 'Unassessable')
      ? rawRepresentative
      : null;
  const hasCaseKorLock = existingLocked.korItems?.some((item) => item.locked);
  const hasCaseNaranjoLock = existingLocked.naranjoItems?.some((item) => item.locked);

  if (!representative) {
    return {
      ...computed,
      ...ctcaeSummary,
    };
  }

  return {
    who: representative.who,
    kor: hasCaseKorLock ? computed.kor : representative.kor,
    naranjo: hasCaseNaranjoLock ? computed.naranjo : representative.naranjo,
    ...ctcaeSummary,
    emrBox: computed.emrBox,
    korItems: hasCaseKorLock
      ? computed.korItems
      : representative.korItems?.length
        ? representative.korItems
        : representative.source !== 'ai' || representative.kor === computed.kor
          ? computed.korItems
          : undefined,
    naranjoItems: hasCaseNaranjoLock
      ? computed.naranjoItems
      : representative.naranjoItems?.length
        ? representative.naranjoItems
        : representative.source !== 'ai' || representative.naranjo === computed.naranjo
          ? computed.naranjoItems
          : undefined,
  };
}

/**
 * Recomputes case-level and pair-level causality via the Rust engine (with local
 * fallback on web preview or bridge failure), preserving manual checklist locks.
 */
export async function applyCaseCausalityFromFacts(
  targetCase: AdrCase,
  targetPolicy: PolicyMode,
  reportConfig: ReportConfig,
  extraPatch?: Partial<AdrCase>,
  /** newAiReview: AI가 새로 검토한 결과일 때만 WHO 기준표의 표시를 비운다. */
  opts?: { recomputePairs?: boolean; newAiReview?: boolean; onProgress?: (message: string) => void },
): Promise<AdrCase> {
  // 표의 비중대 표기가 본문의 객관적 중대성 근거(ANC<500·무과립구증·역격리 등)와
  // 어긋나면 규칙 평가 전에 행 값을 먼저 맞춘다.
  const merged: AdrCase = reconcileAdrSeverity({ ...targetCase, ...extraPatch });
  const caseFactsBundle = deriveCaseFactsWithSources(merged);
  const facts = caseFactsBundle?.facts ?? null;
  if (!facts || !caseFactsBundle) {
    return {
      ...merged,
      evalSummary: {
        ...merged.evalSummary,
        who: '미평가',
        kor: '미평가',
        naranjo: '미평가',
        pairEvals: [],
      },
    };
  }
  if (opts?.onProgress) {
    const describe = (value: boolean | null) => (value === null ? '미상' : value ? '있음' : '없음');
    const checks = [
      `시간관계 ${describe(facts.temporalOk)}`,
      `중단 후 호전 ${describe(facts.dechallengeImproved)}`,
      `대체 원인 ${describe(facts.nonDrugExplain)}`,
    ];
    opts.onProgress(`규칙 평가 · ${checks.join(' / ')}`);
  }
  const existingLocked: ExistingLockedItems = {
    korItems: merged.evalSummary.korItems,
    naranjoItems: merged.evalSummary.naranjoItems,
  };
  const remoteEval = await evaluateCausalitySafe(facts, targetPolicy, existingLocked).catch(() => null);
  const computed: ComputedCaseCausality = remoteEval
    ? {
        who: remoteEval.whoGrade,
        kor: formatCausalityScaleSummary(remoteEval.korScore, remoteEval.korGrade),
        naranjo: formatCausalityScaleSummary(remoteEval.naranjoScore, remoteEval.naranjoGrade),
        ctcae: remoteEval.ctcaeSummary || merged.evalSummary.ctcae,
        emrBox: remoteEval.emrLabelAdvice || merged.evalSummary.emrBox,
        korItems: remoteEval.korItems?.length
          ? enrichChecklistItems(remoteEval.korItems, 'kor')
          : mergeLockedChecklistItems(buildDefaultKorItems(facts, merged), merged.evalSummary.korItems),
        naranjoItems: remoteEval.naranjoItems?.length
          ? enrichChecklistItems(remoteEval.naranjoItems, 'naranjo')
          : mergeLockedChecklistItems(buildDefaultNaranjoItems(facts, merged), merged.evalSummary.naranjoItems),
      }
    : evaluateFactsLocalFallback(facts, targetPolicy, merged);
  const nextConditions =
    merged.evalSummary.conditions.length > 0
      ? merged.evalSummary.conditions
      : buildDynamicConditions(merged, facts);
  const nextPairEvals = await buildPairEvalsForCase(
    merged,
    targetPolicy,
    opts?.recomputePairs
      ? merged.evalSummary.pairEvals?.map((pair) => ({
          ...pair,
          who: pair.whoLocked ? pair.who : '',
          aiWho: undefined,
          aiKor: undefined,
          aiNaranjo: undefined,
          aiKorItems: undefined,
          aiNaranjoItems: undefined,
          whoBlocked: undefined,
          kor: '',
          naranjo: '',
          ctcae: '',
          korItems: pair.korItems?.filter((item) => item.locked),
          naranjoItems: pair.naranjoItems?.filter((item) => item.locked),
        }))
      : merged.evalSummary.pairEvals,
  );
  const ctcaeSummary = resolveCtcaeSummary({
    merged,
    facts,
    remoteEval,
    computed,
    nextPairEvals,
  });
  const repAuthFacts = resolveRepresentativePairFacts(merged, nextPairEvals)?.authoritativeFacts
    ?? caseFactsBundle.authoritativeFacts;
  const panelSummary = selectRepresentativeCausalitySummary({
    computed,
    existingLocked,
    nextPairEvals,
    ctcaeSummary,
    authoritativeCaseWho: computeWhoGrade(repAuthFacts),
  });
  return rebuildCaseTexts(
    {
      ...merged,
      evalSummary: {
        ...merged.evalSummary,
        ...panelSummary,
        ...keptWho(merged.evalSummary, nextPairEvals),
        conditions: nextConditions,
        pairEvals: nextPairEvals,
        ...(opts?.newAiReview ? { whoChecks: undefined } : {}),
        ctcaeGrades: undefined,
        saeItems: undefined,
      },
    },
    reportConfig,
    false,
  );
}
