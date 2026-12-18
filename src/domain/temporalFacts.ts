import type { AdrCase } from '../types/adr';
import type { ClinicalFactsPayload, TemporalEvidenceState } from '../services/tauri/clinical';
import { isPlaceholderText } from './adrUpdate';
import { CLAUSE_SPLIT_RE } from './evalContext';
import {
  hasObjectiveSevereEvidence,
  hasObjectiveSevereEvidenceForTerm,
  inferObjectiveCtcaeFromCase,
} from './severityInference';
import { comparePartialDates, isDatePlaceholderValue, parseKoreanDateValue } from '../utils/dateValidation';
import { classifyTreatmentEvidence, type TreatmentEvidenceSource } from './treatmentEvidence';
import { adjustDechallengeByTiming } from './dechallengeTiming';
export { hasNoLocalTreatmentRecord } from './treatmentEvidence';

function isExplicitNonStopAction(action?: string): boolean {
  const clean = (action || '').trim();
  return clean === '용량변경없음' || clean === '용량증가' || clean === '해당사항 없음';
}

function isExplicitUnknownAction(action?: string): boolean {
  const clean = (action || '').trim();
  return clean === '알 수 없음' || clean === '모름';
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

/**
 * 중단/감량 여부와 이상반응 회복 결과·본문 경과를 분리해
 * 호전 확인(true), 호전 없음 확인(false), 미상/해당 없음(null) 3상태로 도출한다.
 */
export function deriveDechallengeImproved(
  hasStopped: boolean,
  outcome?: string,
  detail?: string,
): boolean | null {
  if (!hasStopped) return null;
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
    return null;
  }

  const detailText = (detail || '').trim();
  if (!detailText) return null;
  if (/(?:호전|회복)\s*여부\s*(?:미상|불명|모름)|경과\s*(?:미상|불명|모름)/.test(detailText)) {
    return null;
  }
  if (
    /(?:중단|중지|감량)\s*후(?:에도)?[^.\n]{0,24}(?:호전\s*없|호전\s*되지\s*않|호전되지\s*않|회복\s*없|회복\s*되지\s*않|회복되지\s*않|변화\s*없|지속|악화)/.test(
      detailText,
    )
  ) {
    return false;
  }
  if (/(?:중단|중지|감량)\s*후[^.\n]{0,30}(?:호전|회복|소실|완화|감소)/.test(detailText)) {
    return true;
  }
  return null;
}

const TEMPORAL_NARRATIVE_RE =
  /(?:투여|투약|복용|주입|주사|사용|접종|처방|추가|개시|시작|변경|전환)(?:받은|한|된)?\s*(?:직후|후|뒤|중|이내|이후|개시(?:\s*\d+[^.\n]{0,16})?후|종료(?:\s*\d+[^.\n]{0,16})?후|다음\s*날|이튿날|당일|\d+(?:\.\d+)?\s*(?:초|분|시간|일|주|개월)\s*(?:후|뒤|만에|경|이내)|수일\s*(?:후|뒤|내|이내))|(?:after\s+(?:taking|infusion|dose|administration|starting))/i;

const TEMPORAL_UNCERTAIN_CLAUSE_RE =
  /(?:선후\s*관계|시간(?:적)?\s*(?:선후)?\s*관계)[^.\n]{0,16}(?:불명|미상|미확인|확인되지\s*않|확정되지\s*않|불일치|모름)|(?:투여|투약|복용|발현)\s*시점[^.\n]{0,16}(?:불명|미상|미확인|불일치)/;

const TIME_NOTE_IGNORE_RE = /(?:예정|희망일|이전|계획|scheduled|planned)/i;
const TIME_NOTE_DATE_RE =
  /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T]\d{2}:\d{2})?)\b|(\d{4}\s*년\s*\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?)/g;

/** `adr.timeNote`에서 미래 예정·과거 기준 문구가 아닌 관찰/발현 날짜를 추출한다. */
export function extractTimeNoteDates(timeNote?: string): string[] {
  const text = (timeNote || '').trim();
  if (!text) return [];
  const out: string[] = [];
  for (const clause of text.split(CLAUSE_SPLIT_RE)) {
    const clean = clause.trim();
    if (!clean || TIME_NOTE_IGNORE_RE.test(clean)) continue;
    for (const match of clean.matchAll(TIME_NOTE_DATE_RE)) {
      const raw = (match[1] || match[2] || '').trim();
      if (!raw) continue;
      if (match[1]) {
        const [datePart, timePart] = raw.split(/[ T]/);
        const parts = datePart.split(/[-/.]/);
        if (parts.length === 3) {
          const iso = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
          out.push(timePart ? `${iso} ${timePart}` : iso);
        }
      } else {
        out.push(raw);
      }
    }
  }
  return out;
}

function hasPlausibleTemporalNarrative(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => !TEMPORAL_UNCERTAIN_CLAUSE_RE.test(clause) && TEMPORAL_NARRATIVE_RE.test(clause));
}

function isHearsayOnly(source: TreatmentEvidenceSource): boolean {
  return !source.localRecord && (source.negatedLocal || source.statementOnly);
}

/** 진술만 있는 경우에는 명시적 선후 서술을 인정하되, 시기 미상·기록 부재는 평가 불가로 남긴다. */
function temporalWithSource(
  detail: string,
  suspectDates: string[],
  adrDates: string[],
  observationDates: string[],
  source: TreatmentEvidenceSource,
): TemporalEvidenceResult {
  if (
    !source.localRecord
    && source.statementOnly
    && !source.unknownTiming
    && (suspectDates.length > 0 || adrDates.length > 0)
    && hasPlausibleTemporalNarrative(detail)
  ) {
    return { temporalOk: true, temporalState: 'plausible_narrative' };
  }
  return deriveTemporalEvidence(
    suspectDates,
    adrDates,
    detail,
    isHearsayOnly(source),
    observationDates,
  );
}

const EXCLUSION_NOT_RULED_OUT_RE =
  /배제\s*(?:어려|불가|못)|배제할\s*수\s*없|배제되지\s*않|배제하지\s*못|배제하기\s*어렵|감별\s*필요/;

const BENIGN_DISCHARGE_CLAUSE_RE =
  /(?:호전|회복|완화|정상화|소실|안정)\s*(?:되어|되고|후)?\s*퇴원|무사히\s*퇴원|정상\s*퇴원|퇴원\s*(?:함|했다|하였다|됨|예정)$/;

function cleanDateValue(value?: string): string {
  const trimmed = (value || '').trim();
  return !trimmed || isDatePlaceholderValue(trimmed) ? '' : trimmed;
}

function detailIndicatesStop(detail: string): boolean {
  return (detail || '')
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) =>
      /(?:중단|중지|감량)/.test(clause) &&
      !/(?:중단|중지|감량)[^.\n]{0,12}(?:하지\s*않|하지\s*못|않고|않았|않음|없이|안\s*(?:함|하고|했|함)|불가|하지\s*마)/.test(clause),
    );
}

function deriveHasStopped(action: string | undefined, detail: string): boolean {
  return (
    action === '투여중지' ||
    action === '용량감소' ||
    (!isExplicitNonStopAction(action) &&
      !isExplicitUnknownAction(action) &&
      detailIndicatesStop(detail))
  );
}

function deriveRechallengeRecurred(rechallenge?: string): boolean | null {
  if (rechallenge === '재투여함 - 이상사례 재발') return true;
  if (rechallenge === '재투여함 - 재발 안됨') return false;
  return null;
}

export interface TemporalEvidenceResult {
  temporalOk: boolean | null;
  temporalState: TemporalEvidenceState;
}

/**
 * 시간적 선후관계와 회복 결과(outcome)를 독립 변수로 분리한다.
 * `missing_supplementable`은 추가 차트·질의로 보완 가능한 공백(Conditional),
 * `missing_unverifiable`은 타원 전언·기록 부재로 보완 불가(Unassessable)다.
 */
function fullIsoDateValue(raw: string): string | null {
  const text = (raw || '').normalize('NFKC').trim();
  if (!text) return null;
  const match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (match) {
    return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}${match[4] ? ` ${match[4]}:${match[5]}${match[6] ? `:${match[6]}` : ''}` : ''}`;
  }
  const korean = parseKoreanDateValue(text);
  if (korean?.year && korean.day !== undefined) {
    return `${korean.year}-${String(korean.month).padStart(2, '0')}-${String(korean.day).padStart(2, '0')}`;
  }
  return null;
}

function compareTemporalDates(a: string, b: string): number | null {
  const cmp = comparePartialDates(a, b);
  if (cmp === null || cmp !== 0) return cmp;
  const fa = fullIsoDateValue(a);
  const fb = fullIsoDateValue(b);
  return fa && fb && fa === fb ? 0 : null;
}

export function deriveTemporalEvidence(
  suspectDates: string[],
  adrDates: string[],
  detail: string,
  hearsayOnly: boolean,
  observationDates: string[] = [],
): TemporalEvidenceResult {
  if (hearsayOnly) return { temporalOk: null, temporalState: 'missing_unverifiable' };
  let hasValidAfterOrSame = false;
  let hasInvalidBefore = false;
  for (const sDate of suspectDates) {
    for (const aDate of adrDates) {
      const cmp = compareTemporalDates(sDate, aDate);
      if (cmp === null) continue;
      if (cmp <= 0) hasValidAfterOrSame = true;
      else hasInvalidBefore = true;
    }
  }
  if (hasValidAfterOrSame) return { temporalOk: true, temporalState: 'plausible_dated' };
  if (hasInvalidBefore) return { temporalOk: false, temporalState: 'contradictory' };
  if (suspectDates.length > 0 && adrDates.length === 0 && observationDates.length > 0) {
    let obsAfterOrSame = false;
    let obsBefore = false;
    for (const sDate of suspectDates) {
      for (const oDate of observationDates) {
        const cmp = compareTemporalDates(sDate, oDate);
        if (cmp === null) continue;
        if (cmp <= 0) obsAfterOrSame = true;
        else obsBefore = true;
      }
    }
    if (obsAfterOrSame) return { temporalOk: true, temporalState: 'plausible_narrative' };
    if (obsBefore) return { temporalOk: false, temporalState: 'contradictory' };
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

const CONTRAST_SPLIT_RE = /(?:,\s*|으나|지만|는데|반면|\b(?:while|but|although|however)\b)/i;

const NON_PERFORMED_EXAM_RE =
  /(?:미시행|시행\s*(?:안|하지\s*않|전|예정|계획|고려|필요|권고|보류|취소|거부)|검사\s*(?:예정|계획|고려|필요|권고|보류|취소|거부|없|미시행|생략)|촬영\s*(?:예정|계획|고려|필요|안|미시행|생략)|측정\s*(?:안|하지\s*않|예정|필요|미시행)|(?:예정|계획|생략|불필요|거부|취소)(?:\s*(?:임|이다|됨|함))?$|not\s+(?:performed|done|obtained|checked)|(?:planned|scheduled)\b)/i;

function extractDistinctiveTokens(label?: string): string[] {
  return (label || '')
    .split(/[\s,;/·()[\]+-]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(
      (token) =>
        token.length >= 2 &&
        !/^\d+(?:\.\d+)?(?:mg|g|mcg|ug|ml|l|u|iu|t|정|주|cap|tab)?$/i.test(token) &&
        !/^(?:iv|po|sc|im|prn|qd|bid|tid|qid|증상|이상반응|의심약)$/i.test(token),
    );
}

export function selectPairScopedDetail(
  c: AdrCase,
  adrTerm?: string,
  suspectDrug?: string,
): string {
  const detail = (c.detail || '').trim();
  if (!detail || !adrTerm) return detail;
  const currentTokens = Array.from(
    new Set([...extractDistinctiveTokens(adrTerm), ...extractDistinctiveTokens(suspectDrug)]),
  );
  const activeAdrs = c.adrRows.filter((row) => !isPlaceholderText(row.term));
  const activeSuspects = c.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  if (activeAdrs.length <= 1 && activeSuspects.length <= 1) return detail;

  const otherTokens = Array.from(
    new Set([
      ...activeAdrs
        .filter((row) => row.term.trim() !== adrTerm.trim())
        .flatMap((row) => extractDistinctiveTokens(row.term)),
      ...activeSuspects
        .filter((row) => row.drug.trim() !== (suspectDrug || '').trim())
        .flatMap((row) => extractDistinctiveTokens(row.drug)),
    ]),
  ).filter((token) => !currentTokens.includes(token));

  if (otherTokens.length === 0) return detail;

  const clauses = detail.split(CLAUSE_SPLIT_RE).map((clause) => clause.trim()).filter(Boolean);
  const scoped = clauses.filter((clause) => {
    const lower = clause.toLowerCase();
    const mentionsCurrent = currentTokens.some((token) => lower.includes(token));
    const mentionsOther = otherTokens.some((token) => lower.includes(token));
    return mentionsCurrent || !mentionsOther;
  });
  return scoped.join('. ');
}

function matchTriStateCause(detail: string, excludeRe: RegExp, implyRe: RegExp): boolean | null {
  const segments = detail
    .split(CLAUSE_SPLIT_RE)
    .flatMap((clause) => clause.split(CONTRAST_SPLIT_RE))
    .map((segment) => segment.trim())
    .filter(Boolean);
  let excluded = false;
  for (const segment of segments) {
    const isExcluded = !EXCLUSION_NOT_RULED_OUT_RE.test(segment) && excludeRe.test(segment);
    if (!isExcluded && implyRe.test(segment)) {
      return true;
    }
    if (isExcluded) excluded = true;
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

function hasObjectiveClinicalEvidence(c: AdrCase, hearsayOnly: boolean): boolean {
  if (hearsayOnly) return false;
  if (inferObjectiveCtcaeFromCase(c) !== null) return true;
  const evidenceText = [
    c.detail || '',
    ...c.adrRows.map((row) => `${row.timeNote || ''} ${row.action || ''}`),
  ]
    .join('\n')
    .trim();
  if (!evidenceText) return false;
  const subclauses = evidenceText
    .split(/[\n\r,;，。；]+|\.(?!\d)/)
    .map((part) => part.trim())
    .filter(Boolean);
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

/** Derives ClinicalFactsPayload from an AdrCase for quantitative causality evaluation. */
export function deriveClinicalFacts(c: AdrCase): ClinicalFactsPayload | null {
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const realAdrs = c.adrRows.filter((a) => !isPlaceholderText(a.term));
  if (realSuspects.length === 0 && realAdrs.length === 0) {
    return null;
  }
  const firstSuspect = realSuspects[0] || c.suspectRows[0];
  const hasStopped = deriveHasStopped(firstSuspect?.action, c.detail);
  const evidenceSource = classifyTreatmentEvidence(c.detail, firstSuspect?.drug);
  const dechallengeStates = realAdrs.map((a) =>
    adjustDechallengeByTiming({
      baseline: deriveDechallengeImproved(hasStopped, a.outcome, c.detail),
      suspectEndDate: firstSuspect?.endDate,
      suspectStartDate: firstSuspect?.startDate,
      adrEndDate: a.endDate,
      adrStartDate: a.startDate,
      detail: c.detail,
      suspectDrug: firstSuspect?.drug,
      adrTerm: a.term,
    }),
  );
  const dechallengeImproved =
    realAdrs.length === 0
      ? deriveDechallengeImproved(hasStopped, '', c.detail)
      : dechallengeStates.some((state) => state === true)
        ? true
        : dechallengeStates.every((state) => state === false)
          ? false
          : null;
  const rechallengeRecurred = deriveRechallengeRecurred(firstSuspect?.rechallenge);
  const saeFlags = c.adrRows.map((a) => a.sae.trim()).filter(Boolean);
  const saeHosp = saeFlags.some((s) => !/비중대/.test(s) && /입원/.test(s));
  const activeAdrCount = realAdrs.length || c.adrRows.length;
  const saeMedImp =
    saeFlags.some((s) => !/비중대/.test(s) && /중대|사망|생명|장애|기형|입원/.test(s)) ||
    realAdrs.some((a) => hasObjectiveSevereEvidenceForTerm(c.detail, a.term, activeAdrCount)) ||
    (realAdrs.length === 0 && hasObjectiveSevereEvidence(c.detail));
  const suspectDates = realSuspects.map((s) => cleanDateValue(s.startDate)).filter(Boolean);
  const adrDates = realAdrs.map((a) => cleanDateValue(a.startDate)).filter(Boolean);
  const observationDates = realAdrs.flatMap((a) => extractTimeNoteDates(a.timeNote));
  const hearsayOnly = isHearsayOnly(evidenceSource);
  const temporal = temporalWithSource(c.detail, suspectDates, adrDates, observationDates, evidenceSource);
  return {
    temporalOk: temporal.temporalOk,
    temporalState: temporal.temporalState,
    dechallengeImproved,
    priorExposureAdr: null,
    concomCanExplain: deriveConcomCanExplain(c, hearsayOnly),
    nonDrugExplain: deriveNonDrugExplain(c, hearsayOnly),
    labelStatus: c.evidence.some((e) => realSuspects.some((s) => drugLabelMatches(e.drug, s.drug))) ? 'labeled' : 'unknown',
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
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
  adr: { term: string; startDate: string; endDate?: string; timeNote?: string; sae: string; outcome: string },
  suspect?: { drug: string; startDate: string; endDate?: string; action: string; rechallenge: string } | null,
): ClinicalFactsPayload {
  const pairDetail = selectPairScopedDetail(c, adr.term, suspect?.drug);
  const pairAdrRows = c.adrRows.filter((row) => !isPlaceholderText(row.term) && row.term.trim() === adr.term.trim());
  const scopedCase: AdrCase = {
    ...c,
    detail: pairDetail,
    adrRows: pairAdrRows.length > 0 ? pairAdrRows : c.adrRows.filter((row) => !isPlaceholderText(row.term)),
  };
  const hasStopped = deriveHasStopped(suspect?.action, pairDetail);
  const evidenceSource = classifyTreatmentEvidence(pairDetail, suspect?.drug);
  const dechallengeImproved = adjustDechallengeByTiming({
    baseline: deriveDechallengeImproved(hasStopped, adr.outcome, pairDetail),
    suspectEndDate: suspect?.endDate,
    suspectStartDate: suspect?.startDate,
    adrEndDate: adr.endDate,
    adrStartDate: adr.startDate,
    detail: pairDetail,
    suspectDrug: suspect?.drug,
    adrTerm: adr.term,
  });
  const rechallengeRecurred = deriveRechallengeRecurred(suspect?.rechallenge);
  const startS = cleanDateValue(suspect?.startDate);
  const startA = cleanDateValue(adr.startDate);
  const observationDates = extractTimeNoteDates(adr.timeNote);
  const hearsayOnly = isHearsayOnly(evidenceSource);
  const temporal = temporalWithSource(
    pairDetail,
    startS ? [startS] : [],
    startA ? [startA] : [],
    observationDates,
    evidenceSource,
  );
  const objectiveEvidence = hasObjectiveClinicalEvidence(scopedCase, hearsayOnly);
  const labelHit = Boolean(suspect?.drug) && c.evidence.some((e) => drugLabelMatches(e.drug, suspect?.drug));
  const sae = adr.sae || '';
  const saeHosp = /입원/.test(sae);
  const activeAdrCount = c.adrRows.filter((r) => !isPlaceholderText(r.term)).length || c.adrRows.length;
  const saeMedImp =
    (!/비중대/.test(sae) && /중대|사망|생명|장애|기형|입원/.test(sae)) ||
    hasObjectiveSevereEvidenceForTerm(pairDetail, adr.term, activeAdrCount);
  return {
    temporalOk: temporal.temporalOk,
    temporalState: temporal.temporalState,
    dechallengeImproved,
    priorExposureAdr: null,
    concomCanExplain: deriveConcomCanExplain(scopedCase, hearsayOnly, adr.term, suspect?.drug),
    nonDrugExplain: deriveNonDrugExplain(scopedCase, hearsayOnly, adr.term, suspect?.drug),
    labelStatus: labelHit ? 'labeled' : 'unknown',
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence,
    delayedAfterStop: hasDelayedAfterStop(pairDetail),
    firstDoseIrr: /주입관련반응|infusion[- ]related|주입\s*반응/i.test(`${adr.term} ${pairDetail}`),
    ctcaeGrade: 0,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
}
