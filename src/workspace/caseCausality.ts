import {
  deriveSaeStatus,
  extractCtcaeGradeNumber,
  formatCtcaeSummary,
} from '../constants/ctcaeGuideline';
import { formatKorSummary, formatNaranjoSummary, isAutoEmrLabelAdvice } from '../domain/causalityRules';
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
  caseOwnedChecklistLocks,
  keptWho,
  projectSummaryChecklistItems,
  shouldOverlayCaseLocksOnPair,
  unshadowedCaseLocks,
} from './whoChoice';
import { resolveConditionsForDisplay } from '../domain/conditionDisplay';
import type {
  AdrCase,
  CausalityChecklistItem,
  ExistingLockedItems,
  PairEval,
  PolicyMode,
  ReportConfig,
} from '../types/adr';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import { isOffTablePair, representativePair, uniqueRepresentativePair } from '../domain/gradeStatus';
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
  nextPairEvals: PairEval[];
  previousPairEvals?: PairEval[];
  ctcaeSummary: ResolvedCtcaeSummary;
}): CasePanelCausalitySummary {
  const { computed, existingLocked, nextPairEvals, previousPairEvals, ctcaeSummary } = params;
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

  if (!representative) {
    return {
      ...computed,
      ...ctcaeSummary,
    };
  }

  // 쌍이 소유한 잠금은 각 쌍에만 남기고, 사례 소유 잠금은 별도로 보존한다.
  const allKnownPairs = [...(previousPairEvals ?? []), ...nextPairEvals];
  const uniqueRep = uniqueRepresentativePair(nextPairEvals);
  const scale = (kind: 'kor' | 'naranjo') => {
    const itemsKey = kind === 'kor' ? 'korItems' : 'naranjoItems';
    const format = kind === 'kor' ? formatKorSummary : formatNaranjoSummary;
    const caseLocks = caseOwnedChecklistLocks(existingLocked[itemsKey], allKnownPairs, kind);
    const computedItems = computed[itemsKey];

    if (uniqueRep && !isOffTablePair(uniqueRep)) {
      const own = uniqueRep[itemsKey];
      const baseOwn = own?.length ? own : (uniqueRep.source !== 'ai' ? computedItems : undefined);
      const items = projectSummaryChecklistItems(baseOwn, caseLocks);
      const unshadowed = unshadowedCaseLocks(own, caseLocks);
      if (unshadowed.length > 0 && shouldOverlayCaseLocksOnPair(nextPairEvals, uniqueRep) && items?.length) {
        return { summary: format(items), items };
      }
      if (!own?.length && unshadowed.length > 0) {
        const merged = mergeLockedChecklistItems(computedItems ?? unshadowed, unshadowed);
        return { summary: format(merged), items: projectSummaryChecklistItems(computedItems, caseLocks) ?? caseLocks };
      }
      return { summary: uniqueRep[kind], items };
    }

    if (caseLocks.length > 0) {
      const items = computedItems ?? caseLocks;
      return { summary: format(items), items };
    }
    const rawItems = representative[itemsKey]?.length
      ? representative[itemsKey]
      : (representative.source !== 'ai' ? computedItems : undefined);
    return {
      summary: representative[kind],
      items: projectSummaryChecklistItems(rawItems, []),
    };
  };
  const kor = scale('kor');
  const naranjo = scale('naranjo');

  return {
    who: representative.who,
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
  const merged: AdrCase = reconcileAdrSeverity({ ...targetCase, ...extraPatch });
  const validAiCaseWho = opts?.newAiReview ? validAiWhoGrade(opts.aiCaseWho) : undefined;
  const caseFactsBundle = deriveCaseFactsWithSources(merged);
  const facts = caseFactsBundle?.facts ?? null;
  if (!facts || !caseFactsBundle) {
    return {
      ...merged,
      evalSummary: {
        ...merged.evalSummary,
        who: validAiCaseWho || '미평가',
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
    korItems: caseOwnedChecklistLocks(merged.evalSummary.korItems, merged.evalSummary.pairEvals, 'kor'),
    naranjoItems: caseOwnedChecklistLocks(merged.evalSummary.naranjoItems, merged.evalSummary.pairEvals, 'naranjo'),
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
  );
  const ctcaeSummary = resolveCtcaeSummary({
    merged,
    facts,
    remoteEval,
    computed,
    nextPairEvals,
  });
  const panelSummary = selectRepresentativeCausalitySummary({
    computed,
    existingLocked,
    nextPairEvals,
    previousPairEvals: merged.evalSummary.pairEvals,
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
        ...panelSummary,
        ...lockedCaseWho,
        who,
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
