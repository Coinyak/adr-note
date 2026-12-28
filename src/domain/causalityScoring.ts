import { isKeptValue, normalizeOutcome } from '../utils/kaersValues';
import type { CausalityChecklistItem, EvalCheckState } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { isPlaceholderText } from '../utils/casePlaceholder';
import {
  computeKorGrade,
  computeNaranjoGrade,
  formatKorSummary,
  formatNaranjoSummary,
} from './causalityRules';
import {
  KOR_SCORE_SPEC,
  NARANJO_SCORE_SPEC,
  mergeLockedChecklistItems,
  type ScoreItemSpec,
} from './evalChecklist';
import { KOR_ALLOWED_SCORES, NARANJO_ALLOWED_SCORES, scaleTotalOf } from './scaleTotal';

export { KOR_ALLOWED_SCORES, NARANJO_ALLOWED_SCORES };

/** 한국형 v2.0·Naranjo 공식 문항 라벨(점수표와 프롬프트가 같은 목록을 쓴다). */
export const KOR_CHECKLIST_LABELS = KOR_SCORE_SPEC.map((spec) => spec.label);
export const NARANJO_CHECKLIST_LABELS = NARANJO_SCORE_SPEC.map((spec) => spec.label);

const allowedScoreList = (allowed: Record<number, readonly number[]>) =>
  Object.entries(allowed).map(([slot, scores]) => `${slot}번 ${scores.join('/')}`).join(', ');

/** 채팅·리뷰·장문 분해 Step C가 공유하는 문항별 체크리스트 작성 규칙. */
export const CAUSALITY_CHECKLIST_RULE =
  `- 평가 도구 표시 설정과 무관하게, 쌍별 인과성은 pairs[]의 쌍마다 korItems(한국형 v2.0 8문항)와 naranjoItems(Naranjo 10문항)를 빠짐없이 채운다: [{ "label": "1. 시간적 선후관계", "state": "ok|no|na", "score": 3, "note": "한 줄 근거" }]. 번호와 라벨은 공식 항목을 그대로 쓰고, 각 note에는 원문·처방·문헌에 근거한 판단 사유를 1줄로 적으며 근거가 없는 문항은 state "na", score 0으로 둔다. 한국형 v2.0: ${KOR_CHECKLIST_LABELS.join(' / ')}. Naranjo: ${NARANJO_CHECKLIST_LABELS.join(' / ')}. score에는 문항별 공식 점수만 쓴다. 한국형 v2.0: ${allowedScoreList(KOR_ALLOWED_SCORES)}. Naranjo: ${allowedScoreList(NARANJO_ALLOWED_SCORES)}. 한국형 6번은 허가사항에 반영되어 있으면 3, 허가사항에는 없으나 증례보고가 있으면 2, 알려진 바 없으면 0이다.`;
/** WHO-UMC 공식 정의. 정의 없이 등급 이름만 물으면 예시로 적힌 등급에 쏠린다. */
export const WHO_UMC_CRITERIA_RULE = [
  '- WHO-UMC 등급은 아래 공식 정의에 맞는 것을 고르고, 의견에 쓴 시간관계·대체원인 판단과 같은 등급을 준다.',
  '  · Certain (확실함): 투여와의 시간적 관계가 타당하고, 질병이나 다른 약으로 설명되지 않으며, 중단 후 반응이 타당하고, 약리학적·현상학적으로 결정적이며, 필요하면 재투여로 확인됨.',
  '  · Probable (상당히 확실함): 투여와의 시간적 관계가 합리적이고, 질병이나 다른 약이 원인일 가능성이 적으며, 중단하거나 줄인 뒤의 반응이 임상적으로 합리적임. 의심약을 같은 용량으로 계속 썼거나, 중단·감량 기록이 없거나, 중단·감량 뒤의 경과를 모르면 이 조건을 채우지 못함. 재투여 정보는 필요하지 않음.',
  '  · Possible (가능함): 투여와의 시간적 관계가 합리적이지만, 질병이나 다른 약으로도 설명될 수 있음. 중단에 대한 정보가 없거나 불분명할 수 있음.',
  '  · Unlikely (가능성 적음): 투여와의 시간적 관계로 보아 관련성이 적고(불가능하지는 않음), 질병이나 다른 약으로 타당하게 설명됨.',
  '  · Conditional (평가곤란): 적절히 평가하려면 자료가 더 필요하거나 추가 자료를 검토 중임.',
  '  · Unassessable (평가불가): 정보가 부족하거나 서로 모순되어 판단할 수 없고, 보완하거나 확인할 수 없음.',
].join('\n');
/** 쌍마다 점검 문항보다 먼저 적게 하는 칸. 근거를 먼저 옮겨 적으면 처방 시각을 투여 시각으로 읽는 일이 준다. 앱은 이 값을 쓰지 않는다. */
export const EXPOSURE_FIELD = '"exposure":"실제로 쓴 근거의 원문 인용. 없으면 처방만 있음"';
export const CAUSALITY_SCALE_GUIDANCE_RULE = [
  '- 의심약마다 실제로 쓴 근거를 원문에서 먼저 찾은 뒤 점검 문항을 채운다. 투여 기록, 투약 표시(시각/Y는 투여, 시각/X는 미투여), 환자의 복용 진술, 쓰다가 중단한 기록이 근거이고, 처방과 처방 시각은 근거가 아니다. 근거가 없으면 "투여 후 발생"이라고 쓰지 않고 문항 note와 검토의견에 "처방은 있으나 투여·복용 미확인"이라고 적는다. 투여하지 않았거나 먹지 않았다고 적혀 있으면 노출 없음으로 평가한다. 같은 기간 다른 약의 투여 기록은 있는데 이 약만 없으면 Probable 이상을 주지 않는다. 투여 기록이 전혀 없는 요약 기록이면 처방대로 투여했다고 보고 평가하되 그 전제를 검토의견에 밝힌다.',
  WHO_UMC_CRITERIA_RULE,
  '- 한국형 v2.0 4번(병용약물)은 병용약물 단독으로 설명 불가 또는 의심약물과 병용약물의 상호작용으로 설명되는 경우(+2), 병용약물 단독 설명 가능(-3), 정보 부족(0)이다. Naranjo Q5(대체 원인)는 단독으로(on their own) 이상반응을 설명할 수 있는 대체원인이 없으면(+2), 단독 유발 가능한 상대약(예: 약력학적 상가작용)·질환이 있으면(-1), 불명확하면(0)이다. PK와 PD 상호작용에서 두 척도가 다르게 채점될 수 있다.',
  '- 비약물요인(5번)은 투여 전 정상이던 임상상태·검사수치가 약물 시작 후 악화되고 기저질환이 기존 치료로 조절 중이면 비약물요인만으로 설명 어려움(+1)으로 두고, 기저질환 자체가 급성 이상반응의 직접 원인이면(-1)으로 둔다.',
  '- 첫 투여 과거력(0/-1), 단회 투여 회복(+3/0) 등 평가자 주관 분기 항목은 질문하지 말고 합리적 점수를 선택한 뒤 note에 괄호로 짧게 병기한다. 한국형 총점이 12점 이상이어도 재투여 양성 등 결정적 근거가 없으면 WHO-UMC는 Probable을 유지한다.',
  '- 정규 오더와 간호일지·환자 진술이 충돌하면(예: 오더 유지 vs 미투약·자가중단) 실제 투약·중단 경과를 우선해 판단하고, 오더와의 불일치를 해당 문항 note에 1줄로 명시한다.',
  '- 투여 후 발현 선후가 원문에 명시되어 있으면 정확한 달력 날짜가 없더라도 시간적 선후관계(한국형 1번/Naranjo Q2)를 타당으로 평가하되 날짜 미기재 한계를 note에 남기고, 투여 후 발현 여부 자체가 불분명한 추적 기록만 있으면 Conditional 또는 보수적 Possible로 둔다. 투여 종료 후 지연 발현(DRESS·장반감기 약물 등)은 반감기·면역기전 문맥으로 선후관계를 판단하되 추가 중단 중재가 없었으므로 한국형 2번은 0(na)으로 두고, Naranjo Q3는 특이 길항제(날록손·비타민K·NAC 등, 일반 스테로이드·수액 제외) 투여 후 호전이 있을 때만 +1을 검토한다. 약물 유지 중 자연 호전(적응)이나 일시 호전 뒤 중단 후 지속된 경우 중단 호전 +3을 부여하지 않으며, 수액·스테로이드 등 대증처치가 중단과 동시에 시행돼 중단 효과를 분리하기 어려우면 중단 호전 문항(한국형 2번/Naranjo Q3)에서 0(모름)과 note 한계 명시를 검토한다.',
  '- 패혈증·기저질환 악화 등 강력한 비약물 대체원인이 공존해 단독 배제가 불완전하면 비약물요인(한국형 5번)·대체원인(Naranjo Q5)을 0점(불명확) 또는 -1점과 WHO-UMC Possible로 두고, Probable을 선택할 때는 대체원인 배제 근거를 문항 note에 명시한다.',
].join('\n');

const RECOVERY_NEGATIVE_OUTCOME_RE =
  /회복되지\s*않|미회복|호전\s*없|호전되지\s*않|미호전|지속|악화|미상|불명|모름|알\s*수\s*없/;
const RECOVERY_POSITIVE_OUTCOME_RE =
  /회복됨|회복중|호전|회복|해소|소실|완화|정상화|resolved|improved/i;

/** 이상반응 outcome 문자열이 회복·호전을 양성으로 나타내는지 판정한다(부정·미상 우선). */
export function isPositiveRecoveryOutcome(outcome?: string): boolean {
  // 선택지·별칭은 선택지 이름으로 읽고('회복 안됨' → '회복되지 않음'), 선택지 밖의 문구는 회복으로 세지 않는다.
  const text = normalizeOutcome(outcome);
  if (!text || isKeptValue('outcome', text) || RECOVERY_NEGATIVE_OUTCOME_RE.test(text)) return false;
  return RECOVERY_POSITIVE_OUTCOME_RE.test(text);
}

/** 사용자가 한국형 8번(특이적인 검사)을 +3으로 직접 잠근 경우에만 특이검사 양성으로 본다. */
export function hasLockedKorSpecificTestPositive(items?: readonly CausalityChecklistItem[]): boolean {
  return Boolean(items?.some((item) =>
    item.locked === true && item.score === 3 && resolveSlot(item.label, KOR_SCORE_SPEC) === 8));
}

function normalizeCasePairPart(value: unknown): string {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * 활성 이상반응 1건·후보 쌍 1건·활성 의심약 1건 이하일 때만 단일 쌍 사례로 본다.
 * 소유 쌍 정보가 없는 사례 요약 잠금을 무관한 다른 쌍에 전파하지 않기 위한 기준이다.
 */
export function isSinglePairCase(input: {
  adrRows: readonly { term?: string }[];
  suspectRows: readonly { drug?: string }[];
  pairEvals?: readonly { term?: string; drug?: string }[];
}): boolean {
  const adrs = input.adrRows.filter((row) => !isPlaceholderText(String(row.term ?? '').trim()));
  if (adrs.length !== 1) return false;
  const suspects = input.suspectRows.filter((row) => !isPlaceholderText(String(row.drug ?? '').trim()));
  if (suspects.length > 1) return false;
  const termKey = normalizeCasePairPart(adrs[0].term);
  const termPairs = (input.pairEvals ?? []).filter((pair) => normalizeCasePairPart(pair.term) === termKey);
  if (termPairs.length === 0) return true;
  const keys = new Set(termPairs.map((pair) => `${termKey}::${normalizeCasePairPart(pair.drug)}`));
  return keys.size === 1;
}

export interface SanitizedCausalityChecklist {
  items: CausalityChecklistItem[];
  /** 공식 배점에 없는 점수가 있으면 합산하지 않는다. */
  total: number | null;
  grade: string;
  summary: string;
  /** 잠금 병합 전, AI가 실제로 답한 비잠금 슬롯. 점수는 AI가 쓴 그대로다. */
  aiAuthoredItems: CausalityChecklistItem[];
}

function resolveSlot(label: string, specs: readonly ScoreItemSpec[]): number | null {
  const text = (label || '').trim();
  if (!text) return null;
  const prefix = text.match(/^(?:Q\s*)?(\d+)\s*[.)\]:-]?\s*/i);
  if (prefix) {
    const slot = Number(prefix[1]);
    return slot >= 1 && slot <= specs.length ? slot : null;
  }
  const lowered = text.toLowerCase();
  const found = specs.findIndex((spec) => {
    const body = spec.label.replace(/^\d+\.\s*/, '').toLowerCase();
    return lowered === spec.label.toLowerCase() || lowered === body || lowered.includes(body);
  });
  return found >= 0 ? found + 1 : null;
}

/** AI가 개별 문항을 제출하지 않았거나 점수를 적지 않은 자리에 남기는 메모. */
export const AI_UNANSWERED_NOTE = 'AI 미응답';

/** 평가자가 잠갔거나 AI가 점수를 적은 문항인지. 적지 않은 0점과 AI의 0점을 구분한다. */
export const isAnsweredItem = (item: CausalityChecklistItem) => item.locked === true || !item.unanswered;

/** 필터·잠금 병합 전 AI가 제출한 비잠금 문항을 점수 그대로 보존한다. */
export function snapshotRawAiItems(
  items: readonly CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
): CausalityChecklistItem[] | undefined {
  const specs = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  const bySlot = itemsBySlot(items?.filter((item) => !item.locked), specs);
  const raw = specs.flatMap((spec, index) => {
    const item = bySlot.get(index + 1);
    return item ? [normalizeChecklistItem(spec, item)] : [];
  });
  return raw.length > 0 ? raw : undefined;
}

/** 문항 이름만 공식 이름으로 맞춘다. 점수는 바꾸지 않고, 상태는 AI가 안 적었을 때만 점수 부호로 채운다. */
function normalizeChecklistItem(spec: ScoreItemSpec, raw: CausalityChecklistItem | undefined): CausalityChecklistItem {
  const base = { label: spec.label, okScore: spec.okScore, noScore: spec.noScore, locked: false };
  const value = raw?.score as unknown;
  const score = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
  const note = (raw?.note || '').trim();
  if (!raw || raw.unanswered || !Number.isFinite(score)) {
    return { ...base, state: 'na', score: 0, note: note || AI_UNANSWERED_NOTE, unanswered: true };
  }
  const given: EvalCheckState = raw.state === 'ok' || raw.state === 'no' ? raw.state : 'na';
  const state: EvalCheckState = given !== 'na' || score === 0 ? given : score > 0 ? 'ok' : 'no';
  return { ...base, state, score, note };
}

function itemsBySlot(
  items: readonly CausalityChecklistItem[] | undefined,
  specs: readonly ScoreItemSpec[],
): Map<number, CausalityChecklistItem> {
  const mapped = new Map<number, CausalityChecklistItem>();
  for (const item of items ?? []) {
    const slot = resolveSlot(item.label, specs);
    if (slot && !mapped.has(slot)) mapped.set(slot, item);
  }
  return mapped;
}

function lockedSlotSet(
  existingLocked: readonly CausalityChecklistItem[] | undefined,
  specs: readonly ScoreItemSpec[],
): Set<number> {
  const locked = new Set<number>();
  for (const item of existingLocked ?? []) {
    if (!item.locked) continue;
    const slot = resolveSlot(item.label, specs);
    if (slot) locked.add(slot);
  }
  return locked;
}

/** 척도 전체가 누락되었을 때 빈 목록('미평가')으로 두되 사용자 수동 잠금 문항만 보존한다. */
export function buildScaleOmittedFallback(
  kind: 'kor' | 'naranjo',
  existingLocked?: readonly CausalityChecklistItem[],
): { summary: string; items?: CausalityChecklistItem[] } {
  const locked = existingLocked?.filter((item) => item.locked) ?? [];
  if (locked.length === 0) return { summary: '미평가' };
  const summary = kind === 'kor' ? formatKorSummary(locked) : formatNaranjoSummary(locked);
  return { summary, items: locked };
}

/** AI가 채운 문항을 점수 그대로 공식 문항 순서에 놓고, 빠진 자리는 미응답으로 둔 뒤 잠금 문항을 병합해 합산한다. */
export function sanitizeAndScoreAiChecklist(
  rawItems: CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
  existingLocked?: CausalityChecklistItem[],
): SanitizedCausalityChecklist | null {
  if (!rawItems?.length) return null;
  const specs = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  const rawBySlot = itemsBySlot(rawItems, specs);
  const lockedSlots = lockedSlotSet(existingLocked, specs);
  const generated = specs.map((spec, index) => normalizeChecklistItem(spec, rawBySlot.get(index + 1)));
  const aiAuthoredItems = generated.filter((item, index) => !item.unanswered && !lockedSlots.has(index + 1));
  const items = mergeLockedChecklistItems(generated, existingLocked);
  const total = scaleTotalOf(items, kind);
  const grade = total === null ? '' : kind === 'kor' ? computeKorGrade(total) : computeNaranjoGrade(total);
  const summary = kind === 'kor' ? formatKorSummary(items) : formatNaranjoSummary(items);
  return { items, total, grade, summary, aiAuthoredItems };
}

export interface RepairableSelfContradiction {
  message: string;
  subtype: 'alt_cause' | 'certain_unconfirmed';
}

/**
 * 단일 쌍 V5 자동수리 대상인 AI 문항 자기모순만 반환한다.
 * - 한국형 4번(-3) 또는 5번(-1)이 직접 응답되었는데 Probable 이상
 * - 한국형 7번과 8번이 모두 직접 응답된 0 이하인데 Certain(평가자 긍정 근거·잠금 제외)
 * 누락 문항은 0으로 추정하지 않는다.
 */
export function findAiRepairableSelfContradiction(
  aiWho: string | undefined,
  aiKorItems?: readonly CausalityChecklistItem[],
  facts?: Partial<Pick<ClinicalFactsPayload, 'rechallengeRecurred' | 'specificTestPositive'>>,
  existingLocked?: readonly CausalityChecklistItem[],
  alternativeCauseAnswered = false,
): RepairableSelfContradiction | null {
  const grade = (aiWho || '').match(/(Certain|Probable)/i)?.[1];
  if (!grade || !aiKorItems?.length) return null;
  const locked = lockedSlotSet(existingLocked, KOR_SCORE_SPEC);
  const directSlotScore = (slot: number): number | null => {
    if (locked.has(slot)) return null;
    const item = aiKorItems.find((cand) => !cand.locked && resolveSlot(cand.label, KOR_SCORE_SPEC) === slot);
    return typeof item?.score === 'number' && Number.isFinite(item.score) ? item.score : null;
  };
  if (!alternativeCauseAnswered) {
    const altConflicts: string[] = [];
    if (directSlotScore(4) === -3) altConflicts.push('병용약물 단독 설명 가능(-3)');
    if (directSlotScore(5) === -1) altConflicts.push('비약물요인 단독 설명 가능(-1)');
    if (altConflicts.length > 0) {
      return {
        message: `AI 자기모순: ${altConflicts.join(' · ')} 항목을 부여했는데 WHO ${grade} 이상으로 평가`,
        subtype: 'alt_cause',
      };
    }
  }
  if (grade.toLowerCase() === 'certain' && facts?.rechallengeRecurred !== true && facts?.specificTestPositive !== true) {
    const k7 = directSlotScore(7);
    const k8 = directSlotScore(8);
    if (k7 !== null && k8 !== null && k7 <= 0 && k8 <= 0) {
      return {
        message: 'AI 자기모순: 재투약(7번)과 특이검사(8번)를 모두 0 이하로 응답했는데 WHO Certain으로 평가',
        subtype: 'certain_unconfirmed',
      };
    }
  }
  return null;
}
