/**
 * AI의 답이 WHO-UMC 등급에서 스스로 어긋나는지 구조화 값(문항 점수·표의 조치)만으로 판정한다.
 * 신호가 있어도 앱은 값을 바꾸지 않고 AI에게 그 등급만 다시 묻는다(`workspace/ai/gradeRecheck.ts`).
 */
import type { CausalityChecklistItem } from '../types/adr';
import { normalizeDrugAction } from '../utils/kaersValues';
import { findAiRepairableSelfContradiction, isAnsweredItem, snapshotRawAiItems } from './causalityScoring';
import { resolveChecklistSlot } from './scaleTotal';
import { extractWhoKey } from './evalChecklistOpinion';

export type GradeRecheckSignal = 'S1' | 'S3' | 'alt_cause' | 'certain_unconfirmed';

export interface GradeRecheckInput {
  grade?: string;
  korItems?: readonly CausalityChecklistItem[];
  naranjoItems?: readonly CausalityChecklistItem[];
  /** 이 쌍의 의심약 행에 적힌 조치. 행을 특정하지 못하면 비운다. 빈 칸·미상은 중단하지 않은 것으로 본다. */
  actions?: readonly string[];
  /** 평가자가 잠근 문항. */
  lockedKorItems?: readonly CausalityChecklistItem[];
  lockedNaranjoItems?: readonly CausalityChecklistItem[];
  /** 평가자가 확인 질문에 직접 답한 항목. */
  answered?: {
    dechallenge?: boolean;
    /** 감량 단독 답변 여부. 감량 답변만으로 완전 중단(S1·S3) 전체 확인을 면제하지 않는다. */
    doseReductionOnly?: boolean;
    rechallenge?: boolean;
    alternativeCause?: boolean;
  };
  rechallengeRecurred?: boolean;
  /** 평가자가 이 쌍의 등급을 정했다. */
  whoLocked?: boolean;
}

const slotOf = (item: CausalityChecklistItem, kind: 'kor' | 'naranjo') => resolveChecklistSlot(item.label, kind);

/** AI가 점수를 적은 문항만 읽는다. 없는 문항은 0이 아니다. */
function scoreOf(items: readonly CausalityChecklistItem[] | undefined, kind: 'kor' | 'naranjo', slot: number): number | null {
  const item = snapshotRawAiItems(items, kind)?.find((cand) => slotOf(cand, kind) === slot);
  return item && isAnsweredItem(item) ? item.score : null;
}

const hasLockedSlot = (items: readonly CausalityChecklistItem[] | undefined, kind: 'kor' | 'naranjo', slot: number) =>
  Boolean(items?.some((item) => item.locked && isAnsweredItem(item) && slotOf(item, kind) === slot));

export function gradeRecheckSignals(input: GradeRecheckInput): GradeRecheckSignal[] {
  const grade = extractWhoKey(input.grade ?? '');
  if (input.whoLocked || (grade !== 'Probable' && grade !== 'Certain')) return [];
  const signals: GradeRecheckSignal[] = [];

  // S1·S3는 중단 후 경과 문항(한국형 2번·Naranjo 3번)을 본다.
  // 두 척도의 가점 부호 차이는 감량 단독(K2 +3, N3 0) 또는 특이 길항제(K2 0, N3 +1)처럼 정당하므로 모순 신호(S4)로 취급하지 않는다.
  // 감량 단독 답변이나 N3 잠금(길항제)만으로 S1·S3 전체 확인을 면제하지 않는다.
  const lockedKor2 = hasLockedSlot(input.lockedKorItems, 'kor', 2);
  const lockedNar3 = hasLockedSlot(input.lockedNaranjoItems, 'naranjo', 3);
  const confirmedFullDechallenge = Boolean(input.answered?.dechallenge && !input.answered?.doseReductionOnly);
  const kor2 = scoreOf(input.korItems, 'kor', 2);
  const nar3 = scoreOf(input.naranjoItems, 'naranjo', 3);
  if (!confirmedFullDechallenge && !lockedKor2 && !lockedNar3) {
    const both = kor2 !== null && nar3 !== null;
    if (both && kor2 <= 0 && nar3 <= 0) signals.push('S1');
  }
  if (!confirmedFullDechallenge && !lockedKor2) {
    const stopped = input.actions?.some((action) => {
      const normalized = normalizeDrugAction(action);
      return normalized === '투여중지' || normalized === '용량감소';
    });
    // 표에 중단·감량이 없을 때 K2 > 0은 모순이다. K2가 누락/미응답이거나 <= 0이고 N3 > 0인 경우는 특이 길항제 투여일 수 있어 S3에서 제외한다.
    if (input.actions && !stopped && (kor2 ?? 0) > 0) signals.push('S3');
  }

  // 평가자가 답한 문항은 잠근 것과 같이 판정에서 뺀다.
  const lockedKorItems = [
    ...(input.lockedKorItems ?? []),
    ...(input.answered?.rechallenge ? [{ label: '7.', state: 'na' as const, score: 0, note: '', locked: true }] : []),
  ];
  // 기존 V5 자기모순 수리가 쓰던 판정을 그대로 쓴다. 영문 등급만 읽으므로 정규 이름을 넘긴다.
  const existing = findAiRepairableSelfContradiction(
    grade,
    input.korItems,
    { rechallengeRecurred: input.rechallengeRecurred },
    lockedKorItems,
    input.answered?.alternativeCause,
  );
  if (existing) signals.push(existing.subtype);
  return signals;
}
