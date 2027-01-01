import type { AdrCase } from '../types/adr';
import type { ClinicalFactsPayload, TemporalEvidenceState } from '../services/tauri/clinical';
import { isPlaceholderText } from './adrUpdate';
import { CLAUSE_SPLIT_RE } from './evalContext';
import {
  clauseMentionsTerm,
  hasSevereLabForTerm,
  inferObjectiveCtcaeFromCase,
} from './severityInference';
import {
  combineDateAndClock,
  compareTemporalValues,
  dayKeyOf,
  extractTimeNoteDates,
  hasClockToken,
  hasPriorExposureOrAggravationOrConflict,
  hasRelevantClockToken,
  hasSameDayNarrativeClockOrder,
  sharedDayOf,
  type SameDayPairContext,
} from './temporalCompare';
import { comparePartialDates, isDatePlaceholderValue } from '../utils/dateValidation';
import { isLinkOnlyLiteratureItem } from '../utils/drugQuery';
import {
  aggregateDechallengeStates,
  buildDechallengeDrugScope as buildScopeFromRows,
  CONTRAST_SPLIT_RE,
  deriveDechallengeEvidence,
  type DechallengeDrugScope,
} from './dechallengeFacts';
import { drugMentionedInClause } from '../utils/drugNameMatch';
import { isKeptValue, saeKind, seriousText } from '../utils/kaersValues';

export { deriveDechallengeImproved } from './dechallengeFacts';

/** 표에 투여중지 또는 용량감소가 명시되어 있는지 확인한다. */
export function isExplicitStopAction(action?: string): boolean {
  const clean = (action || '').trim();
  return clean === '투여중지' || clean === '용량감소';
}

function isExplicitNonStopAction(action?: string): boolean {
  const clean = (action || '').trim();
  return clean === '용량변경없음' || clean === '용량증가' || clean === '해당사항 없음';
}

function isExplicitUnknownAction(action?: string): boolean {
  const clean = (action || '').trim();
  return clean === '알 수 없음' || clean === '모름';
}

/** 본원 처방·투약 기록 없이 환자 진술만 있는 사례인지 확인한다. */
export function hasNoLocalTreatmentRecord(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  if (/(?:본원|병원|원내)[^.\n]{0,24}(?:처방|투약|기록|이력)[^.\n]{0,12}(?:없|미확인|확인되지|확인할\s*수\s*없)/.test(text)) {
    return true;
  }
  const hasLocalRecord =
    /(?:본원|병원|원내)[^.\n]{0,24}(?:처방|투약|투여|기록|이력)[^.\n]{0,16}(?:확인|시행|투약됨|투여됨|처방됨|있음|내역)/.test(text);
  if (hasLocalRecord) return false;
  return (
    /(?:환자|보호자)[^.\n]{0,12}(?:진술|말씀|구두)[^.\n]{0,20}(?:과거력|복용|발생)/.test(text) ||
    /과거\s*타병원[^.\n]{0,30}(?:복용|투여)[^.\n]{0,20}진술/.test(text)
  );
}

/** 회복·해소가 본문에 명시되어 있는지 확인한다(중단 여부와 무관). */
export function hasExplicitRecoveryEvidence(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  const recoveryKeyword = /호전|회복|해소|소실|완화|정상화|subsided|resolved|improved|normalized/i;
  const negativeContext =
    /미회복|미호전|회복되지|호전되지|해소되지|소실되지|완화되지|정상화되지|호전\s*없|회복\s*없|해소\s*없|(?:호전|회복|해소|소실|완화|정상화)\s*(?:안\s*됨|안됨|못\s*함|못함|없음|않음|되지\s*않)|여부|미상|불명|부족|미확인|확인되지|\d+\s*년\s*전|과거력|기왕력|오래전|not\s+resolved|not\s+improved|no\s+improvement|no\s+recovery|unresolved/i;
  return text
    .split(/[\n\r,;，。；]+|\.(?!\d)/)
    .map((clause) => clause.replace(/회복실/g, '').trim())
    .filter(Boolean)
    .some((clause) => recoveryKeyword.test(clause) && !negativeContext.test(clause));
}

const TEMPORAL_NARRATIVE_RE =
  /(?:투여|투약|복용|주입|주사|사용|접종|처방|추가|개시|시작|변경|전환)(?:받은|한|된)?\s*(?:직후|후|뒤|중|이내|이후|개시(?:\s*\d+[^.\n]{0,16})?후|종료(?:\s*\d+[^.\n]{0,16})?후|다음\s*날|이튿날|당일|\d+(?:\.\d+)?\s*(?:초|분|시간|일|주|개월)\s*(?:후|뒤|만에|경|이내)|수일\s*(?:후|뒤|내|이내))|(?:after\s+(?:taking|infusion|dose|administration|starting))/i;

const TEMPORAL_UNCERTAIN_CLAUSE_RE =
  /(?:선후\s*관계|시간(?:적)?\s*(?:선후)?\s*관계)[^.\n]{0,16}(?:불명|미상|미확인|확인되지\s*않|확정되지\s*않|불일치|모름)|(?:투여|투약|복용|발현)\s*시점[^.\n]{0,16}(?:불명|미상|미확인|불일치)/;

function hasPlausibleTemporalNarrative(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => !TEMPORAL_UNCERTAIN_CLAUSE_RE.test(clause) && TEMPORAL_NARRATIVE_RE.test(clause));
}

const EXCLUSION_NOT_RULED_OUT_RE =
  /배제\s*(?:어려|불가|못)|배제할\s*수\s*없|배제되지\s*않|감별\s*필요|배제(?:를)?\s*위해|배제\s*목적|(?:언급|기록|기재|기술|정보|평가|자료)\s*(?:없|미기재|미상|부족)|확인하지\s*못|확인되지\s*않|확인\s*불가|확인\s*안\s*됨|미확인|미상|불명|모름|알\s*수\s*없|단정\s*(?:어려|불가)|확실하지\s*않|확정되지\s*않|여부|(?:검사|배양|배양검사|확인)\s*(?:예정|계획|진행|대기|중|시행(?!\s*결과[^.\n]{0,16}(?:음성|정상|배제|제외))|필요(?!\s*없))|\br\/o\b/i;

const BENIGN_DISCHARGE_CLAUSE_RE =
  /(?:호전|회복|완화|정상화|소실|안정)\s*(?:되어|되고|후)?\s*퇴원|무사히\s*퇴원|정상\s*퇴원|퇴원\s*(?:함|했다|하였다|됨|예정)$/;

export function cleanDateValue(value?: string): string {
  const trimmed = (value || '').trim();
  return !trimmed || isDatePlaceholderValue(trimmed) ? '' : trimmed;
}

export const STOP_ACTION_TOKEN_RE = /(중단|중지|감량)/g;

const STOP_NEGATED_TAIL_RE =
  /^\s*(?:(?:이나|나|또는|및|,)\s*(?:중단|중지|감량)\s*)*(?:[을를은는이가도]\s*)?(?:(?:아직|더\s*이상|따로|별도로|임의로)\s*)?(?:(?:필요|불필요)(?:하지\s*않|치\s*않|없|함|하다)?|(?:시행|진행|고려|결정|계획)(?:하지\s*않|하지\s*못|안\s*(?:함|했|됨)|되지\s*않|않|없|예정|보류|취소)|하지\s*않|하지\s*못|않고|않았|않음|없이|안\s*(?:함|하고|했)|불가|하지\s*마)/;

function detailIndicatesStop(detail: string): boolean {
  return (detail || '')
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) =>
      [...clause.matchAll(STOP_ACTION_TOKEN_RE)]
        .some((match) => !STOP_NEGATED_TAIL_RE.test(clause.slice((match.index ?? 0) + match[0].length))),
    );
}

export function deriveHasStopped(action: string | undefined, detail: string): boolean {
  return (
    isExplicitStopAction(action) ||
    (!isExplicitNonStopAction(action) &&
      !isExplicitUnknownAction(action) &&
      !isKeptValue('action', action) &&
      detailIndicatesStop(detail))
  );
}

export function deriveRechallengeRecurred(rechallenge?: string): boolean | null {
  if (rechallenge === '재투여함 - 이상사례 재발') return true;
  if (rechallenge === '재투여함 - 재발 안됨') return false;
  return null;
}

export interface TemporalEvidenceResult {
  temporalOk: boolean | null;
  temporalState: TemporalEvidenceState;
}

export interface TableDateEvaluation {
  hasValidAfterOrSame: boolean;
  hasDiffDayInvalidBefore: boolean;
  hasSameDayInvalidBefore: boolean;
  hasSameDayOverlap: boolean;
  unclockedSameDays: Set<string>;
}

/** 표의 실제 투약·발현 날짜/시각 쌍만 비교해 선후관계 신호를 모은다. */
export function evaluateTableDates(
  suspectDates: readonly string[],
  adrDates: readonly string[],
): TableDateEvaluation {
  let hasValidAfterOrSame = false;
  let hasDiffDayInvalidBefore = false;
  let hasSameDayInvalidBefore = false;
  let hasSameDayOverlap = false;
  const unclockedSameDays = new Set<string>();
  for (const sDate of suspectDates) {
    for (const aDate of adrDates) {
      const { cmp, sameDayClock } = compareTemporalValues(sDate, aDate);
      if (cmp === null) {
        const day = sharedDayOf(sDate, aDate);
        if (day) {
          hasSameDayOverlap = true;
          if (!hasClockToken(sDate) && !hasClockToken(aDate)) unclockedSameDays.add(day);
        }
        continue;
      }
      if (cmp < 0) hasValidAfterOrSame = true;
      else if (sameDayClock) hasSameDayInvalidBefore = true;
      else hasDiffDayInvalidBefore = true;
    }
  }
  return {
    hasValidAfterOrSame,
    hasDiffDayInvalidBefore,
    hasSameDayInvalidBefore,
    hasSameDayOverlap,
    unclockedSameDays,
  };
}

/**
 * 시간적 선후관계와 회복 결과(outcome)를 독립 변수로 분리한다.
 * `missing_supplementable`은 추가 차트·질의로 보완 가능한 공백(Conditional),
 * `missing_unverifiable`은 타원 전언·기록 부재로 보완 불가(Unassessable)다.
 */
export function deriveTemporalEvidence(
  suspectDates: string[],
  adrDates: string[],
  detail: string,
  hearsayOnly: boolean,
  observationDates: string[] = [],
  pairContext?: SameDayPairContext,
): TemporalEvidenceResult {
  if (hearsayOnly) return { temporalOk: null, temporalState: 'missing_unverifiable' };
  const {
    hasValidAfterOrSame,
    hasDiffDayInvalidBefore,
    hasSameDayInvalidBefore,
    hasSameDayOverlap,
    unclockedSameDays,
  } = evaluateTableDates(suspectDates, adrDates);
  if (hasValidAfterOrSame) return { temporalOk: true, temporalState: 'plausible_dated' };
  if (hasDiffDayInvalidBefore) return { temporalOk: false, temporalState: 'contradictory' };
  if (hasSameDayInvalidBefore) {
    return hasPriorExposureOrAggravationOrConflict(detail, pairContext)
      ? { temporalOk: null, temporalState: 'missing_supplementable' }
      : { temporalOk: false, temporalState: 'contradictory' };
  }
  if (hasSameDayOverlap) {
    if (hasPriorExposureOrAggravationOrConflict(detail, pairContext)) {
      return { temporalOk: null, temporalState: 'missing_supplementable' };
    }
    const narrativeOrdered = [...unclockedSameDays].some((day) =>
      hasSameDayNarrativeClockOrder(detail, day, pairContext))
      || (unclockedSameDays.size > 0 && !pairContext?.structuredClockBlocked
        && !hasRelevantClockToken(detail) && hasPlausibleTemporalNarrative(detail));
    return narrativeOrdered
      ? { temporalOk: true, temporalState: 'plausible_narrative' }
      : { temporalOk: null, temporalState: 'missing_supplementable' };
  }
  if (suspectDates.length > 0 && adrDates.length === 0 && observationDates.length > 0) {
    let obsAfterOtherDay = false;
    let obsBeforeOrSameDay = false;
    for (const sDate of suspectDates) {
      for (const oDate of observationDates) {
        const dayS = dayKeyOf(sDate);
        const dayO = dayKeyOf(oDate);
        // 같은 날 관찰 메모는 시각 방향과 무관하게 보류하고, 다른 날 명백히 이후 관찰만 서술 근거로 인정한다.
        if (dayS && dayO && dayS === dayO) {
          obsBeforeOrSameDay = true;
          continue;
        }
        const cmp = comparePartialDates(sDate, oDate);
        if (cmp === null) continue;
        if (cmp < 0) obsAfterOtherDay = true;
        else obsBeforeOrSameDay = true;
      }
    }
    if (obsAfterOtherDay) return { temporalOk: true, temporalState: 'plausible_narrative' };
    if (obsBeforeOrSameDay) return { temporalOk: null, temporalState: 'missing_supplementable' };
  }
  if (hasPlausibleTemporalNarrative(detail)) {
    return { temporalOk: true, temporalState: 'plausible_narrative' };
  }
  const text = (detail || '').trim();
  if (suspectDates.length > 0 && adrDates.length === 0) {
    if (text && /(?:외래|추적|내원|경과|호소|확인|발생|발현|증상|투여\s*후|복용\s*후)/.test(text)) {
      return { temporalOk: null, temporalState: 'plausible_window_only' };
    }
    return { temporalOk: null, temporalState: 'missing_supplementable' };
  }
  if (suspectDates.length > 0 || adrDates.length > 0) {
    return { temporalOk: null, temporalState: 'missing_supplementable' };
  }
  if (text) return { temporalOk: null, temporalState: 'missing_supplementable' };
  return { temporalOk: null, temporalState: 'missing_unverifiable' };
}

const CONCOM_EXCLUDE_RE =
  /단독\s*(?:투여|복용)|(?:병용\s*약물?|병용\s*의약품|타\s*약물?|다른\s*약물?)[^.\n]{0,28}(?:없음|없다|없었|배제|제외|아님|가능성\s*(?:낮|적|없)|설명\s*(?:불가|어려|되지\s*않)|무관)|(?:대체\s*원인|다른\s*원인|타\s*원인)[^.\n]{0,24}(?:없음|없다|없었|배제|제외)/;
const CONCOM_IMPLY_RE =
  /(?:병용\s*약물?|타\s*약물?|동시\s*투여\s*약물?)[^.\n]{0,24}(?:원인(?:으로|임|이다|일\s*수|가능)|가능성\s*(?:있|높|공존|배제\s*어려)|유발|설명\s*가능)/;

const NON_DRUG_EXCLUDE_RE =
  /(?:기저\s*질환|비약물\s*요인|수반\s*질환|감염|질병|대체\s*원인|다른\s*원인|타\s*원인)[^.\n]{0,28}(?:없음|없다|없었|배제|제외|아님|가능성\s*(?:낮|적|없)|설명\s*(?:불가|어려|되지\s*않)|무관|음성)/;
const NON_DRUG_IMPLY_RE =
  /(?:기저\s*질환|비약물\s*요인|수반\s*질환|동반\s*감염|패혈증|감염\s*증)[^.\n]{0,24}(?:악화|진행|원인(?:으로|임|이다|일\s*수|가능)|가능성\s*(?:있|높|배제\s*어려)|설명\s*가능)/;

const NON_PERFORMED_EXAM_RE =
  /(?:미시행|시행\s*(?:안|하지\s*않|전|예정|계획|고려|필요|권고|보류|취소|거부)|검사\s*(?:예정|계획|고려|필요|권고|보류|취소|거부|없|미시행|생략)|촬영\s*(?:예정|계획|고려|필요|안|미시행|생략)|측정\s*(?:안|하지\s*않|예정|필요|미시행)|(?:예정|계획|생략|불필요|거부|취소)(?:\s*(?:임|이다|됨|함))?$|not\s+(?:performed|done|obtained|checked)|(?:planned|scheduled)\b)/i;

export function selectPairScopedDetail(
  c: AdrCase,
  adrTerm?: string,
  suspectDrug?: string,
): string {
  const detail = (c.detail || '').trim();
  if (!detail || !adrTerm) return detail;
  const activeAdrs = c.adrRows.filter((row) => !isPlaceholderText(row.term));
  const activeSuspects = c.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  if (activeAdrs.length <= 1 && activeSuspects.length <= 1) return detail;

  const otherAdrTerms = activeAdrs.filter((row) => row.term.trim() !== adrTerm.trim()).map((row) => row.term);
  const otherDrugs = [...activeSuspects, ...c.concomRows]
    .filter((row) => !isPlaceholderText(row.drug) && row.drug.trim() !== (suspectDrug || '').trim())
    .map((row) => row.drug);
  if (otherAdrTerms.length === 0 && otherDrugs.length === 0) return detail;

  const gClause = new RegExp(CLAUSE_SPLIT_RE.source, CLAUSE_SPLIT_RE.flags.includes('g') ? CLAUSE_SPLIT_RE.flags : `${CLAUSE_SPLIT_RE.flags}g`);
  const kept: string[] = [];
  let droppedSinceLast = false;
  let cursor = 0;
  const pushKept = (part: string, sep: string) => {
    const trimmed = part.trim();
    if (!trimmed) {
      if (sep.includes('\n') && kept[kept.length - 1]?.endsWith('\n')) droppedSinceLast = true;
      return;
    }
    const mentionsCurrentAdr = clauseMentionsTerm(trimmed, adrTerm);
    const mentionsOtherAdr = otherAdrTerms.some((term) => clauseMentionsTerm(trimmed, term));
    const drugHit = drugMentionedInClause(trimmed, suspectDrug, otherDrugs);
    const keep = mentionsCurrentAdr || drugHit === 'match' || (!mentionsOtherAdr && drugHit !== 'other');
    if (!keep) {
      droppedSinceLast = true;
      return;
    }
    if (droppedSinceLast && kept.length > 0 && !kept[kept.length - 1].endsWith('\n\n')) {
      // 삭제된 행 너머의 앞뒤 줄이 단일 개행으로 이어지지 않도록 하드 단락 경계를 둔다.
      kept[kept.length - 1] = kept[kept.length - 1].trimEnd() + '\n\n';
    }
    droppedSinceLast = false;
    kept.push(trimmed + (sep === '.' ? '. ' : sep));
  };
  for (const m of detail.matchAll(gClause)) {
    pushKept(detail.slice(cursor, m.index ?? 0), m[0]);
    cursor = (m.index ?? 0) + m[0].length;
  }
  pushKept(detail.slice(cursor), '');
  return kept.join('').trim();
}

function matchTriStateCause(detail: string, excludeRe: RegExp, implyRe: RegExp): boolean | null {
  const segments = detail
    .split(CLAUSE_SPLIT_RE)
    .flatMap((clause) => clause.split(CONTRAST_SPLIT_RE))
    .map((segment) => segment.trim())
    .filter(Boolean);
  let excluded = false;
  for (const segment of segments) {
    const matchedExclude = excludeRe.test(segment);
    const notRuledOut = EXCLUSION_NOT_RULED_OUT_RE.test(segment);
    if (matchedExclude) {
      if (!notRuledOut) excluded = true;
      continue;
    }
    if (implyRe.test(segment)) {
      return true;
    }
  }
  return excluded ? false : null;
}

function deriveConcomCanExplain(
  c: AdrCase,
  hearsayOnly: boolean,
  adrTerm?: string,
  suspectDrug?: string,
): boolean | null {
  if (hearsayOnly) return null;
  const scopedDetail = selectPairScopedDetail(c, adrTerm, suspectDrug);
  return matchTriStateCause(scopedDetail, CONCOM_EXCLUDE_RE, CONCOM_IMPLY_RE);
}

function deriveNonDrugExplain(
  c: AdrCase,
  hearsayOnly: boolean,
  adrTerm?: string,
  suspectDrug?: string,
): boolean | null {
  if (hearsayOnly) return null;
  const scopedDetail = selectPairScopedDetail(c, adrTerm, suspectDrug);
  return matchTriStateCause(scopedDetail, NON_DRUG_EXCLUDE_RE, NON_DRUG_IMPLY_RE);
}

/** 이 이상반응을 가리키는 절이나 그 행에 적힌 기록에 검사·측정값이 있는지 본다. 무관한 혈압·심전도는 근거로 쓰지 않는다. */
function hasObjectiveClinicalEvidence(c: AdrCase, hearsayOnly: boolean): boolean {
  if (hearsayOnly) return false;
  if (inferObjectiveCtcaeFromCase(c) !== null) return true;
  const clausesIn = (text: string) => text.split(/[\n\r,;，。；]+|\.(?!\d)/).map((part) => part.trim()).filter(Boolean);
  const rows = c.adrRows.filter((row) => !isPlaceholderText(row.term));
  const subclauses = [
    ...clausesIn(c.detail || '').filter((clause) => rows.some((row) => clauseMentionsTerm(clause, row.term))),
    ...rows.flatMap((row) => clausesIn(`${row.timeNote || ''} ${row.action || ''}`)),
  ];
  return subclauses.some((subclause) => {
    if (NON_PERFORMED_EXAM_RE.test(subclause)) return false;
    const hasVitalMeasurement =
      /(?:\b(?:BP|HR|PR|RR|BT|SpO2)\b|혈압|체온|맥박|심박수|산소포화도|호흡수)\s*[:=]?\s*\d+(?:\.\d+)?(?:\s*\/\s*\d+)?/i.test(
        subclause,
      ) ||
      /\b\d{2,3}\s*\/\s*\d{2,3}\s*(?:mmHg)\b/i.test(subclause) ||
      /(?:3[5-9](?:\.\d+)?|4[0-2](?:\.\d+)?)\s*(?:℃|°C)/.test(subclause);
    const hasLabOrBiomarker =
      /(?:\b(?:ANC|WBC|PLT|Hb|Hgb|AST|ALT|ALP|GGT|CK|CPK|INR|PT|aPTT|CRP|ESR|SCr|eGFR|IgE)\b|크레아티닌|creatinine|빌리루빈|bilirubin|트립타제|tryptase|트로포닌|troponin|혈당|혈중\s*농도)\s*(?:수치)?\s*[:=]?\s*(?:[<≤>≥]?\s*\d+(?:[.,]\d+)?|상승|증가|감소|저하|양성)/i.test(
        subclause,
      ) ||
      /(?:독소\s*검사|배양\s*검사?|피부\s*반응\s*검사|유발\s*검사|항체\s*검사|패치\s*테스트|\bPCR\b)\s*[:=]?\s*(?:상\s*)?(?:양성|\(\+\)|positive)/i.test(
        subclause,
      );
    const hasDiagnosticExam =
      /(?:\b(?:ECG|EKG|CT|MRI|X-?ray)\b|심전도|흉부\s*(?:X선|촬영|방사선)|초음파|내시경|조직\s*검사|생검|신체\s*검진|진찰\s*상)(?![^\n]{0,16}(?:미시행|예정|계획|생략|보류|취소|거부|안\s*함|하지\s*않))/i.test(
        subclause,
      );
    return hasVitalMeasurement || hasLabOrBiomarker || hasDiagnosticExam;
  });
}

function normalizeDrugLabel(value?: string): string {
  return (value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|units?|%)\b/gi, ' ')
    .replace(/\b(?:tab|tabs|cap|caps|inj|syr|iv|po|sc|im|er|sr|xr|cr|dr|la|forte|semi|jr)\b/gi, ' ')
    .replace(/(?:정|주사|주|캡슐|시럽|연고|패치|서방정?)(?=\s|$)/g, ' ')
    .replace(/[^0-9a-z가-힣]+/g, ' ')
    .trim();
}

function drugLabelMatches(a?: string, b?: string): boolean {
  const left = normalizeDrugLabel(a);
  const right = normalizeDrugLabel(b);
  return Boolean(left && right && left === right);
}

/** 이 약의 문헌 본문을 실제로 가져왔는지 본다. 링크만 연결된 항목은 읽은 내용이 없으므로 근거로 세지 않는다. */
function labelStatusFor(c: AdrCase, drugs: readonly (string | undefined)[]): 'labeled' | 'unknown' {
  const read = c.evidence.filter((item) => !isLinkOnlyLiteratureItem(item) && Boolean((item.quote ?? '').trim()));
  return read.some((item) => drugs.some((drug) => drugLabelMatches(item.drug, drug))) ? 'labeled' : 'unknown';
}

function hasDelayedAfterStop(detail: string): boolean {
  const clauses = (detail || '')
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean);
  return clauses.some((clause) => {
    if (
      /지연\s*(?:발현|반응|호전|회복|성)|수일\s*(?:후|뒤|간|이상|동안|이내)|며칠\s*(?:후|뒤|간|이상|동안)|(?:중단|종료|투여)\s*(?:후|뒤)[^.\n]{0,16}(?:지연|수일|며칠)/.test(
        clause,
      )
    ) {
      return true;
    }
    if (BENIGN_DISCHARGE_CLAUSE_RE.test(clause)) return false;
    return /퇴원\s*(?:후|뒤|이후)[^.\n]{0,20}(?:발생|발현|악화|지속|재발|내원|응급|재입원)/.test(clause);
  });
}

export function buildDechallengeDrugScope(
  c: AdrCase,
  targetDrug?: string,
  detail?: string,
): DechallengeDrugScope {
  return buildScopeFromRows(c.suspectRows, c.concomRows, detail ?? c.detail, targetDrug, isPlaceholderText, deriveHasStopped);
}

/** Derives ClinicalFactsPayload from an AdrCase for quantitative causality evaluation. */
export function deriveClinicalFacts(c: AdrCase): ClinicalFactsPayload | null {
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const realAdrs = c.adrRows.filter((a) => !isPlaceholderText(a.term));
  if (realSuspects.length === 0 && realAdrs.length === 0) {
    return null;
  }
  const firstSuspect = realSuspects[0] || c.suspectRows[0];
  const hasStopped = deriveHasStopped(firstSuspect?.action, c.detail);
  const allowGenericSubject = new Set(realAdrs.map((a) => a.term.trim().toLowerCase())).size <= 1;
  const drugScope = buildDechallengeDrugScope(c, firstSuspect?.drug, c.detail);
  const dechallengeResults = realAdrs.length === 0
    ? [deriveDechallengeEvidence(hasStopped, '', c.detail, undefined, true, drugScope, firstSuspect?.action)]
    : realAdrs.map((a) =>
        deriveDechallengeEvidence(hasStopped, a.outcome, c.detail, a.term, allowGenericSubject, drugScope, firstSuspect?.action),
      );
  const dechallengeImproved = aggregateDechallengeStates(dechallengeResults.map((r) => r.anyDechallengeImproved));
  const discontinuationImproved = aggregateDechallengeStates(dechallengeResults.map((r) => r.discontinuationImproved));
  const doseDependent = dechallengeResults.some((r) => r.doseReductionImproved === true) ? true : null;
  const rechallengeRecurred = deriveRechallengeRecurred(firstSuspect?.rechallenge);
  const saeFlags = c.adrRows.map((a) => a.sae.trim()).filter(Boolean);
  const saeHosp = saeFlags.some((s) => /입원/.test(seriousText(s)));
  const saeMedImp =
    saeFlags.some((s) => saeKind(s) === 'serious') ||
    realAdrs.some((row) => hasSevereLabForTerm(c.detail, row.term));
  const suspectDates = realSuspects
    .map((s) => combineDateAndClock(cleanDateValue(s.startDate), s.startTime, 'admin'))
    .filter(Boolean);
  const adrDates = realAdrs
    .map((a) => combineDateAndClock(cleanDateValue(a.startDate), (a as { startTime?: string }).startTime || a.timeNote, 'onset'))
    .filter(Boolean);
  const observationDates = realAdrs.flatMap((a) => extractTimeNoteDates(a.timeNote));
  const hearsayOnly = hasNoLocalTreatmentRecord(c.detail);
  const singleClockBlocked = realSuspects.some((s) => hasClockToken(s.startTime))
    || realAdrs.some((a) => hasClockToken((a as { startTime?: string }).startTime || a.timeNote));
  const temporal = deriveTemporalEvidence(
    suspectDates, adrDates, c.detail, hearsayOnly, observationDates,
    realSuspects.length === 1 && realAdrs.length === 1
      ? { drug: realSuspects[0].drug, term: realAdrs[0].term, structuredClockBlocked: singleClockBlocked }
      : { structuredClockBlocked: singleClockBlocked },
  );
  return {
    temporalOk: temporal.temporalOk,
    temporalState: temporal.temporalState,
    dechallengeImproved,
    discontinuationImproved,
    priorExposureAdr: null,
    concomCanExplain: deriveConcomCanExplain(c, hearsayOnly),
    nonDrugExplain: deriveNonDrugExplain(c, hearsayOnly),
    labelStatus: labelStatusFor(c, realSuspects.map((s) => s.drug)),
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent,
    objectiveEvidence: hasObjectiveClinicalEvidence(c, hearsayOnly),
    delayedAfterStop: hasDelayedAfterStop(c.detail),
    firstDoseIrr: /주입관련반응|\bIRR\b|infusion[- ]related/i.test(`${c.title} ${c.detail}`),
    ctcaeGrade: 0,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
}

/** 이상반응 행 1건과 그에 짝지은 의심약 1건에 대한 인과성 팩트를 뽑는다. */
export function deriveClinicalFactsForPair(
  c: AdrCase,
  adr: { term: string; startDate: string; startTime?: string; timeNote?: string; sae: string; outcome: string },
  suspect?: { drug: string; startDate: string; startTime?: string; action: string; rechallenge: string } | null,
): ClinicalFactsPayload {
  const pairDetail = selectPairScopedDetail(c, adr.term, suspect?.drug);
  const pairAdrRows = c.adrRows.filter((row) => !isPlaceholderText(row.term) && row.term.trim() === adr.term.trim());
  const scopedCase: AdrCase = {
    ...c,
    detail: pairDetail,
    adrRows: pairAdrRows.length > 0 ? pairAdrRows : c.adrRows.filter((row) => !isPlaceholderText(row.term)),
  };
  // pairAdrRows로 좁히기 전 본래 사례의 고유 실제 ADR 수가 1건일 때만 일반·생략 주어를 허용한다.
  const allowGenericSubject = new Set(
    c.adrRows.filter((row) => !isPlaceholderText(row.term)).map((row) => row.term.trim().toLowerCase()),
  ).size <= 1;
  const hasStopped = deriveHasStopped(suspect?.action, pairDetail);
  const drugScope = buildDechallengeDrugScope(c, suspect?.drug, pairDetail);
  const dechallengeEv = deriveDechallengeEvidence(
    hasStopped,
    adr.outcome,
    pairDetail,
    adr.term,
    allowGenericSubject,
    drugScope,
    suspect?.action,
  );
  const dechallengeImproved = dechallengeEv.anyDechallengeImproved;
  const discontinuationImproved = dechallengeEv.discontinuationImproved;
  const doseDependent = dechallengeEv.doseReductionImproved === true ? true : null;
  const rechallengeRecurred = deriveRechallengeRecurred(suspect?.rechallenge);
  const startS = combineDateAndClock(cleanDateValue(suspect?.startDate), suspect?.startTime, 'admin');
  const startA = combineDateAndClock(cleanDateValue(adr.startDate), adr.startTime || adr.timeNote, 'onset');
  const observationDates = extractTimeNoteDates(adr.timeNote);
  const hearsayOnly = hasNoLocalTreatmentRecord(pairDetail);
  const temporal = deriveTemporalEvidence(
    startS ? [startS] : [],
    startA ? [startA] : [],
    pairDetail,
    hearsayOnly,
    observationDates,
    {
      drug: suspect?.drug,
      term: adr.term,
      structuredClockBlocked: hasClockToken(suspect?.startTime) || hasClockToken(adr.startTime || adr.timeNote),
    },
  );
  const objectiveEvidence = hasObjectiveClinicalEvidence(scopedCase, hearsayOnly);
  const sae = adr.sae || '';
  const saeHosp = /입원/.test(seriousText(sae));
  const saeMedImp =
    saeKind(sae) === 'serious' ||
    hasSevereLabForTerm(pairDetail, adr.term);
  return {
    temporalOk: temporal.temporalOk,
    temporalState: temporal.temporalState,
    dechallengeImproved,
    discontinuationImproved,
    priorExposureAdr: null,
    concomCanExplain: deriveConcomCanExplain(scopedCase, hearsayOnly, adr.term, suspect?.drug),
    nonDrugExplain: deriveNonDrugExplain(scopedCase, hearsayOnly, adr.term, suspect?.drug),
    labelStatus: labelStatusFor(c, [suspect?.drug]),
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent,
    objectiveEvidence,
    delayedAfterStop: hasDelayedAfterStop(pairDetail),
    firstDoseIrr: /주입관련반응|infusion[- ]related|주입\s*반응/i.test(`${adr.term} ${pairDetail}`),
    ctcaeGrade: 0,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
}
