import { drugMentionedInClause } from '../utils/drugNameMatch';
import { isKeptValue } from '../utils/kaersValues';
import { CLAUSE_SPLIT_RE } from './evalContext';
import { clauseMentionsTerm } from './severityInference';

export const CONTRAST_SPLIT_RE = /(?:,\s*|으나|지만|는데|반면|\b(?:while|but|although|however)\b)/i;

const DECHALLENGE_STOP_RE = /(중단|중지|감량)\s*후(?:에도)?/;
const DECHALLENGE_POS_RE = /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)/;
const DECHALLENGE_NEG_RE =
  /(?:미호전|호전\s*(?:없|되지\s*않|안\s*됨|안됨)|회복\s*(?:없|되지\s*않)|변화\s*없|개선\s*(?:없|근거\s*없)|지속|악화|심화)/;
const NEG_CORE_SOURCE =
  '(?:미호전|(?:호전|회복|변화)\\s*(?:없(?:음|다|었(?:음|다)?)?|되지\\s*않(?:음|았(?:음|다)?)?|안\\s*됨|안됨)|개선\\s*(?:근거\\s*)?없(?:음|다|었(?:음|다)?)?|(?:지속|악화|심화)(?:됨|되(?:고\\s*있음|었음|었다)?|함|하(?:고\\s*있음|였음|였다)?|임|이다|중|상태)?)';
const NEG_LINK_SOURCE =
  '(?:(?:호전|회복)\\s*(?:되지\\s*않고|않고)|(?:지속|악화|심화)(?:되어|되고))';
const DECHALLENGE_CONFIRMED_NEG_RE = new RegExp(
  `^(?:(?:호전\\s*없이|계속|여전히|전혀|아직|별다른|특별한)\\s+)*(?:${NEG_LINK_SOURCE}\\s+)?${NEG_CORE_SOURCE}\\s*\\.?$`,
);
const TAIL_WITH_PAREN_RE = /^([^()]+?)\s*\(([^()]+)\)\s*\.?$/;

function isConfirmedNegTail(tail: string): boolean {
  const paren = tail.match(TAIL_WITH_PAREN_RE);
  if (paren) {
    return DECHALLENGE_CONFIRMED_NEG_RE.test(paren[1].trim()) && DECHALLENGE_CONFIRMED_NEG_RE.test(paren[2].trim());
  }
  return DECHALLENGE_CONFIRMED_NEG_RE.test(tail);
}
const CAUSALITY_SUSPICION_RE =
  /(?:약물\s*)?(?:이상\s*반응|이상\s*사례|부작용|인과\s*관계|관련)(?:으로|로|이|가)?\s*의심\S*/g;
const DECHALLENGE_POS_NEGATED_RE =
  /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)\s*(?:없|않|못|되지\s*않|안\s*됨|안됨|기록\s*없|언급\s*없)/;
const DECHALLENGE_HEDGED_RE =
  /(?:추정|추측|가능성|사료|생각|의심|여겨|불확실|불분명|미상|불명|모름|미확인|확인되지|기록\s*없|언급\s*없|여부)/;
const DECHALLENGE_TRANSIENT_RE = /일시(?:적)?/;
const PREDICATE_ANCHOR_RE =
  /(?<!미|비|불)(?:호전|회복|소실|완화|정상화|감소)|미호전|미회복|변화\s*없|개선|지속|악화|심화|경과|여부/;
const DURATION_PREFIX_RE =
  /^(?:(?:(?:\d+(?:\.\d+)?\s*(?:초|분|시간|일|주|개월)|수일|며칠|수시간)\s*(?:후|뒤|만에|경|내|이내)?|다음\s*날|이튿날|당일)(?:에|부터|경)?|(?:추가\s*)?(?:처치|치료|투약|투여)\s*없이)\s*/;
const ALL_SUBJECT_RE = /^(?:모두|전부|다)(?:가|는|도)?$/;
const GENERIC_SUBJECT_RE =
  /^(?:(?:환자|증상|이상\s*반응|이상\s*사례|임상(?:적|\s*증상)?|상태|횟수|빈도|정도|강도|범위|크기|수치|전반적(?:으로)?|점차|서서히|즉시|바로|일시(?:적(?:으로)?)?|완전(?:히)?|전혀|별다른|특별한|추가|이후|계속|여전히|다시|해당|동일)(?:은|는|이|가|도|에|의|로|으로|에서)?\s*)*$/;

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

/** 복수 약물 사례에서 중단/감량 절의 주체를 현재 대상 약물과 타 약물로 구분하기 위한 범위. */
export interface DechallengeDrugScope {
  targetDrug?: string;
  otherDrugs?: readonly string[];
  allowGenericDrug?: boolean;
}

export function buildDechallengeDrugScope(
  suspectRows: readonly { drug: string; action: string }[],
  concomRows: readonly { drug: string }[],
  detail: string,
  targetDrug: string | undefined,
  isPlaceholder: (value: string) => boolean,
  hasStoppedFor: (action: string | undefined, text: string) => boolean,
): DechallengeDrugScope {
  const realSuspects = suspectRows.filter((row) => !isPlaceholder(row.drug));
  const stoppedCount = new Set(
    realSuspects
      .filter((row) => hasStoppedFor(row.action, detail))
      .map((row) => row.drug.trim().toLowerCase()),
  ).size;
  const targetKey = (targetDrug || '').trim().toLowerCase();
  const otherDrugs = Array.from(
    new Set(
      [...realSuspects.map((r) => r.drug), ...concomRows.map((r) => r.drug)]
        .map((d) => d.trim())
        .filter((d) => d && !isPlaceholder(d) && (!targetKey || d.toLowerCase() !== targetKey)),
    ),
  );
  return { targetDrug, otherDrugs, allowGenericDrug: stoppedCount <= 1 };
}

export function aggregateDechallengeStates(states: readonly (boolean | null)[]): boolean | null {
  if (states.some((state) => state === true)) return true;
  if (states.length > 0 && states.every((state) => state === false)) return false;
  return null;
}

function classifyDrugClause(
  beforeStop: string,
  drugScope?: DechallengeDrugScope,
): 'match' | 'other' | 'ambiguous' {
  if (!drugScope) return 'match';
  const allowGeneric = drugScope.allowGenericDrug !== false;
  const hit = drugMentionedInClause(beforeStop, drugScope.targetDrug, drugScope.otherDrugs);
  if (hit === 'match') return 'match';
  if (hit === 'other') return 'other';
  return allowGeneric ? 'match' : 'ambiguous';
}

/** 이상반응 표의 결과 문자열을 호전/회복(true), 미회복/지속/악화(false), 미상/빈값(null)으로 해석한다. */
export function parseOutcomeState(outcome?: string): boolean | null {
  const o = (outcome || '').trim();
  if (!o || isKeptValue('outcome', o) || /^(?:모름|미상|불명|알\s*수\s*없음)$/i.test(o) || /미상|불명|확인\s*불가|알\s*수\s*없/.test(o)) {
    return null;
  }
  if (/(?:회복되지\s*않|미회복|호전\s*없|호전되지\s*않|지속|악화)/.test(o)) return false;
  if (/(?:회복됨|회복중|호전)/.test(o)) return true;
  return null;
}

/**
 * 감량·중단 근거를 처치 유형별로 분리한 3상태 결과.
 * - `anyDechallengeImproved`: 한국형 2번("감량 또는 중단") 및 WHO-UMC 감량/중단 근거
 * - `discontinuationImproved`: Naranjo 3번("중단/길항제") 근거 (감량 단독 호전은 null)
 * - `doseReductionImproved`: Naranjo 8번("용량 변화") 근거
 */
export interface DechallengeEvidence {
  anyDechallengeImproved: boolean | null;
  discontinuationImproved: boolean | null;
  doseReductionImproved: boolean | null;
}

const EMPTY_DECHALLENGE_EVIDENCE: DechallengeEvidence = {
  anyDechallengeImproved: null,
  discontinuationImproved: null,
  doseReductionImproved: null,
};

interface ChannelState {
  improved: boolean;
  notImproved: boolean;
  notImprovedIndex: number;
  hedged: boolean;
}

interface DechallengeSegment {
  text: string;
  /** 세그먼트 바로 뒤가 빈 줄·마침표·세미콜론이 아닌 단일 개행인지 표시한다. */
  softBreakAfter: boolean;
}

function splitDechallengeSegments(detailText: string): DechallengeSegment[] {
  if (!detailText) return [];
  const rawClauses: DechallengeSegment[] = [];
  const globalClause = new RegExp(CLAUSE_SPLIT_RE.source, CLAUSE_SPLIT_RE.flags.includes('g') ? CLAUSE_SPLIT_RE.flags : `${CLAUSE_SPLIT_RE.flags}g`);
  let cursor = 0;
  for (const match of detailText.matchAll(globalClause)) {
    const idx = match.index ?? 0;
    const sep = match[0];
    const part = detailText.slice(cursor, idx).trim();
    const isSingleNewline = sep === '\n' || sep === '\r\n' || sep === '\r';
    if (part) {
      rawClauses.push({ text: part, softBreakAfter: isSingleNewline });
    } else if (rawClauses.length > 0) {
      // 공백만 있는 빈 줄이 지나가면 직전 세그먼트의 소프트 개행을 끊는다.
      rawClauses[rawClauses.length - 1].softBreakAfter = false;
    }
    cursor = idx + sep.length;
  }
  const tail = detailText.slice(cursor).trim();
  if (tail) rawClauses.push({ text: tail, softBreakAfter: false });

  const out: DechallengeSegment[] = [];
  for (const clause of rawClauses) {
    const parts = clause.text.split(CONTRAST_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    parts.forEach((text, i) => {
      out.push({ text, softBreakAfter: i === parts.length - 1 ? clause.softBreakAfter : false });
    });
  }
  return out;
}

function finalizeChannel(
  ch: ChannelState,
  segments: readonly DechallengeSegment[],
  evaluateClause: (predicate: string, beforeStop: string) => {
    subjectKind: 'match' | 'ambiguous_generic' | 'other';
    hedged: boolean;
    transient: boolean;
    hasNeg: boolean;
    hasPos: boolean;
    confirmedNeg: boolean;
  } | null,
  outcomeState: boolean | null,
): boolean | null {
  if (ch.notImproved && ch.notImprovedIndex >= 0) {
    const hasLaterConflict = segments.slice(ch.notImprovedIndex + 1).some((later) => {
      // 명시된 중단·감량 절은 해당 채널에서 이미 집계한다.
      if (DECHALLENGE_STOP_RE.test(later.text)) return false;
      const ev = evaluateClause(later.text, '');
      return Boolean(ev && ev.subjectKind === 'match' && !ev.hedged && !ev.transient && ev.hasPos && !ev.hasNeg);
    });
    if (hasLaterConflict) return null;
  }
  if (ch.improved && ch.notImproved) return null;
  if (ch.hedged) return null;
  if (ch.improved) return true;
  if (ch.notImproved) return outcomeState === true ? null : false;
  return null;
}

/**
 * 중단·감량 절을 유형별로 분리해 한국형 2번(`anyDechallengeImproved`),
 * Naranjo 3번(`discontinuationImproved`), Naranjo 8번(`doseReductionImproved`) 근거를 독립 계산한다.
 * 표의 최종 결과(`outcome`)만으로는 호전을 확정하지 않고 충돌 확인에만 사용한다.
 */
export function deriveDechallengeEvidence(
  hasStopped: boolean,
  outcome?: string,
  detail?: string,
  targetTerm?: string,
  allowGenericSubject = true,
  drugScope?: DechallengeDrugScope,
  action?: string,
): DechallengeEvidence {
  if (!hasStopped) return { ...EMPTY_DECHALLENGE_EVIDENCE };
  const detailText = (detail || '').trim();
  const segments = splitDechallengeSegments(detailText);
  const maskTargetTerm = (text: string): string => {
    const term = (targetTerm || '').trim();
    if (!term) return text;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    return text.replace(new RegExp(escaped, 'gi'), (m) => ' '.repeat(m.length));
  };
  const evaluateClause = (predicate: string, beforeStop: string) => {
    const maskedPredicate = maskTargetTerm(predicate);
    const anchor = PREDICATE_ANCHOR_RE.exec(maskedPredicate);
    if (!anchor) return null;
    const afterSubject = predicate.slice(0, anchor.index).trim();
    let subjectKind = classifySubject(afterSubject, targetTerm, allowGenericSubject);
    if (
      subjectKind === 'ambiguous_generic'
      && targetTerm?.trim()
      && !afterSubject
      && beforeStop
      && /(?:은|는|이|가|도)$/.test(beforeStop)
      && clauseMentionsTerm(beforeStop, targetTerm)
    ) {
      subjectKind = 'match';
    }
    const hedged = DECHALLENGE_HEDGED_RE.test(maskedPredicate.replace(CAUSALITY_SUSPICION_RE, ' '));
    const transient = DECHALLENGE_TRANSIENT_RE.test(maskedPredicate);
    const hasNeg = DECHALLENGE_NEG_RE.test(maskedPredicate);
    const hasPos = DECHALLENGE_POS_RE.test(maskedPredicate) && !DECHALLENGE_POS_NEGATED_RE.test(maskedPredicate);
    const confirmedNeg = hasNeg && !hasPos && isConfirmedNegTail(maskedPredicate.slice(anchor.index).trim());
    return { subjectKind, hedged, transient, hasNeg, hasPos, confirmedNeg };
  };
  const disc: ChannelState = { improved: false, notImproved: false, notImprovedIndex: -1, hedged: false };
  const red: ChannelState = { improved: false, notImproved: false, notImprovedIndex: -1, hedged: false };
  const record = (ch: ChannelState, idx: number, ev: NonNullable<ReturnType<typeof evaluateClause>>) => {
    if (ev.hedged) {
      if (ev.hasPos || ev.hasNeg) ch.hedged = true;
    } else if (ev.hasPos && !ev.hasNeg) {
      if (!ev.transient) ch.improved = true;
    } else if (ev.confirmedNeg) {
      ch.notImproved = true;
      ch.notImprovedIndex = idx;
    } else if (ev.hasNeg) {
      ch.hedged = true;
    }
  };
  for (let i = 0; i < segments.length; i += 1) {
    const { text: segment, softBreakAfter } = segments[i];
    let combined = segment;
    let combinedEnd = i;
    let stopMatch = DECHALLENGE_STOP_RE.exec(combined);
    // '중단\n후 발진 호전'처럼 중단과 후 사이가 단일 개행으로만 끊긴 경우 다음 1줄만 확인한다.
    if (!stopMatch && softBreakAfter && i + 1 < segments.length) {
      const next = segments[i + 1].text;
      if (classifyDrugClause(next, drugScope) !== 'other') {
        const joined = `${segment} ${next}`;
        const joinedMatch = DECHALLENGE_STOP_RE.exec(joined);
        if (joinedMatch && joinedMatch.index < segment.length + 1 && joinedMatch.index + joinedMatch[0].length > segment.length) {
          combined = joined;
          combinedEnd = i + 1;
          stopMatch = joinedMatch;
        }
      }
    }
    if (!stopMatch) continue;
    const beforeStop = combined.slice(0, stopMatch.index).trim();
    if (classifyDrugClause(beforeStop, drugScope) !== 'match') continue;
    let predicate = combined.slice(stopMatch.index + stopMatch[0].length).trim();
    let lookahead = combinedEnd;
    // '중단 후\n발진 호전' · '중단 후 발진\n호전'처럼 단일 개행으로 이어진 1문장 연속부만 합친다.
    while (!PREDICATE_ANCHOR_RE.test(predicate) && segments[lookahead].softBreakAfter && lookahead + 1 < segments.length) {
      const next = segments[lookahead + 1].text;
      if (DECHALLENGE_STOP_RE.test(next) || classifyDrugClause(next, drugScope) === 'other') break;
      predicate = predicate ? `${predicate} ${next}` : next;
      lookahead += 1;
    }
    if (segments[lookahead].softBreakAfter && lookahead + 1 < segments.length) {
      const joined = predicate + ' ' + segments[lookahead + 1].text;
      if (evaluateClause(joined, beforeStop)?.confirmedNeg) {
        predicate = joined;
        lookahead += 1;
      }
    }
    const ev = evaluateClause(predicate, beforeStop);
    if (!ev || ev.subjectKind === 'other' || ev.subjectKind === 'ambiguous_generic') continue;
    const isReduction = stopMatch[1] === '감량';
    record(isReduction ? red : disc, lookahead, ev);
  }
  const outcomeState = parseOutcomeState(outcome);
  const discState = (action || '').trim() === '용량감소'
    ? null
    : finalizeChannel(disc, segments, evaluateClause, outcomeState);
  const redState = finalizeChannel(red, segments, evaluateClause, outcomeState);
  // 완전 중단 결과가 확정되면 그 결과를 우선하되, 감량 호전과 완전 중단 미호전 충돌은 보류한다.
  // 동일 유형 내 미상/충돌은 그 채널만 보류하고, 유효한 다른 처치 유형(예: 감량 후 호전)은 보존한다.
  const anyState = discState === true
    ? true
    : discState === false
      ? (red.improved || red.hedged ? null : false)
      : redState === true
        ? true
        : redState === false
          ? (disc.hedged || (disc.improved && disc.notImproved) ? null : false)
          : null;
  return {
    anyDechallengeImproved: anyState,
    discontinuationImproved: discState,
    doseReductionImproved: redState === true ? true : null,
  };
}

/**
 * 중단/감량 후 호전 여부(한국형 2번 기준) 3상태를 반환한다.
 * `deriveDechallengeEvidence`의 `anyDechallengeImproved`를 재사용한다.
 */
export function deriveDechallengeImproved(
  hasStopped: boolean,
  outcome?: string,
  detail?: string,
  targetTerm?: string,
  allowGenericSubject = true,
  drugScope?: DechallengeDrugScope,
): boolean | null {
  return deriveDechallengeEvidence(hasStopped, outcome, detail, targetTerm, allowGenericSubject, drugScope)
    .anyDechallengeImproved;
}
