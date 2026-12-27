import { CLAUSE_SPLIT_RE } from './evalContext';
import { clauseMentionsTerm } from './severityInference';

export const CONTRAST_SPLIT_RE = /(?:,\s*|으나|지만|는데|반면|\b(?:while|but|although|however)\b)/i;

const DECHALLENGE_STOP_RE = /(?:중단|중지|감량)\s*후(?:에도)?/;
const DECHALLENGE_POS_RE = /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)/;
const DECHALLENGE_NEG_RE =
  /(?:미호전|호전\s*(?:없|되지\s*않|안\s*됨|안됨)|회복\s*(?:없|되지\s*않)|변화\s*없|개선\s*(?:없|근거\s*없)|지속|악화)/;
const DECHALLENGE_POS_NEGATED_RE =
  /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)\s*(?:없|않|못|되지\s*않|안\s*됨|안됨|기록\s*없|언급\s*없)/;
const DECHALLENGE_HEDGED_RE =
  /(?:추정|추측|가능성|사료|생각|의심|여겨|불확실|불분명|미상|불명|모름|미확인|확인되지|기록\s*없|언급\s*없|여부)/;
const DECHALLENGE_TRANSIENT_RE = /일시(?:적)?/;
const DECHALLENGE_NO_RECORD_RE =
  /(?:호전|회복)\s*(?:여부\s*(?:미상|불명|모름|미확인)|기록\s*없|언급\s*없|정보\s*없)|경과\s*(?:미상|불명|모름|기록\s*없)/;
const PRE_STOP_RESOLUTION_RE =
  /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)[^.\n]{0,20}(?:다음\s*날|이튿날|\d+\s*(?:분|시간|일|주)\s*(?:후|뒤)|직후|이후|후에?|전(?:에)?)[^.\n]{0,20}(?:약제|약물|투약|투여)?\s*(?:중단|중지|감량)|(?:중단|중지|감량)\s*전[^.\n]{0,20}(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)/;
const PREDICATE_ANCHOR_RE =
  /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)|미호전|미회복|변화\s*없|개선|지속|악화|경과|여부/;
const DURATION_PREFIX_RE =
  /^(?:(?:(?:\d+(?:\.\d+)?\s*(?:초|분|시간|일|주|개월)|수일|며칠|수시간)\s*(?:후|뒤|만에|경|내|이내)?|다음\s*날|이튿날|당일)(?:에|부터|경)?|(?:추가\s*)?(?:처치|치료|투약|투여)\s*없이)\s*/;
const ALL_SUBJECT_RE = /^(?:모두|전부|다)(?:가|는|도)?$/;
const GENERIC_SUBJECT_RE =
  /^(?:(?:증상|이상\s*반응|이상\s*사례|임상(?:적|\s*증상)?|상태|횟수|빈도|정도|강도|범위|크기|수치|전반적(?:으로)?|점차|서서히|즉시|바로|일시(?:적(?:으로)?)?|완전(?:히)?|전혀|별다른|특별한|추가|이후|계속|여전히|다시|해당|동일)(?:은|는|이|가|도|에|의|로|으로|에서)?\s*)*$/;

function classifySubject(
  subject: string,
  targetTerm: string | undefined,
  allowGenericSubject: boolean,
): 'match' | 'ambiguous_generic' | 'other' {
  if (!targetTerm?.trim()) return 'match';
  let clean = subject.trim();
  while (DURATION_PREFIX_RE.test(clean)) clean = clean.replace(DURATION_PREFIX_RE, '').trim();
  if (ALL_SUBJECT_RE.test(clean)) return 'match';
  if (!clean || GENERIC_SUBJECT_RE.test(clean)) {
    return allowGenericSubject ? 'match' : 'ambiguous_generic';
  }
  return clauseMentionsTerm(clean, targetTerm) ? 'match' : 'other';
}

/**
 * 중단/감량 여부와 완전 회복 결과·본문 경과를 분리해
 * 임상적 호전 확인(true), 호전 없음 확인(false), 미상/추정/해당 없음(null) 3상태로 도출한다.
 * `targetTerm`이 주어지면 다른 증상이 주어로 명시된 절은 제외하고,
 * 복수 ADR(`allowGenericSubject=false`)의 일반·생략 주어 절은 명시 개별 근거가 없으면 `null`로 보류한다.
 */
export function deriveDechallengeImproved(
  hasStopped: boolean,
  outcome?: string,
  detail?: string,
  targetTerm?: string,
  allowGenericSubject = true,
): boolean | null {
  if (!hasStopped) return null;
  const detailText = (detail || '').trim();
  const segments = detailText
    ? detailText
        .split(CLAUSE_SPLIT_RE)
        .flatMap((clause) => clause.split(CONTRAST_SPLIT_RE))
        .map((segment) => segment.trim())
        .filter(Boolean)
    : [];
  let postStopImproved = false;
  let postStopNotImproved = false;
  let postStopHedged = false;
  let hasAmbiguousGeneric = false;
  let preStopResolved = false;
  for (const segment of segments) {
    const stopMatch = DECHALLENGE_STOP_RE.exec(segment);
    if (stopMatch) {
      // 행위·대상 수식어('의심약 중단 후' 등)와 경과 술어·주어 범위를 분리한다.
      const predicate = segment.slice(stopMatch.index + stopMatch[0].length).trim();
      const anchor = PREDICATE_ANCHOR_RE.exec(predicate);
      if (!anchor) continue;
      const subjectKind = classifySubject(predicate.slice(0, anchor.index), targetTerm, allowGenericSubject);
      if (subjectKind === 'other') continue;
      const hedged = DECHALLENGE_HEDGED_RE.test(predicate);
      const transient = DECHALLENGE_TRANSIENT_RE.test(predicate);
      const hasNeg = DECHALLENGE_NEG_RE.test(predicate);
      const hasPos = DECHALLENGE_POS_RE.test(predicate) && !DECHALLENGE_POS_NEGATED_RE.test(predicate);
      if (subjectKind === 'ambiguous_generic') {
        if (hedged || hasPos || hasNeg) hasAmbiguousGeneric = true;
        continue;
      }
      if (hedged) {
        if (hasPos || hasNeg) postStopHedged = true;
      } else if (hasPos && !hasNeg) {
        if (!transient) postStopImproved = true;
      } else if (hasNeg && !hasPos) {
        postStopNotImproved = true;
      } else if (hasPos && hasNeg) {
        postStopHedged = true;
      }
    } else if (PRE_STOP_RESOLUTION_RE.test(segment)) {
      const preMatch = PRE_STOP_RESOLUTION_RE.exec(segment);
      const subjectKind = preMatch
        ? classifySubject(segment.slice(0, preMatch.index), targetTerm, allowGenericSubject)
        : 'match';
      if (subjectKind === 'match') preStopResolved = true;
    }
  }
  if (postStopImproved && postStopNotImproved) return null;
  if (postStopImproved) return true;
  if (postStopHedged) return null;
  if (postStopNotImproved) return false;
  if (preStopResolved) return null;
  if (hasAmbiguousGeneric) return null;
  if (detailText && DECHALLENGE_NO_RECORD_RE.test(detailText)) return null;

  const o = (outcome || '').trim();
  if (o) {
    if (
      /^(?:모름|미상|불명|알\s*수\s*없음)$/i.test(o) ||
      /미상|불명|확인\s*불가|알\s*수\s*없/.test(o)
    ) {
      return null;
    }
    if (/(?:회복되지\s*않|미회복|호전\s*없|호전되지\s*않|지속|악화)/.test(o)) {
      return false;
    }
    if (/(?:회복됨|회복중|호전)/.test(o)) {
      return true;
    }
  }
  return null;
}
