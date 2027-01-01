/**
 * 약물 구조 비교(연결 후보 탐색)와 평가 기록의 동일성·보존 판정을 분리하는 순수 모듈.
 * 독립된 잠금·메모·AI 원답·판정을 가진 두 기록은 약물 구조 키가 같더라도 절대 병합하지 않는다.
 */
import { extractWhoKey } from '../domain/evalChecklistOpinion';
import { isOffTablePair } from '../domain/gradeStatus';
import type { CausalityChecklistItem, PairEval } from '../types/adr';
import {
  collapseSpaces,
  createDrugStructureScope,
  type DrugStructureScope,
} from '../utils/drugStructure';
import { normalizeModelText } from '../utils/modelText';
import { isLockedPair } from './offTablePairs';

export interface StepCPairLike {
  term: string;
  drug: string;
  who?: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
}

function normText(value?: string): string {
  return collapseSpaces(normalizeModelText(value || '')).toLowerCase();
}

function normGrade(value?: string): string {
  const clean = normText(value);
  if (!clean || clean === '미평가') return '';
  return extractWhoKey(value || '') ?? clean;
}

function normSummary(value?: string): string {
  const clean = normText(value);
  return clean === '미평가' ? '' : clean;
}

/** 평가자가 잠근 쌍, AI가 평가한 쌍, 규칙 등급 쌍, 빈 쌍 순서다. */
export function evaluationWeight(pair: PairEval): number {
  if (isLockedPair(pair)) return 3;
  const hasAi = Boolean(
    (pair.aiWho && pair.aiWho !== '미평가')
    || pair.aiKorItems?.length
    || pair.aiNaranjoItems?.length
    || (pair.aiKor && pair.aiKor !== '미평가')
    || (pair.aiNaranjo && pair.aiNaranjo !== '미평가'),
  );
  if (hasAi || pair.source === 'ai') return 2;
  if (pair.who && pair.who !== '미평가') return 1;
  return 0;
}

export function detailWeight(pair: PairEval): number {
  return (pair.korItems?.length ?? 0) + (pair.naranjoItems?.length ?? 0)
    + (pair.aiKorItems?.length ?? 0) + (pair.aiNaranjoItems?.length ?? 0);
}

/** 체크리스트 문항 배열의 순서 독립적 내용 서명. 메모·점수·잠금·미응답 원문 차이를 보존한다. */
export function checklistSignature(
  items?: readonly CausalityChecklistItem[],
  opts?: { lockedOnly?: boolean; includeLock?: boolean },
): string {
  if (!items?.length) return '';
  const filtered = opts?.lockedOnly ? items.filter((item) => item.locked) : items;
  if (filtered.length === 0) return '';
  const includeLock = opts?.includeLock ?? true;
  return JSON.stringify(
    filtered
      .map((item) => [
        normText(item.label),
        item.state,
        item.score,
        item.note ?? '',
        Boolean(item.unanswered),
        ...(includeLock ? [Boolean(item.locked)] : []),
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

/** 기록 ID·약물 표면 순서·표 밖 표식·규칙 파생 필드를 제외한 독립 평가 내용 서명. */
export function pairContentSignature(pair: PairEval): string {
  const locked = isLockedPair(pair);
  return JSON.stringify([
    pair.source ?? '',
    Boolean(pair.whoLocked),
    normGrade(pair.who),
    normSummary(pair.kor),
    normSummary(pair.naranjo),
    normSummary(pair.ctcae),
    normGrade(pair.aiWho),
    normSummary(pair.aiKor),
    normSummary(pair.aiNaranjo),
    checklistSignature(pair.korItems),
    checklistSignature(pair.naranjoItems),
    checklistSignature(pair.aiKorItems, { includeLock: false }),
    checklistSignature(pair.aiNaranjoItems, { includeLock: false }),
    locked,
  ]);
}

function sameOptionalValue(a: string, b: string): boolean {
  return !a || !b || a === b;
}

function coversOptionalValue(existing: string, incoming: string): boolean {
  return !incoming || existing === incoming;
}

/** 빈 껍데기 연결이 아닌 실제 평가 내용(등급·요약·문항)을 하나라도 갖고 있는지 판정한다. */
export function hasStepCPairContent(pair: StepCPairLike): boolean {
  return Boolean(
    normGrade(pair.who)
    || normSummary(pair.kor)
    || normSummary(pair.naranjo)
    || normSummary(pair.ctcae)
    || pair.korItems?.length
    || pair.naranjoItems?.length,
  );
}

/** 기존 기록이 들어온 기록의 모든 비어 있지 않은 판단·문항 원문을 이미 포함하고 있는지 판정한다. */
export function stepCPairCovers(existing: StepCPairLike, incoming: StepCPairLike): boolean {
  return coversOptionalValue(normGrade(existing.who), normGrade(incoming.who))
    && coversOptionalValue(normSummary(existing.kor), normSummary(incoming.kor))
    && coversOptionalValue(normSummary(existing.naranjo), normSummary(incoming.naranjo))
    && coversOptionalValue(normSummary(existing.ctcae), normSummary(incoming.ctcae))
    && coversOptionalValue(
      checklistSignature(existing.korItems, { includeLock: false }),
      checklistSignature(incoming.korItems, { includeLock: false }),
    )
    && coversOptionalValue(
      checklistSignature(existing.naranjoItems, { includeLock: false }),
      checklistSignature(incoming.naranjoItems, { includeLock: false }),
    );
}

/** 빈 필드만 보완하고 이미 채워진 유효 판단·문항은 절대 덮어쓰지 않는다. */
export function mergeCompatibleStepCPair<T extends StepCPairLike>(existing: T, incoming: T): T {
  const pickGrade = (a?: string, b?: string) => (normGrade(a) ? a : (normGrade(b) ? b : (a ?? b)));
  const pickSummary = (a?: string, b?: string) => (normSummary(a) ? a : (normSummary(b) ? b : (a ?? b)));
  const pickItems = (a?: CausalityChecklistItem[], b?: CausalityChecklistItem[]) => (a?.length ? a : (b?.length ? b : undefined));
  const who = pickGrade(existing.who, incoming.who);
  const kor = pickSummary(existing.kor, incoming.kor);
  const naranjo = pickSummary(existing.naranjo, incoming.naranjo);
  const ctcae = pickSummary(existing.ctcae, incoming.ctcae);
  const korItems = pickItems(existing.korItems, incoming.korItems);
  const naranjoItems = pickItems(existing.naranjoItems, incoming.naranjoItems);
  return {
    ...incoming,
    ...existing,
    term: existing.term,
    drug: existing.drug,
    ...(who !== undefined ? { who } : {}),
    ...(kor !== undefined ? { kor } : {}),
    ...(naranjo !== undefined ? { naranjo } : {}),
    ...(ctcae !== undefined ? { ctcae } : {}),
    ...(korItems !== undefined ? { korItems } : {}),
    ...(naranjoItems !== undefined ? { naranjoItems } : {}),
  };
}

/** 한 응답 내의 두 AI 쌍이 같은 평가의 반복/상보 조각인지 판정한다. 서로 다른 유효 판단이면 false. */
export function canMergeStepCPair(existing: StepCPairLike, incoming: StepCPairLike): boolean {
  if (!sameOptionalValue(normGrade(existing.who), normGrade(incoming.who))) return false;
  if (!sameOptionalValue(normSummary(existing.kor), normSummary(incoming.kor))) return false;
  if (!sameOptionalValue(normSummary(existing.naranjo), normSummary(incoming.naranjo))) return false;
  if (!sameOptionalValue(normSummary(existing.ctcae), normSummary(incoming.ctcae))) return false;
  const exKor = checklistSignature(existing.korItems, { includeLock: false });
  const inKor = checklistSignature(incoming.korItems, { includeLock: false });
  if (!sameOptionalValue(exKor, inKor)) return false;
  const exNar = checklistSignature(existing.naranjoItems, { includeLock: false });
  const inNar = checklistSignature(incoming.naranjoItems, { includeLock: false });
  if (!sameOptionalValue(exNar, inNar)) return false;
  return true;
}

function sameAiOrigin(locked: PairEval, unlocked: PairEval): boolean {
  const lWho = normGrade(locked.aiWho);
  const uWho = normGrade(unlocked.aiWho);
  if (!lWho && !uWho) return false;
  if (normSummary(locked.ctcae) !== normSummary(unlocked.ctcae)) return false;
  if (lWho !== uWho) return false;
  if (normSummary(locked.aiKor) !== normSummary(unlocked.aiKor)) return false;
  if (normSummary(locked.aiNaranjo) !== normSummary(unlocked.aiNaranjo)) return false;
  if (checklistSignature(locked.aiKorItems, { includeLock: false }) !== checklistSignature(unlocked.aiKorItems, { includeLock: false })) {
    return false;
  }
  if (checklistSignature(locked.aiNaranjoItems, { includeLock: false }) !== checklistSignature(unlocked.aiNaranjoItems, { includeLock: false })) {
    return false;
  }
  // 잠긴 쪽에 없던 AI 문항이나 다른 요약이 미잠금 쪽에 있으면 별개 기록으로 보존한다.
  if (unlocked.korItems?.length && !locked.korItems?.length) return false;
  if (unlocked.naranjoItems?.length && !locked.naranjoItems?.length) return false;
  if (unlocked.korItems?.length && locked.korItems?.length) {
    if (checklistSignature(locked.korItems, { includeLock: false }) !== checklistSignature(unlocked.korItems, { includeLock: false })) {
      return false;
    }
  }
  if (unlocked.naranjoItems?.length && locked.naranjoItems?.length) {
    if (checklistSignature(locked.naranjoItems, { includeLock: false }) !== checklistSignature(unlocked.naranjoItems, { includeLock: false })) {
      return false;
    }
  }
  return true;
}

function preferExisting(candidate: PairEval, current: PairEval): boolean {
  const candOff = isOffTablePair(candidate);
  const currOff = isOffTablePair(current);
  if (candOff !== currOff) return !candOff;
  const candWeight = evaluationWeight(candidate);
  const currWeight = evaluationWeight(current);
  if (candWeight !== currWeight) return candWeight > currWeight;
  return detailWeight(candidate) > detailWeight(current);
}

/**
 * 같은 이상반응·구조적 약물 버킷 안에서도 빈 껍데기와 완전히 동일한 반복 입력만 정리하고,
 * 서로 다른 메모·잠금·원답·등급을 가진 독립 기록은 모두 보존한다.
 */
export function dedupePairEvalsWithScope(
  pairs: PairEval[],
  scope: DrugStructureScope = createDrugStructureScope(),
  tableDrugs?: readonly string[],
): PairEval[] {
  const bucketCanonicals = new Map<string, Set<string>>();
  if (tableDrugs?.length) {
    for (const rawDrug of tableDrugs) {
      const struct = scope.read(rawDrug);
      if (!struct.canonical) continue;
      const drugKey = scope.key(rawDrug);
      const set = bucketCanonicals.get(drugKey);
      if (set) set.add(struct.canonical);
      else bucketCanonicals.set(drugKey, new Set([struct.canonical]));
    }
  }
  const buckets = new Map<string, PairEval[]>();
  const bucketOrder: string[] = [];
  for (const pair of pairs) {
    const drugKey = scope.key(pair.drug);
    const pairCanon = scope.read(pair.drug).canonical;
    const tableCanons = bucketCanonicals.get(drugKey);
    const ownerSuffix = tableCanons && tableCanons.size > 1 && tableCanons.has(pairCanon)
      ? `::owner:${pairCanon}`
      : '';
    const key = `${normText(pair.term)}::${drugKey}${ownerSuffix}`;
    const list = buckets.get(key);
    if (list) {
      list.push(pair);
    } else {
      buckets.set(key, [pair]);
      bucketOrder.push(key);
    }
  }
  const out: PairEval[] = [];
  for (const key of bucketOrder) {
    const group = buckets.get(key)!;
    if (group.length === 1) {
      out.push(group[0]);
      continue;
    }
    // D1: 평가 내용이 있는 기록이 하나라도 있으면 빈 중복(weight 0)은 제거한다.
    const hasNonEmpty = group.some((pair) => evaluationWeight(pair) > 0);
    const active = hasNonEmpty ? group.filter((pair) => evaluationWeight(pair) > 0) : group;
    if (active.length === 1) {
      out.push(active[0]);
      continue;
    }
    // D2: 완전히 동일한 평가 내용 서명을 가진 반복 입력만 하나로 접는다.
    const bySig = new Map<string, PairEval>();
    const sigOrder: string[] = [];
    for (const pair of active) {
      const sig = hasNonEmpty ? pairContentSignature(pair) : '__empty__';
      const prev = bySig.get(sig);
      if (!prev) {
        bySig.set(sig, pair);
        sigOrder.push(sig);
      } else if (preferExisting(pair, prev)) {
        bySig.set(sig, pair);
      }
    }
    const deduped = sigOrder.map((sig) => bySig.get(sig)!);
    // D3: 잠긴 기록이 정확히 1건이고 같은 AI 원답 출처의 미잠금 사본만 있을 때 잠긴 쪽을 유지한다.
    const locked = deduped.filter(isLockedPair);
    if (locked.length === 1 && deduped.length > 1) {
      const onlyLocked = locked[0];
      const kept = deduped.filter((pair) => pair === onlyLocked || !sameAiOrigin(onlyLocked, pair));
      out.push(...kept);
    } else {
      out.push(...deduped);
    }
  }
  return out;
}
