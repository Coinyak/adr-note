import {
  deriveSaeStatus,
  extractCtcaeGradeNumber,
  formatCtcaeSummary,
} from '../constants/ctcaeGuideline';
import { formatKorSummary, formatNaranjoSummary, isAutoEmrLabelAdvice } from '../domain/causalityRules';
import { isLegacySummaryNoteOnlyOverlay, resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import {
  buildDynamicConditions,
  deriveClinicalFacts,
  evaluateFactsLocalFallback,
  extractWhoKey,
  inferObjectiveCtcaeFromCase,
  mergeLockedChecklistItems,
  reconcileAdrSeverity,
} from '../domain/evalChecklist';
import { evaluateCausalitySafe, type CausalityEvaluationResult } from '../services/tauri/clinical';
import {
  hasLockedItems,
  lockedItemsOf,
  pairSetKey,
  stripChecklistLocks,
} from './checklistOwnership';
import { keptAiReview, keptWho } from './whoChoice';
import { resolveConditionsForDisplay } from '../domain/conditionDisplay';
import type {
  AdrCase,
  CausalityChecklistItem,
  EvalSummary,
  ExistingLockedItems,
  PairEval,
  PolicyMode,
  ReportConfig,
} from '../types/adr';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import { isOffTablePair, representativePair, representativeWho, uniqueRepresentativePair } from '../domain/gradeStatus';
import { buildScaleOmittedFallback } from '../domain/causalityScoring';
import { buildPairEvalsForCase } from './pairEvaluation';
import { resolveRemoteCausalityScale } from './pairScale';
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
  previousSummary?: Pick<EvalSummary, 'korItems' | 'naranjoItems' | 'aiReview'>;
  nextPairEvals: PairEval[];
  ctcaeSummary: ResolvedCtcaeSummary;
}): CasePanelCausalitySummary {
  const { computed, existingLocked, previousSummary = {}, nextPairEvals, ctcaeSummary } = params;
  // 상단 판정 카드는 가장 높은 쌍의 값을 보여 준다. AI 쌍은 본문 전언 기반 평가불가로 덮지 않는다.
  const computedWhoKey = extractWhoKey(computed.who);
  const rawRepresentative = computedWhoKey !== null ? representativePair(nextPairEvals) : null;
  const isProtectedAiPair = Boolean(
    rawRepresentative && (rawRepresentative.source === 'ai' || rawRepresentative.aiWho || rawRepresentative.whoLocked),
  );
  const representative =
    rawRepresentative
    && (isProtectedAiPair || computedWhoKey !== 'Unassessable' || extractWhoKey(rawRepresentative.who) === 'Unassessable')
      ? rawRepresentative
      : null;

  // AI 리뷰가 반영된 사례에서는 AI나 평가자가 매기지 않은 값을 계산값으로 채우지 않는다.
  const { aiReview } = previousSummary;
  if (!representative) {
    if (!aiReview) return { ...computed, ...ctcaeSummary };
    const kor = buildScaleOmittedFallback('kor', existingLocked.korItems);
    const naranjo = buildScaleOmittedFallback('naranjo', existingLocked.naranjoItems);
    return {
      ...ctcaeSummary,
      emrBox: computed.emrBox,
      who: representativeWho(nextPairEvals, aiReview),
      kor: kor.summary,
      naranjo: naranjo.summary,
      korItems: kor.items,
      naranjoItems: naranjo.items,
    };
  }

  // 사례 잠금과 쌍 잠금은 출처를 추정해 합치지 않고 각자 소유 위치에 보존한다.
  const uniqueRep = uniqueRepresentativePair(nextPairEvals);
  const hasAiPairs = nextPairEvals.some((pair) => pair.source === 'ai');
  const scale = (kind: 'kor' | 'naranjo') => {
    const itemsKey = kind === 'kor' ? 'korItems' : 'naranjoItems';
    const format = kind === 'kor' ? formatKorSummary : formatNaranjoSummary;
    const caseItems = previousSummary[itemsKey];
    const caseLocks = lockedItemsOf(existingLocked[itemsKey]);

    if (caseLocks.length > 0) {
      const keepPreviousCase = Boolean(caseItems?.length)
        && (hasAiPairs || Boolean(caseItems?.some((item) => item.unanswered)));
      // AI 리뷰 사례의 잠기지 않은 문항은 대표 쌍에 AI가 적은 것만 쓴다. 예전 계산 문항은 잇지 않는다.
      const aiItems = representative[kind === 'kor' ? 'aiKorItems' : 'aiNaranjoItems']?.length
        ? stripChecklistLocks(representative[itemsKey]) : undefined;
      const items = aiReview ? mergeLockedChecklistItems(aiItems ?? [], caseLocks, kind)
        : keepPreviousCase ? caseItems : (computed[itemsKey] ?? caseItems);
      const showCase = !uniqueRep || isOffTablePair(uniqueRep) || !hasLockedItems(uniqueRep[itemsKey]);
      const summary = showCase
        ? resolveEffectiveScaleSummary(format(items ?? []), items, kind)
        : resolveEffectiveScaleSummary(uniqueRep[kind], uniqueRep[itemsKey], kind, uniqueRep[kind === 'kor' ? 'aiKorItems' : 'aiNaranjoItems']);
      return { summary, items };
    }

    const displaySource = uniqueRep && !isOffTablePair(uniqueRep) ? uniqueRep : representative;
    const rawItems = displaySource[itemsKey]?.length
      ? displaySource[itemsKey]
      : (!aiReview && displaySource.source !== 'ai' ? computed[itemsKey] : undefined);
    const summary = resolveEffectiveScaleSummary(
      displaySource[kind],
      displaySource[itemsKey],
      kind,
      displaySource[kind === 'kor' ? 'aiKorItems' : 'aiNaranjoItems'],
    );
    const isLegacyOverlay = isLegacySummaryNoteOnlyOverlay(
      summary,
      rawItems,
      kind,
      displaySource[kind === 'kor' ? 'aiKorItems' : 'aiNaranjoItems'],
    );
    const items = isLegacyOverlay ? undefined : stripChecklistLocks(rawItems);
    return { summary, items };
  };
  const kor = scale('kor');
  const naranjo = scale('naranjo');

  return {
    who: aiReview ? representativeWho(nextPairEvals, aiReview) : representative.who,
    kor: kor.summary,
    naranjo: naranjo.summary,
    ...ctcaeSummary,
    emrBox: computed.emrBox,
    korItems: kor.items,
    naranjoItems: naranjo.items,
  };
}

/** 공백·'미평가'를 제외한 유효 WHO-UMC 등급 문자열만 반환한다. */
export function validAiWhoGrade(value?: string): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed && trimmed !== '미평가' && extractWhoKey(trimmed) !== null ? trimmed : undefined;
}

export interface ApplyCaseCausalityOptions {
  recomputePairs?: boolean;
  /** newAiReview: AI가 새로 검토한 결과일 때만 WHO 기준표의 표시를 비운다. */
  newAiReview?: boolean;
  /** preserveCtcaeSae: 타 척도 편집·복원 재계산에서는 CTCAE/SAE 값과 수동 근거 메모를 그대로 둔다. */
  preserveCtcaeSae?: boolean;
  /** 유효 평가쌍 없이 새 AI가 명시적으로 반환한 사례 단위 WHO 등급(저장 형식 무변경). */
  aiCaseWho?: string;
  onProgress?: (message: string) => void;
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
  opts?: ApplyCaseCausalityOptions,
): Promise<AdrCase> {
  // 표의 비중대 표기가 본문의 객관적 중대성 근거(ANC<500·무과립구증·역격리 등)와
  // 어긋나면 규칙 평가 전에 행 값을 먼저 맞춘다.
  const reconciled: AdrCase = reconcileAdrSeverity({ ...targetCase, ...extraPatch });
  const validAiCaseWho = opts?.newAiReview ? validAiWhoGrade(opts.aiCaseWho) : undefined;
  // 새 AI 리뷰면 새로 쓰고, AI 값을 비우고 규칙으로 다시 평가하면 지운다. 그 밖의 재계산은 약·이상반응 구성이 같을 때 유지한다.
  const aiReviewFor = (pairs: readonly PairEval[]): EvalSummary['aiReview'] => {
    if (opts?.newAiReview) return validAiCaseWho ? { who: validAiCaseWho, whoFor: pairSetKey(pairs) } : {};
    return opts?.recomputePairs ? undefined : keptAiReview(reconciled.evalSummary.aiReview, pairs);
  };
  const merged: AdrCase = { ...reconciled, evalSummary: { ...reconciled.evalSummary, aiReview: aiReviewFor([]) } };
  const caseFactsBundle = deriveCaseFactsWithSources(merged);
  const facts = caseFactsBundle?.facts ?? null;
  if (!facts || !caseFactsBundle) {
    return {
      ...merged,
      evalSummary: {
        ...merged.evalSummary,
        who: merged.evalSummary.aiReview?.who || '미평가',
        kor: '미평가',
        naranjo: '미평가',
        pairEvals: [],
      },
    };
  }
  if (opts?.onProgress) {
    const describe = (value: boolean | null) => (value === null ? '미상' : value ? '있음' : '없음');
    const dechLabel = facts.discontinuationImproved !== true && facts.doseDependent === true
      ? '감량 후 호전'
      : '감량·중단 후 호전';
    const checks = [
      `시간관계 ${describe(facts.temporalOk)}`,
      `${dechLabel} ${describe(facts.dechallengeImproved)}`,
      `대체 원인 ${describe(facts.nonDrugExplain)}`,
    ];
    opts.onProgress(`규칙 평가 · ${checks.join(' / ')}`);
  }
  const existingLocked: ExistingLockedItems = {
    korItems: lockedItemsOf(merged.evalSummary.korItems),
    naranjoItems: lockedItemsOf(merged.evalSummary.naranjoItems),
  };
  const remoteEval = await evaluateCausalitySafe(facts, targetPolicy, existingLocked).catch(() => null);
  const remoteKor = remoteEval
    ? resolveRemoteCausalityScale({
        kind: 'kor',
        remoteItems: remoteEval.korItems,
        remoteScore: remoteEval.korScore,
        remoteGrade: remoteEval.korGrade,
        facts,
        targetCase: merged,
        existingLocked: existingLocked.korItems,
      })
    : null;
  const remoteNar = remoteEval
    ? resolveRemoteCausalityScale({
        kind: 'naranjo',
        remoteItems: remoteEval.naranjoItems,
        remoteScore: remoteEval.naranjoScore,
        remoteGrade: remoteEval.naranjoGrade,
        facts,
        targetCase: merged,
        existingLocked: existingLocked.naranjoItems,
      })
    : null;
  const computed: ComputedCaseCausality = remoteEval
    ? {
        who: remoteEval.whoGrade,
        kor: remoteKor!.summary,
        naranjo: remoteNar!.summary,
        ctcae: remoteEval.ctcaeSummary || merged.evalSummary.ctcae,
        emrBox: remoteEval.emrLabelAdvice.trim() || (isAutoEmrLabelAdvice(merged.evalSummary.emrBox) ? '' : merged.evalSummary.emrBox),
        korItems: remoteKor!.items,
        naranjoItems: remoteNar!.items,
      }
    : evaluateFactsLocalFallback(facts, targetPolicy, merged, existingLocked);
  const nextPairEvals = await buildPairEvalsForCase(
    merged,
    targetPolicy,
    opts?.recomputePairs
      ? merged.evalSummary.pairEvals?.map((pair) => ({
          ...pair,
          who: pair.whoLocked ? pair.who : '',
          aiWho: undefined,
          aiFirstWho: undefined,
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
    { preserveUnmatchedLocked: Boolean(opts?.newAiReview) },
  );
  const aiReview = aiReviewFor(nextPairEvals);
  const ctcaeSummary: ResolvedCtcaeSummary = opts?.preserveCtcaeSae
    ? {
        ctcae: merged.evalSummary.ctcae,
        ctcaeReason: merged.evalSummary.ctcaeReason,
        ctcaeSource: merged.evalSummary.ctcaeSource,
      }
    : resolveCtcaeSummary({
        merged,
        facts,
        remoteEval,
        computed,
        nextPairEvals,
      });
  const severityInputChanged = merged.adrRows !== targetCase.adrRows
    || Boolean(extraPatch && ('adrRows' in extraPatch || 'detail' in extraPatch));
  const prevGrade = extractCtcaeGradeNumber(merged.evalSummary.ctcae);
  const nextGrade = extractCtcaeGradeNumber(ctcaeSummary.ctcae);
  const hasSeriousSummary = (value: string | undefined) => (value ?? '').includes('중대성(SAE)');
  const prevSerious = hasSeriousSummary(merged.evalSummary.ctcae);
  const nextSerious = hasSeriousSummary(ctcaeSummary.ctcae);
  const autoReasonChanged = merged.evalSummary.ctcaeSource === 'auto'
    && (merged.evalSummary.ctcaeReason ?? '') !== (ctcaeSummary.ctcaeReason ?? '');
  const shouldResetSeverityChecklists = !opts?.preserveCtcaeSae && Boolean(
    opts?.newAiReview
    || severityInputChanged
    || prevGrade !== nextGrade
    || prevSerious !== nextSerious
    || autoReasonChanged,
  );
  const panelSummary = selectRepresentativeCausalitySummary({
    computed,
    existingLocked,
    previousSummary: { ...merged.evalSummary, aiReview },
    nextPairEvals,
    ctcaeSummary,
  });
  const lockedCaseWho = keptWho(merged.evalSummary, nextPairEvals);
  const hasManualPairWhoLock = nextPairEvals.some((pair) => pair.whoLocked);
  const hasAiPairWho = nextPairEvals.some((pair) => Boolean(validAiWhoGrade(pair.aiWho)));
  const caseWho = !hasManualPairWhoLock && !hasAiPairWho ? validAiCaseWho : undefined;
  const who = lockedCaseWho.who ?? caseWho ?? panelSummary.who;
  const nextConditions = merged.evalSummary.conditions.length
    ? resolveConditionsForDisplay({ ...merged, evalSummary: { ...merged.evalSummary, who } }, facts)
    : buildDynamicConditions(merged, facts, who);
  return rebuildCaseTexts(
    {
      ...merged,
      evalSummary: {
        ...merged.evalSummary,
        aiReview,
        ...panelSummary,
        ...lockedCaseWho,
        who,
        conditions: nextConditions,
        pairEvals: nextPairEvals,
        ...(opts?.newAiReview ? { whoChecks: undefined } : {}),
        ctcaeGrades: shouldResetSeverityChecklists ? undefined : merged.evalSummary.ctcaeGrades,
        saeItems: shouldResetSeverityChecklists ? undefined : merged.evalSummary.saeItems,
      },
    },
    reportConfig,
    false,
  );
}
