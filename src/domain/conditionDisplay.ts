import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, ConditionShift } from '../types/adr';
import {
  buildTemporalWhatIfMatrix,
  listMissingCausalityCriteria,
  WHAT_IF_TERM_DECHALLENGE_EXCL,
  WHAT_IF_TERM_RECHALLENGE,
  WHAT_IF_TERM_TEMPORAL,
} from './causalityRules';
import { extractWhoKey, WHO_GRADE_ORDER } from './evalChecklistOpinion';
import { extractCaseContext } from './evalContext';
import { deriveClinicalFacts } from './temporalFacts';

const RECHALLENGE_INFO_TERM = '재투여 정보 확보 시';
const CONCOM_TERM_PREFIX = '병용약(';
const CONCOM_TERM_SUFFIX = ') 상호작용·감별';
const CONCOM_TIP_PREFIX = '병용 투여된 ';
const CONCOM_TIP_SUFFIX = ' 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.';
const CURRENT_TIP_PREFIX = '현재 ';
const CURRENT_TIP_SEP = ' · 미충족: ';

const WHAT_IF_TERMS: ReadonlySet<string> = new Set([
  WHAT_IF_TERM_TEMPORAL,
  WHAT_IF_TERM_DECHALLENGE_EXCL,
  WHAT_IF_TERM_RECHALLENGE,
]);

const RECHALLENGE_TIP_SUFFIX = ' · 재발 없음 시 Unlikely 검토 · Naranjo +2/-1 변동';

const AUTO_WHAT_IF_RESULTS: ReadonlySet<string> = new Set([
  'Possible (가능함) — 중단 후 호전·대체원인 배제 시 Probable 검토',
  '중단 후 호전·대체원인 배제 시 Probable (상당히 확실함) 검토',
  'Probable (상당히 확실함)',
  'Certain (확실함)',
]);

const AUTO_RECHALLENGE_TIPS: ReadonlySet<string> = new Set([
  '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 WHO-UMC Certain 상향 또는 Naranjo +2/-1 변동됩니다.',
  '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 재발 없음 시 하향 또는 Naranjo +2/-1 변동됩니다.',
]);

const AUTO_RECHALLENGE_RESULTS: ReadonlySet<string> = new Set([
  'Certain 상향 또는 Unlikely 검토',
  '재발 없음 시 Unlikely 검토',
  '재발 확인 시 Certain 상향 검토',
]);

const AUTO_CONCOM_RESULTS: ReadonlySet<string> = new Set([
  'Probable (상당히 확실함) 검토',
  'Probable (상당히 확실함) 유지·하향 검토',
  'Possible (가능함) 유지·하향',
  'Possible (가능함)로 하향 검토',
  '주 의심약 단일 설명력 약화 (하향 검토)',
]);

function whoRank(key: string | null): number {
  return key ? WHO_GRADE_ORDER.indexOf(key as (typeof WHO_GRADE_ORDER)[number]) : -1;
}

const POSSIBLE_RANK = whoRank('Possible');
const CERTAIN_RANK = whoRank('Certain');

function concomResultFor(rechallengeRecurred: boolean, currentWho: string): string {
  const key = extractWhoKey(currentWho);
  const rank = whoRank(key);
  if (rechallengeRecurred) {
    if (key === 'Probable') return 'Probable (상당히 확실함) 유지·하향 검토';
    if (rank >= CERTAIN_RANK) return 'Probable (상당히 확실함) 검토';
    return '주 의심약 단일 설명력 약화 (하향 검토)';
  }
  if (key === 'Possible') return 'Possible (가능함) 유지·하향';
  if (rank > POSSIBLE_RANK) return 'Possible (가능함)로 하향 검토';
  return '주 의심약 단일 설명력 약화 (하향 검토)';
}

function buildConcomCondition(
  concomNames: string,
  rechallengeRecurred: boolean,
  currentWho: string,
): ConditionShift {
  return {
    term: `${CONCOM_TERM_PREFIX}${concomNames.split(',')[0].trim()}${CONCOM_TERM_SUFFIX}`,
    tip: `${CONCOM_TIP_PREFIX}${concomNames}${CONCOM_TIP_SUFFIX}`,
    result: concomResultFor(rechallengeRecurred, currentWho),
  };
}

function buildRechallengeCondition(currentWho: string): ConditionShift {
  const key = extractWhoKey(currentWho);
  if (key === 'Certain') {
    return {
      term: RECHALLENGE_INFO_TERM,
      tip: '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 재발 없음 시 하향 또는 Naranjo +2/-1 변동됩니다.',
      result: '재발 없음 시 Unlikely 검토',
    };
  }
  return {
    term: RECHALLENGE_INFO_TERM,
    tip: '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 WHO-UMC Certain 상향 또는 Naranjo +2/-1 변동됩니다.',
    result: key === 'Unlikely' ? '재발 확인 시 Certain 상향 검토' : 'Certain 상향 또는 Unlikely 검토',
  };
}

/** 대표 WHO 등급과 구조화 사실만으로 자동 변동 조건을 생성한다(생성·표시 단일 경로). */
export function buildDynamicConditions(
  curCase: AdrCase,
  facts: ClinicalFactsPayload | null,
  currentWhoOverride?: string,
): ConditionShift[] {
  if (!facts) return [];
  const rawWho = (currentWhoOverride !== undefined ? currentWhoOverride : curCase.evalSummary.who) || '';
  const currentWho = extractWhoKey(rawWho) ? rawWho.trim() : '';
  const ctx = extractCaseContext(curCase);
  const out: ConditionShift[] = [];
  if (ctx.concomNames) {
    out.push(buildConcomCondition(ctx.concomNames, Boolean(facts.rechallengeRecurred), currentWho));
  }
  const whatIfs = buildTemporalWhatIfMatrix(facts, currentWho);
  const hasRechallengeWhatIf = whatIfs.some((whatIf) => whatIf.condition === WHAT_IF_TERM_RECHALLENGE);
  if (!facts.rechallengeRecurred && !hasRechallengeWhatIf) {
    out.push(buildRechallengeCondition(currentWho));
  }
  for (const whatIf of whatIfs) {
    const isRechallengeWhatIf = whatIf.condition === WHAT_IF_TERM_RECHALLENGE;
    const baseTip = `현재 ${whatIf.current} · 미충족: ${whatIf.missingCriteria.join(', ') || '없음'}`;
    out.push({
      term: whatIf.condition,
      tip: isRechallengeWhatIf ? baseTip + RECHALLENGE_TIP_SUFFIX : baseTip,
      result: whatIf.ifSatisfied,
    });
  }
  return out;
}

function isWrappedBy(value: string, prefix: string, suffix: string): boolean {
  return value.startsWith(prefix) && value.endsWith(suffix) && value.length > prefix.length + suffix.length;
}

function parseAutoWhatIfTipHeader(tip: string): { missingRest: string } | null {
  if (!tip.startsWith(CURRENT_TIP_PREFIX)) return null;
  const sepIdx = tip.indexOf(CURRENT_TIP_SEP, CURRENT_TIP_PREFIX.length);
  if (sepIdx < 0) return null;
  const gradePart = tip.slice(CURRENT_TIP_PREFIX.length, sepIdx);
  if (gradePart.includes('·') || !extractWhoKey(gradePart)) return null;
  return { missingRest: tip.slice(sepIdx + CURRENT_TIP_SEP.length) };
}

function isAutoConcomCondition(cd: ConditionShift): boolean {
  return (
    isWrappedBy(cd.term, CONCOM_TERM_PREFIX, CONCOM_TERM_SUFFIX) &&
    isWrappedBy(cd.tip, CONCOM_TIP_PREFIX, CONCOM_TIP_SUFFIX) &&
    AUTO_CONCOM_RESULTS.has(cd.result)
  );
}

function isAutoRechallengeCondition(cd: ConditionShift): boolean {
  return (
    cd.term === RECHALLENGE_INFO_TERM &&
    AUTO_RECHALLENGE_TIPS.has(cd.tip) &&
    AUTO_RECHALLENGE_RESULTS.has(cd.result)
  );
}

function formatSyncedWhatIfTip(currentWho: string, missingRest: string): string {
  return currentWho ? `${CURRENT_TIP_PREFIX}${currentWho}${CURRENT_TIP_SEP}${missingRest}` : `미충족: ${missingRest}`;
}

/**
 * 저장된 변동 조건 중 고정 자동 포맷만 현재 대표 WHO와 구조화 사실로
 * `buildDynamicConditions` 단일 경로에서 재계산한다.
 * 저장 문구의 임상 의미 역추론은 하지 않으며, 시드·사용자 편집 문구는 보존한다.
 */
export function resolveConditionsForDisplay(
  curCase: AdrCase,
  factsOverride?: ClinicalFactsPayload | null,
): ConditionShift[] {
  const raw = curCase.evalSummary.conditions ?? [];
  if (raw.length === 0) return [];
  const hasAnyCandidate = raw.some(
    (cd) =>
      isAutoConcomCondition(cd) ||
      isAutoRechallengeCondition(cd) ||
      (WHAT_IF_TERMS.has(cd.term) && parseAutoWhatIfTipHeader(cd.tip) !== null),
  );
  if (!hasAnyCandidate) return raw;

  const rawWho = (curCase.evalSummary.who || '').trim();
  const currentWho = extractWhoKey(rawWho) ? rawWho : '';
  const facts = factsOverride !== undefined ? factsOverride : deriveClinicalFacts(curCase);
  const freshAuto = facts ? buildDynamicConditions(curCase, facts, currentWho) : null;
  const unjudgedMissingTip = facts && !currentWho
    ? `미충족: ${listMissingCausalityCriteria(facts).join(', ') || '없음'}`
    : null;

  const out: ConditionShift[] = [];
  let insertedAuto = false;

  for (const cd of raw) {
    const autoConcom = isAutoConcomCondition(cd);
    const autoRechallenge = isAutoRechallengeCondition(cd);
    const whatIfHeader = WHAT_IF_TERMS.has(cd.term) ? parseAutoWhatIfTipHeader(cd.tip) : null;
    const autoWhatIf = whatIfHeader !== null && AUTO_WHAT_IF_RESULTS.has(cd.result);

    if (autoConcom || autoRechallenge || autoWhatIf) {
      if (!freshAuto) {
        out.push(whatIfHeader ? { ...cd, tip: formatSyncedWhatIfTip(currentWho, whatIfHeader.missingRest) } : cd);
        continue;
      }
      if (!insertedAuto) {
        out.push(...freshAuto);
        insertedAuto = true;
      }
      if (autoWhatIf && unjudgedMissingTip) {
        out.push({ ...cd, tip: unjudgedMissingTip });
      }
      continue;
    }

    if (whatIfHeader) {
      out.push({ ...cd, tip: formatSyncedWhatIfTip(currentWho, whatIfHeader.missingRest) });
      continue;
    }

    out.push(cd);
  }
  return out;
}
