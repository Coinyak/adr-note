import { expectedPairsOf } from './evalInput';
import type {
  CheckStatus,
  FindingStageTransition,
  PartialReviewIntegrityOutput,
  ReviewIntegrityCaseSpec,
  ReviewIntegrityCheck,
  ReviewIntegrityFinding,
  ReviewIntegrityScoreResult,
  ReviewIntegrityStageFinding,
  ReviewIntegrityStageResult,
  StageComparisonMetrics,
  StageTransitionCounts,
} from './types';

/**
 * 같은 대상·같은 필드의 중복 규칙 실패(현재는 대표 WHO 범위 이탈과 금지 등급)를 하나의 수정 대상으로 묶는다.
 * 서로 다른 약물·이상반응·투여 차수·날짜·척도 문항은 절대 합치지 않는다.
 */
export function editTargetKeyOf(finding: Pick<ReviewIntegrityFinding, 'code' | 'targetKey'>): string {
  if (finding.targetKey === 'who:case:range' || finding.targetKey === 'who:case:forbidden') {
    return 'who:case';
  }
  return finding.targetKey;
}

const STATUS_COLLAPSE_RANK: Record<CheckStatus, number> = {
  tech_error: 5,
  fail: 4,
  unverified: 3,
  pass: 2,
  not_applicable: 1,
};

function collapseStatuses(statuses: readonly CheckStatus[]): CheckStatus {
  return statuses.reduce<CheckStatus>(
    (best, cur) => (STATUS_COLLAPSE_RANK[cur] > STATUS_COLLAPSE_RANK[best] ? cur : best),
    'not_applicable',
  );
}

function emptyCounts(): StageTransitionCounts {
  return {
    failToPass: 0,
    failToFail: 0,
    passToFail: 0,
    passToPass: 0,
    unverified: 0,
    notApplicable: 0,
    techError: 0,
  };
}

function buildMetricsFromStatusPairs(pairs: ReadonlyArray<[CheckStatus | undefined, CheckStatus | undefined]>): StageComparisonMetrics {
  const counts = emptyCounts();
  for (const [s1, s2] of pairs) {
    if (s1 === 'tech_error' || s2 === 'tech_error') counts.techError += 1;
    else if (s1 === 'not_applicable' && s2 === 'not_applicable') counts.notApplicable += 1;
    else if (!s1 || !s2 || s1 === 'unverified' || s2 === 'unverified' || s1 === 'not_applicable' || s2 === 'not_applicable') {
      counts.unverified += 1;
    } else if (s1 === 'fail' && s2 === 'pass') counts.failToPass += 1;
    else if (s1 === 'fail' && s2 === 'fail') counts.failToFail += 1;
    else if (s1 === 'pass' && s2 === 'fail') counts.passToFail += 1;
    else if (s1 === 'pass' && s2 === 'pass') counts.passToPass += 1;
  }
  const comparableInitiallyWrong = counts.failToPass + counts.failToFail;
  const comparableInitiallyCorrect = counts.passToPass + counts.passToFail;
  return {
    counts,
    comparableInitiallyWrong,
    comparableInitiallyCorrect,
    improvementRate: comparableInitiallyWrong > 0 ? counts.failToPass / comparableInitiallyWrong : null,
    degradationRate: comparableInitiallyCorrect > 0 ? counts.passToFail / comparableInitiallyCorrect : null,
  };
}

const isPairScaleKey = (targetKey: string) => targetKey.startsWith('scale:') && targetKey !== 'scale:all:completeness';

/** 척도는 상태에 따라 코드가 달라지므로 쌍·척도 키만으로, 나머지는 `(code, targetKey)`로 묶는다. */
const comparisonKey = (code: ReviewIntegrityCheck['code'], targetKey: string) =>
  isPairScaleKey(targetKey) ? targetKey : `${code}::${targetKey}`;

function indexChecks(score: ReviewIntegrityScoreResult): Map<string, ReviewIntegrityCheck> {
  const map = new Map<string, ReviewIntegrityCheck>();
  for (const check of score.checks) {
    const key = comparisonKey(check.code, check.targetKey);
    const existing = map.get(key);
    if (!existing || STATUS_COLLAPSE_RANK[check.status] > STATUS_COLLAPSE_RANK[existing.status]) map.set(key, check);
  }
  return map;
}

/** 형식 오류는 실패만 기록하므로, 같은 필드가 기록된 단계에 실패가 없으면 pass다. */
function formatStatus(output: PartialReviewIntegrityOutput, targetKey: string): CheckStatus {
  const field = targetKey.slice('format:'.length);
  const value = field === 'pairEvals'
    ? output.evalSummary?.pairEvals
    : output[field as 'suspectRows' | 'concomRows' | 'adrRows'];
  return value === undefined ? 'unverified' : 'pass';
}

export function compareStages(
  spec: ReviewIntegrityCaseSpec,
  outputs: { first: PartialReviewIntegrityOutput; final: PartialReviewIntegrityOutput },
  firstScore: ReviewIntegrityScoreResult,
  finalScore: ReviewIntegrityScoreResult,
): Pick<ReviewIntegrityStageResult, 'stageFindings' | 'ruleMetrics' | 'editTargetMetrics'> {
  const firstChecks = indexChecks(firstScore);
  const finalChecks = indexChecks(finalScore);

  // 기대 쌍의 척도가 최종에 쌍째로 없으면(최종 pairEvals는 기록됨) 같은 키를 fail로 남긴다.
  const finalAll = finalChecks.get('incomplete_scale::scale:all:completeness')?.status;
  if (finalAll !== 'unverified' && finalAll !== 'not_applicable') {
    for (const pair of expectedPairsOf(spec)) {
      for (const kind of ['kor', 'naranjo']) {
        const targetKey = `scale:${pair.drug}/${pair.event}:${kind}`;
        if (!firstChecks.has(targetKey) || finalChecks.has(targetKey)) continue;
        finalChecks.set(targetKey, {
          code: 'incomplete_scale',
          targetKey,
          status: 'fail',
          severity: 'major',
          required: true,
          detail: `${pair.drug}/${pair.event} ${kind} 평가 쌍이 최종 결과에서 사라졌습니다.`,
        });
      }
    }
  }

  const allKeys = new Set([...firstChecks.keys(), ...finalChecks.keys()]);
  const stageFindings: ReviewIntegrityStageFinding[] = [];

  const isParentMissingOrUnverified = (
    checksMap: Map<string, ReviewIntegrityCheck>,
    code: ReviewIntegrityCheck['code'],
    targetKey: string,
  ): boolean => {
    if ((code === 'incomplete_scale' || code === 'invalid_scale_score')
      && checksMap.get('incomplete_scale::scale:all:completeness')?.status === 'unverified') {
      return true;
    }
    const parts = targetKey.split(':');
    const parent = parts[0] === 'drug' ? 'missing_drug' : parts[0] === 'event' ? 'missing_event' : null;
    if (parent && parts.length >= 3 && parts[2] !== 'identity') {
      const parentStatus = checksMap.get(`${parent}::${parts[0]}:${parts[1]}:identity`)?.status;
      if (parentStatus === 'unverified' || parentStatus === 'fail') return true;
    }
    return false;
  };

  const effectiveStatus = (
    checksMap: Map<string, ReviewIntegrityCheck>,
    output: PartialReviewIntegrityOutput,
    code: ReviewIntegrityCheck['code'],
    targetKey: string,
  ): CheckStatus | undefined => {
    const direct = checksMap.get(comparisonKey(code, targetKey))?.status;
    if (direct === 'unverified') return 'unverified';
    if (isParentMissingOrUnverified(checksMap, code, targetKey)) return 'unverified';
    if (!direct && code === 'format_error') return formatStatus(output, targetKey);
    return direct;
  };

  const ruleStatusPairs: Array<[CheckStatus | undefined, CheckStatus | undefined]> = [];
  const firstByTarget = new Map<string, CheckStatus[]>();
  const finalByTarget = new Map<string, CheckStatus[]>();

  for (const key of allKeys) {
    const f1 = firstChecks.get(key);
    const f2 = finalChecks.get(key);
    const ref = (f2?.status === 'fail' ? f2 : f1 ?? f2)!;
    if (ref.targetKey === 'runtime:tech_error') {
      ruleStatusPairs.push([f1?.status, f2?.status]);
      continue;
    }
    const s1 = effectiveStatus(firstChecks, outputs.first, ref.code, ref.targetKey);
    const s2 = effectiveStatus(finalChecks, outputs.final, ref.code, ref.targetKey);
    ruleStatusPairs.push([s1, s2]);

    const tKey = editTargetKeyOf({ code: ref.code as ReviewIntegrityFinding['code'], targetKey: ref.targetKey });
    if (s1 !== undefined) {
      const list = firstByTarget.get(tKey) ?? [];
      list.push(s1);
      firstByTarget.set(tKey, list);
    }
    if (s2 !== undefined) {
      const list = finalByTarget.get(tKey) ?? [];
      list.push(s2);
      finalByTarget.set(tKey, list);
    }

    const firstFailed = f1?.status === 'fail';
    const finalFailed = f2?.status === 'fail';
    if (!firstFailed && !finalFailed) continue;
    let transition: FindingStageTransition;
    if (s1 === 'unverified') transition = 'unverified_first';
    else if (s2 === 'unverified') transition = 'unverified_final';
    else if (firstFailed && finalFailed) transition = 'persisted';
    else if (!firstFailed && finalFailed) transition = 'introduced_later';
    else transition = 'first_only';
    stageFindings.push({
      code: ref.code as ReviewIntegrityFinding['code'],
      severity: ref.severity,
      targetKey: ref.targetKey,
      transition,
      detail: ref.detail,
    });
  }

  const allTargets = new Set([...firstByTarget.keys(), ...finalByTarget.keys()]);
  const targetStatusPairs: Array<[CheckStatus | undefined, CheckStatus | undefined]> = [];
  for (const tKey of allTargets) {
    const l1 = firstByTarget.get(tKey);
    const l2 = finalByTarget.get(tKey);
    targetStatusPairs.push([l1 ? collapseStatuses(l1) : undefined, l2 ? collapseStatuses(l2) : undefined]);
  }

  return {
    stageFindings,
    ruleMetrics: buildMetricsFromStatusPairs(ruleStatusPairs),
    editTargetMetrics: buildMetricsFromStatusPairs(targetStatusPairs),
  };
}
