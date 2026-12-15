import {
  CTCAE_V6_GENERAL_GRADES,
  extractCtcaeGradeNumber,
} from '../constants/ctcaeGuideline';
import { type ClinicalFactsPayload } from '../services/tauri/clinical';
import { WHO_OFFICIAL_CATS } from '../constants/kaers';

import type {
  AdrCase,
  CausalityChecklistItem,
  ConditionShift,
  CtcaeGradeCheck,
  EvalCheckState,
  ExistingLockedItems,
  PolicyMode,
  SaeCriterionCheck,
  WhoCheckItem,
} from '../types/adr';
import { getDerivedSeverityRank, isPlaceholderText } from './adrUpdate';
import { comparePartialDates, isDatePlaceholderValue } from '../utils/dateValidation';

export const WHO_SELECT_OPTIONS = [
  '미평가',
  'Certain (확실함)',
  'Probable (상당히 확실함)',
  'Possible (가능함)',
  'Unlikely (가능성 적음)',
  'Conditional (평가곤란)',
  'Unassessable (평가불가)',
] as const;

const WHO_KEY_TO_OPTION: Record<string, string> = {
  Certain: 'Certain (확실함)',
  Probable: 'Probable (상당히 확실함)',
  Possible: 'Possible (가능함)',
  Unlikely: 'Unlikely (가능성 적음)',
  Conditional: 'Conditional (평가곤란)',
  Unassessable: 'Unassessable (평가불가)',
};

export interface ScoreItemSpec {
  label: string;
  okScore: number;
  noScore: number;
}

export const KOR_SCORE_SPEC: ScoreItemSpec[] = [
  { label: '1. 시간적 선후관계', okScore: 3, noScore: -3 },
  { label: '2. 감량 또는 중단', okScore: 3, noScore: -2 },
  { label: '3. 이상사례 과거력', okScore: 1, noScore: -1 },
  { label: '4. 병용약물', okScore: 2, noScore: -3 },
  { label: '5. 비약물요인', okScore: 1, noScore: -1 },
  { label: '6. 약물에 대해 알려진 정보', okScore: 3, noScore: 0 },
  { label: '7. 재투약', okScore: 3, noScore: -2 },
  { label: '8. 특이적인 검사', okScore: 3, noScore: -1 },
];

export const NARANJO_SCORE_SPEC: ScoreItemSpec[] = [
  { label: '1. 기존 보고 여부', okScore: 1, noScore: 0 },
  { label: '2. 의심약 투여 후 발생', okScore: 2, noScore: -1 },
  { label: '3. 중단/길항제 후 호전', okScore: 1, noScore: 0 },
  { label: '4. 재투여 시 재발', okScore: 2, noScore: -1 },
  { label: '5. 대체 원인 존재 여부', okScore: 2, noScore: -1 },
  { label: '6. 위약 투여 시 재발', okScore: 1, noScore: -1 },
  { label: '7. 혈중 독성 농도', okScore: 1, noScore: 0 },
  { label: '8. 용량/속도 반응', okScore: 1, noScore: 0 },
  { label: '9. 과거 유사 반응', okScore: 1, noScore: 0 },
  { label: '10. 객관적 증거', okScore: 1, noScore: 0 },
];

const CTCAE_GRADE_DEFS: Array<{ grade: number; label: string; definition: string }> =
  CTCAE_V6_GENERAL_GRADES.map(({ grade, label, definition }) => ({ grade, label, definition }));

const SAE_CRITERIA_LABELS: string[] = [
  '① 사망 또는 생명 위협',
  '② 입원 또는 입원기간 연장',
  '③ 지속적·중대한 장애 또는 기능저하',
  '④ 선천적 기형 또는 이상',
  '⑤ 기타 의학적으로 중요한 상태',
];

/** Extracts canonical WHO-UMC key from English/Korean label strings. */
export function extractWhoKey(whoText: string): string | null {
  const s = (whoText || '').trim();
  if (!s || s === '미평가') return null;
  if (/unassessable/i.test(s) || /평가불가/.test(s)) return 'Unassessable';
  if (/conditional/i.test(s) || /평가곤란|조건부/.test(s)) return 'Conditional';
  if (/unlikely/i.test(s) || /가능성\s*적음/.test(s)) return 'Unlikely';
  if (/probable/i.test(s) || /상당히\s*확실함/.test(s)) return 'Probable';
  if (/possible/i.test(s) || /가능함/.test(s)) return 'Possible';
  if (/certain/i.test(s) || /확실함/.test(s)) return 'Certain';
  return null;
}

export function formatWhoLabelFromKey(key: string): string {
  return WHO_KEY_TO_OPTION[key] || '미평가';
}

export function normalizeWhoSelectValue(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key ? formatWhoLabelFromKey(key) : '미평가';
}

export function cycleCheckState(state: EvalCheckState): EvalCheckState {
  if (state === 'ok') return 'no';
  if (state === 'no') return 'na';
  return 'ok';
}

function normalizeState(raw?: string): EvalCheckState {
  if (raw === 'ok' || raw === 'no' || raw === 'na') return raw;
  return 'na';
}

interface CaseSummaryContext {
  suspectNames: string;
  adrNames: string;
  concomNames: string;
  concomNote: string;
  firstAction: string;
  rechallengeText: string;
  outcomeText: string;
  adrActionText: string;
  evidenceSources: string;
}

function extractCaseContext(c?: AdrCase): CaseSummaryContext {
  if (!c) {
    return {
      suspectNames: '의심약물',
      adrNames: '이상반응',
      concomNames: '',
      concomNote: '',
      firstAction: '',
      rechallengeText: '',
      outcomeText: '',
      adrActionText: '',
      evidenceSources: '',
    };
  }
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const realAdrs = c.adrRows.filter((a) => !isPlaceholderText(a.term));
  const realConcoms = c.concomRows.filter((x) => !isPlaceholderText(x.drug));
  return {
    suspectNames: realSuspects.map((s) => s.drug.split('(')[0].trim()).join(', ') || c.suspectedDrug || '의심약물',
    adrNames: realAdrs.map((a) => a.term).join(', ') || '이상반응',
    concomNames: realConcoms.map((x) => x.drug.split('(')[0].trim()).join(', '),
    concomNote: realConcoms.map((x) => x.note).filter(Boolean).join('; '),
    firstAction: realSuspects[0]?.action || '',
    rechallengeText: realSuspects[0]?.rechallenge || '',
    outcomeText: realAdrs.map((a) => a.outcome).filter(Boolean).join(', '),
    adrActionText: realAdrs.map((a) => a.action).filter(Boolean).join(', '),
    evidenceSources: c.evidence.map((e) => e.sourceLabel.replace(/\s*↗$/, '')).join(' · '),
  };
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

const CLAUSE_SPLIT_RE = /[\n\r;。；]+|\.(?!\d)/;

/** 회복·해소가 본문에 명시되어 있는지 확인한다(중단 여부와 무관). */
export function hasExplicitRecoveryEvidence(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  const recoveryKeyword = /호전|회복|해소|소실|완화|정상화|subsided|resolved|improved|normalized/i;
  // "미회복 확인", "호전 없이 지속", "해소 안 됨", "not resolved"처럼 부정·미확인 문맥은 회복 근거로 쓰지 않는다.
  const negativeContext =
    /미회복|미호전|회복되지|호전되지|해소되지|소실되지|완화되지|정상화되지|호전\s*없|회복\s*없|해소\s*없|(?:호전|회복|해소|소실|완화|정상화)\s*(?:안\s*됨|안됨|못\s*함|못함|없음|않음|되지\s*않)|여부|미상|불명|부족|미확인|확인되지|not\s+resolved|no\s+improvement|unresolved/i;
  return text
    .split(/[\n\r,;，。；]+|\.(?!\d)/)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => recoveryKeyword.test(clause) && !negativeContext.test(clause));
}

const SEVERE_CLAUSE_NEGATION_RE =
  /(?:없음|없다|없었|아님|아니|배제|제외|안\s*함|안됨|미시행|불필요|negative|ruled\s*out|\bno\s+(?:agranulocytosis|reverse\s+isolation|readmission|hospitalization|death|fatal))/i;
const ANC_NEGATION_RE =
  /(?:ANC|절대\s*호중구|호중구\s*수)[^.\n,;]{0,20}(?:정상|없음|없다|없었|아님|아니|배제|제외)/i;

export type AncBoundKind = 'measured' | 'upper-inclusive' | 'upper-exclusive';

export interface AncReading {
  value: number;
  bound: AncBoundKind;
}

const ANC_K_UNIT_RE =
  /^(?:(?:×|x|\*)\s*10(?:\^?\s*)?(?:(?:3|³)\s*\/\s*(?:ul|[µμ]l|mm[3³])|(?:9|⁹)\s*\/\s*l)|(?:k|thousand)\s*\/\s*(?:ul|[µμ]l|mm[3³]))(?![a-z\d/])/i;
const ANC_DIRECT_UNIT_RE =
  /^(?:cells?\s*)?\/\s*(?:u?l|[µμ]l|mcl|mm[3³])(?![a-z\d/])/i;
const ANC_LABEL_RE = /\bANC\b|절대\s*호중구(?:\s*수치?)?|호중구\s*수치?/gi;
const ANC_VALUE_RE =
  /^\s*(?:[:=]\s*)?(<=|<|≤)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?!\d|,\d)([^\n.;,)]{0,20})?/i;
const ANC_SUFFIX_RE = /^(?:미만|이하|까지|로|으로|에서)(?=\s|$)/;

/** ANC 표기에서 측정값과 상한(이하·미만) 표기를 구분해 읽는다. */
export function extractClauseAncReading(clause: string): AncReading | null {
  if (ANC_NEGATION_RE.test(clause)) return null;
  let best: AncReading | null = null;
  for (const match of clause.matchAll(ANC_LABEL_RE)) {
    const rest = clause.slice((match.index ?? 0) + match[0].length);
    const valueMatch = ANC_VALUE_RE.exec(rest);
    if (!valueMatch) continue;
    const [, op, count, suffix = ''] = valueMatch;
    const unit = suffix.trim();
    const kUnit = ANC_K_UNIT_RE.exec(unit);
    const matchedUnit = kUnit ?? ANC_DIRECT_UNIT_RE.exec(unit);
    if (unit && !matchedUnit && !ANC_SUFFIX_RE.test(unit)) continue;
    const afterUnit = unit.slice(matchedUnit?.[0].length ?? 0).trim();
    const value = Number(count.replace(/,/g, '')) * (kUnit ? 1000 : 1);
    if (!Number.isFinite(value)) continue;
    const bound: AncBoundKind = op === '<' || /^미만(?=\s|$)/.test(afterUnit)
      ? 'upper-exclusive'
      : op === '≤' || op === '<=' || /^(?:이하|까지)(?=\s|$)/.test(afterUnit)
        ? 'upper-inclusive'
        : 'measured';
    if (isAncBelow({ value, bound }, best?.value ?? Infinity)) best = { value, bound };
  }
  return best;
}

function isAncBelow(reading: AncReading | null, threshold: number): boolean {
  return reading !== null &&
    (reading.value < threshold || (reading.value === threshold && reading.bound === 'upper-exclusive'));
}

function parseLowAncInClause(clause: string): boolean {
  return isAncBelow(extractClauseAncReading(clause), 500);
}

function clauseHasObjectiveSevereEvidence(clause: string): boolean {
  if (!clause.trim()) return false;
  if (parseLowAncInClause(clause)) return true;
  const negatedTarget =
    /(?:무과립구증|agranulocytosis|역격리|reverse\s*isolation|재입원|입원[^.\n]{0,12}(?:연장|지연))[^.\n]{0,16}(?:없|아님|불필요|배제|제외|미시행)/i;
  if (negatedTarget.test(clause) || SEVERE_CLAUSE_NEGATION_RE.test(clause)) return false;
  return (
    /무과립구증|agranulocytosis/i.test(clause) ||
    /역격리|reverse\s*isolation/i.test(clause) ||
    /(?:입원[^.\n]{0,12}(?:연장|지연)|재입원|입원\s*(?:치료|관찰)\s*(?:필요|시행|권고))/.test(clause) ||
    (/(?:G-?CSF|과립구\s*집락\s*자극)/i.test(clause) && /호중구|neutropenia|ANC/i.test(clause))
  );
}

/**
 * ANC<500·무과립구증·역격리·G-CSF·입원 연장처럼 객관적 중대성 근거가 본문에 있으면
 * 표의 비중대 표기와 무관하게 의학적으로 중요한 중대 이상사례로 본다.
 */
export function hasObjectiveSevereEvidence(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => clauseHasObjectiveSevereEvidence(clause));
}

function hasObjectiveSevereEvidenceForTerm(detail: string, term: string, totalAdrCount: number): boolean {
  if (totalAdrCount <= 1) return hasObjectiveSevereEvidence(detail);
  const text = (detail || '').trim();
  if (!text) return false;
  const isNeutropeniaRow = /호중구|중성구|무과립구|백혈구|혈구|neutrop|agranulocyt|anc/i.test(term);
  const termTokens = term
    .split(/[\s,;/·()]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => {
      if (!clauseHasObjectiveSevereEvidence(clause)) return false;
      const lowerClause = clause.toLowerCase();
      if (isNeutropeniaRow && (/ANC|무과립구|agranulocyt|역격리|G-?CSF|호중구/i.test(clause))) {
        return true;
      }
      return termTokens.some((tok) => lowerClause.includes(tok));
    });
}

function hasNarrativeSeriousOutcome(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some(
      (clause) =>
        !SEVERE_CLAUSE_NEGATION_RE.test(clause) &&
        /(?:사망|생명\s*위협|생명을\s*위협|영구적\s*장애|선천성\s*기형|fatal|death|life[- ]threatening)/i.test(clause),
    );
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
    /(?:중단|중지|감량)\s*후(?:에도)?[^.\n]{0,24}(?:호전\s*없|회복\s*없|회복되지\s*않|변화\s*없|지속|악화)/.test(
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
  /(?:투여|투약|복용|주입|주사|사용|접종)\s*(?:직후|후|뒤|중|이내|개시(?:\s*\d+[^.\n]{0,16})?후|종료(?:\s*\d+[^.\n]{0,16})?후|다음\s*날|이튿날|당일|\d+(?:\.\d+)?\s*(?:초|분|시간|일|주|개월)\s*(?:후|뒤|만에|경|이내))|(?:after\s+(?:taking|infusion|dose|administration|starting))/i;

const EXCLUSION_NOT_RULED_OUT_RE =
  /배제\s*(?:어려|불가|못)|배제할\s*수\s*없|배제되지\s*않|감별\s*필요/;

const BENIGN_DISCHARGE_CLAUSE_RE =
  /(?:호전|회복|완화|정상화|소실|안정)\s*(?:되어|되고|후)?\s*퇴원|무사히\s*퇴원|정상\s*퇴원|퇴원\s*(?:함|했다|하였다|됨|예정)$/;

function cleanDateValue(value?: string): string {
  const trimmed = (value || '').trim();
  return !trimmed || isDatePlaceholderValue(trimmed) ? '' : trimmed;
}

function deriveHasStopped(action: string | undefined, detail: string): boolean {
  return (
    action === '투여중지' ||
    action === '용량감소' ||
    (!isExplicitNonStopAction(action) &&
      !isExplicitUnknownAction(action) &&
      /중단|중지|감량/.test(detail))
  );
}

function deriveRechallengeRecurred(rechallenge?: string): boolean | null {
  if (rechallenge === '재투여함 - 이상사례 재발') return true;
  if (rechallenge === '재투여함 - 재발 안됨') return false;
  return null;
}

function deriveTemporalOk(
  suspectDates: string[],
  adrDates: string[],
  detail: string,
  hearsayOnly: boolean,
  unknownOnsetOutcome: boolean,
): boolean | null {
  if (hearsayOnly) return null;
  let hasValidAfterOrSame = false;
  let hasInvalidBefore = false;
  for (const sDate of suspectDates) {
    for (const aDate of adrDates) {
      const cmp = comparePartialDates(sDate, aDate);
      if (cmp === null) continue;
      if (cmp <= 0) hasValidAfterOrSame = true;
      else hasInvalidBefore = true;
    }
  }
  if (hasValidAfterOrSame) return true;
  if (hasInvalidBefore) return false;
  if (suspectDates.length > 0 && adrDates.length === 0 && unknownOnsetOutcome) {
    return null;
  }
  return TEMPORAL_NARRATIVE_RE.test(detail) ? true : null;
}

const CONCOM_EXCLUDE_RE =
  /단독\s*(?:투여|복용)|(?:병용\s*약물?|병용\s*의약품|타\s*약물?|다른\s*약물?)[^.\n]{0,28}(?:없음|없다|없었|배제|제외|아님|가능성\s*(?:낮|적|없)|설명\s*(?:불가|어려|되지\s*않)|무관)|(?:대체\s*원인|다른\s*원인|타\s*원인)[^.\n]{0,24}(?:없음|없다|없었|배제|제외)/;
const CONCOM_IMPLY_RE =
  /(?:병용\s*약물?|타\s*약물?|동시\s*투여\s*약물?)[^.\n]{0,24}(?:원인(?:으로|임|이다|일\s*수|가능)|기여|가능성\s*(?:있|높|공존|배제\s*어려)|유발|설명\s*가능|감별\s*필요)/;

const NON_DRUG_EXCLUDE_RE =
  /(?:기저\s*질환|비약물\s*요인|수반\s*질환|감염|질병|대체\s*원인|다른\s*원인|타\s*원인)[^.\n]{0,28}(?:없음|없다|없었|배제|제외|아님|가능성\s*(?:낮|적|없)|설명\s*(?:불가|어려|되지\s*않)|무관|음성)/;
const NON_DRUG_IMPLY_RE =
  /(?:기저\s*질환|비약물\s*요인|수반\s*질환|동반\s*감염|패혈증|감염\s*증)[^.\n]{0,24}(?:악화|진행|원인(?:으로|임|이다|일\s*수|가능)|기여|가능성\s*(?:있|높|배제\s*어려)|설명\s*가능)/;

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

function selectPairScopedDetail(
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
  const dechallengeStates = realAdrs.map((a) =>
    deriveDechallengeImproved(hasStopped, a.outcome, c.detail),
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
  // 중대성은 사건(행)마다 판단하고, 하나라도 중대하면 보고서 전체를 중대 보고로 표시한다.
  const saeFlags = c.adrRows.map((a) => a.sae.trim()).filter(Boolean);
  const saeHosp = saeFlags.some((s) => /입원/.test(s));
  const saeMedImp =
    saeFlags.some((s) => !/비중대/.test(s) && /중대|사망|생명|장애|기형|입원/.test(s)) ||
    hasObjectiveSevereEvidence(c.detail);
  const suspectDates = realSuspects.map((s) => cleanDateValue(s.startDate)).filter(Boolean);
  const adrDates = realAdrs.map((a) => cleanDateValue(a.startDate)).filter(Boolean);
  const hasTemporalAnchor = suspectDates.length > 0 || adrDates.length > 0;
  const hearsayOnly = hasNoLocalTreatmentRecord(c.detail) && !hasTemporalAnchor;
  const unknownOnsetOutcome =
    realAdrs.length > 0 && realAdrs.every((a) => /^(?:모름|알\s*수\s*없음)$/i.test(a.outcome.trim()));
  return {
    temporalOk: deriveTemporalOk(suspectDates, adrDates, c.detail, hearsayOnly, unknownOnsetOutcome),
    dechallengeImproved,
    priorExposureAdr: null,
    concomCanExplain: deriveConcomCanExplain(c, hearsayOnly),
    nonDrugExplain: deriveNonDrugExplain(c, hearsayOnly),
    labelStatus: c.evidence.length > 0 ? 'labeled' : 'unknown',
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

/**
 * 이상반응 행 1건과 그에 짝지은 의심약 1건에 대한 인과성 팩트를 뽑는다.
 * 중대성·결과는 항상 adrRows의 값을 따라 표·타임라인·채팅이 한 값으로 일치하게 한다.
 */
export function deriveClinicalFactsForPair(
  c: AdrCase,
  adr: { term: string; startDate: string; sae: string; outcome: string },
  suspect?: { drug: string; startDate: string; action: string; rechallenge: string } | null
): ClinicalFactsPayload {
  const hasStopped = deriveHasStopped(suspect?.action, c.detail);
  const dechallengeImproved = deriveDechallengeImproved(hasStopped, adr.outcome, c.detail);
  const rechallengeRecurred = deriveRechallengeRecurred(suspect?.rechallenge);
  const startS = cleanDateValue(suspect?.startDate);
  const startA = cleanDateValue(adr.startDate);
  const hearsayOnly = hasNoLocalTreatmentRecord(c.detail) && !startS && !startA;
  const unknownOnsetOutcome = /^(?:모름|알\s*수\s*없음)$/i.test(adr.outcome.trim());
  const temporalOk = deriveTemporalOk(
    startS ? [startS] : [],
    startA ? [startA] : [],
    c.detail,
    hearsayOnly,
    unknownOnsetOutcome,
  );
  const objectiveEvidence = hasObjectiveClinicalEvidence(c, hearsayOnly);
  const drugBase = (suspect?.drug || '').split(/[+(,\s]/)[0].trim().toLowerCase();
  const labelHit = drugBase
    ? c.evidence.some((e) => `${e.drug} ${e.role}`.toLowerCase().includes(drugBase))
    : false;
  const sae = adr.sae || '';
  const saeHosp = /입원/.test(sae);
  const activeAdrCount = c.adrRows.filter((r) => !isPlaceholderText(r.term)).length || c.adrRows.length;
  const saeMedImp =
    (!/비중대/.test(sae) && /중대|사망|생명|장애|기형|입원/.test(sae)) ||
    hasObjectiveSevereEvidenceForTerm(c.detail, adr.term, activeAdrCount);
  return {
    temporalOk,
    dechallengeImproved,
    priorExposureAdr: null,
    concomCanExplain: deriveConcomCanExplain(c, hearsayOnly, adr.term, suspect?.drug),
    nonDrugExplain: deriveNonDrugExplain(c, hearsayOnly, adr.term, suspect?.drug),
    labelStatus: labelHit ? 'labeled' : 'unknown',
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence,
    delayedAfterStop: hasDelayedAfterStop(c.detail),
    firstDoseIrr: /주입관련반응|infusion[- ]related|주입\s*반응/i.test(`${adr.term} ${c.title} ${c.detail}`),
    ctcaeGrade: 0,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
}

export function enrichChecklistItems(
  items: CausalityChecklistItem[],
  kind: 'kor' | 'naranjo'
): CausalityChecklistItem[] {
  const specList = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  return items.map((item, idx) => {
    const prefix = item.label.split('.')[0]?.trim();
    const matchedSpec =
      specList.find((sp) => sp.label === item.label || (prefix && sp.label.startsWith(`${prefix}.`))) ||
      specList[idx];
    return {
      label: item.label || matchedSpec?.label || `항목 ${idx + 1}`,
      state: normalizeState(item.state),
      score: typeof item.score === 'number' ? item.score : 0,
      note: item.note || '',
      locked: Boolean(item.locked),
      okScore: item.okScore ?? matchedSpec?.okScore ?? 1,
      noScore: item.noScore ?? matchedSpec?.noScore ?? 0,
    };
  });
}

/** 새로 계산한 문항에 이전의 잠금 문항(점수·메모·상태)을 덮어씌운다. */
export function mergeLockedChecklistItems(
  generated: CausalityChecklistItem[],
  previous?: CausalityChecklistItem[]
): CausalityChecklistItem[] {
  if (!previous?.length) return generated;
  return generated.map((item) => {
    const prefix = item.label.split('.')[0]?.trim();
    const locked = previous.find(
      (old) =>
        old.locked &&
        (old.label === item.label || (prefix ? old.label.startsWith(`${prefix}.`) : false)),
    );
    return locked ? { ...item, ...locked, locked: true } : item;
  });
}

export function buildDefaultKorItems(
  facts?: ClinicalFactsPayload | null,
  curCase?: AdrCase
): CausalityChecklistItem[] {
  if (!facts) {
    return KOR_SCORE_SPEC.map((sp) => ({
      label: sp.label,
      state: 'na',
      score: 0,
      note: '작성·리뷰 후 판정 (0)',
      locked: false,
      okScore: sp.okScore,
      noScore: sp.noScore,
    }));
  }
  const ctx = extractCaseContext(curCase);
  const make = (
    idx: number,
    state: EvalCheckState,
    score: number,
    note: string
  ): CausalityChecklistItem => ({
    label: KOR_SCORE_SPEC[idx].label,
    state,
    score,
    note,
    locked: false,
    okScore: KOR_SCORE_SPEC[idx].okScore,
    noScore: KOR_SCORE_SPEC[idx].noScore,
  });

  const t =
    facts.temporalOk === true
      ? make(0, 'ok', 3, `${ctx.suspectNames} 투약 후 ${ctx.adrNames} 발현으로 시간적 선후관계 타당 (+3)`)
      : facts.temporalOk === false
        ? make(0, 'no', -3, '투약 전 발현 등 선후관계 모순 (-3)')
        : make(0, 'na', 0, '선후관계 정보 없음 (0)');
  const d =
    facts.dechallengeImproved === true
      ? make(1, 'ok', 3, `${ctx.firstAction || '감량·중단'} 및 ${ctx.adrActionText || '대처'} 후 ${ctx.outcomeText || '임상적 호전'} (+3)`)
      : facts.dechallengeImproved === false
        ? make(1, 'no', -2, '감량/중단과 무관한 경과 (-2)')
        : make(1, 'na', 0, `${ctx.firstAction || '감량·중단'} 미시행 또는 중단 후 경과 불명확 (0)`);
  const p =
    facts.priorExposureAdr === true
      ? make(2, 'ok', 1, '동일/유사 약물 과거 이상사례 경험 (+1)')
      : facts.priorExposureAdr === false
        ? make(2, 'no', -1, '동일/유사 약물 과거 이상사례 없음 (-1)')
        : make(2, 'na', 0, '과거 동일/유사 약물 이상사례 정보 없음 (0)');
  const c =
    facts.concomCanExplain === false
      ? make(3, 'ok', 2, '병용약물 단독으로 설명 불가 (+2)')
      : facts.concomCanExplain === true
        ? make(3, 'no', -3, '병용약물 단독으로 설명 가능 (-3)')
        : make(
            3,
            'na',
            0,
            ctx.concomNames
              ? `병용약(${ctx.concomNames}) 가능성 감별 필요${ctx.concomNote ? ` (${ctx.concomNote})` : ''} (0)`
              : '병용약 설명 정보 부족/불명확 (0)'
          );
  const nd =
    facts.nonDrugExplain === false
      ? make(4, 'ok', 1, `비약물요인(기저질환 등)만으로 ${ctx.adrNames} 설명 어려움 (+1)`)
      : facts.nonDrugExplain === true
        ? make(4, 'no', -1, '비약물요인으로 설명 가능 (-1)')
        : make(4, 'na', 0, '비약물요인 정보 없음 (0)');
  const l =
    facts.labelStatus === 'labeled'
      ? make(5, 'ok', 3, `${ctx.evidenceSources || '허가사항(라벨/KPIC)'}에 반영됨 (+3)`)
      : facts.labelStatus === 'case_report'
        ? make(5, 'ok', 2, '허가사항 미반영이나 증례보고 존재 (+2)')
        : make(5, 'na', 0, '허가사항·문헌 근거 미조회 또는 알려진 바 없음 (0)');
  const r =
    facts.rechallengeRecurred === true
      ? make(6, 'ok', 3, `${ctx.suspectNames} 재투여 시 동일 ${ctx.adrNames} 재발 (+3)`)
      : facts.rechallengeRecurred === false
        ? make(6, 'no', -2, `재투여(${ctx.rechallengeText || '완료'}) 시 재발하지 않음 (-2)`)
        : make(6, 'na', 0, '재투여 미시행 또는 정보 없음 (0)');
  const sp =
    facts.specificTestPositive === true
      ? make(7, 'ok', 3, '특이 검사(유발/혈중농도) 양성 (+3)')
      : facts.specificTestPositive === false
        ? make(7, 'no', -1, '특이 검사 음성 (-1)')
        : make(7, 'na', 0, '특이 유발검사·혈중농도 측정 미시행 (0)');

  return [t, d, p, c, nd, l, r, sp];
}

export function buildDefaultNaranjoItems(
  facts?: ClinicalFactsPayload | null,
  curCase?: AdrCase
): CausalityChecklistItem[] {
  if (!facts) {
    return NARANJO_SCORE_SPEC.map((sp) => ({
      label: sp.label,
      state: 'na',
      score: 0,
      note: '작성·리뷰 후 판정 (0)',
      locked: false,
      okScore: sp.okScore,
      noScore: sp.noScore,
    }));
  }
  const ctx = extractCaseContext(curCase);
  const make = (
    idx: number,
    state: EvalCheckState,
    score: number,
    note: string
  ): CausalityChecklistItem => ({
    label: NARANJO_SCORE_SPEC[idx].label,
    state,
    score,
    note,
    locked: false,
    okScore: NARANJO_SCORE_SPEC[idx].okScore,
    noScore: NARANJO_SCORE_SPEC[idx].noScore,
  });

  const q1 =
    facts.labelStatus === 'labeled' || facts.labelStatus === 'case_report'
      ? make(0, 'ok', 1, `${ctx.evidenceSources || '허가사항·문헌'}에 기존 보고 존재 (+1)`)
      : make(0, 'na', 0, '모름/문헌 확인 전 (0)');
  const q2 =
    facts.temporalOk === true
      ? make(1, 'ok', 2, `${ctx.suspectNames} 투여 후 ${ctx.adrNames} 발생 (+2)`)
      : facts.temporalOk === false
        ? make(1, 'no', -1, '투여 전 발생 (-1)')
        : make(1, 'na', 0, '모름 (0)');
  const q3 =
    facts.dechallengeImproved === true
      ? make(2, 'ok', 1, `${ctx.firstAction || '중단'}·처치 후 호전 (+1)`)
      : make(2, 'na', 0, '중단/길항제 투여 후 호전 미확인 (0)');
  const q4 =
    facts.rechallengeRecurred === true
      ? make(3, 'ok', 2, '재투여 시 이상반응 재발 (+2)')
      : facts.rechallengeRecurred === false
        ? make(3, 'no', -1, '재투여 시 재발하지 않음 (-1)')
        : make(3, 'na', 0, '재투여 미시행/정보 없음 (0)');
  const q5 =
    facts.concomCanExplain === false && facts.nonDrugExplain === false
      ? make(4, 'ok', 2, '대체 원인(병용약·기저질환) 없음 (+2)')
      : facts.concomCanExplain === true || facts.nonDrugExplain === true
        ? make(4, 'no', -1, '대체 원인 존재 (-1)')
        : make(
            4,
            'na',
            0,
            ctx.concomNames ? `병용약(${ctx.concomNames}) 등 대체 원인 배제 불완전 (0)` : '대체 원인 배제 불완전 (0)'
          );
  const q6 =
    facts.placeboRecurred === true
      ? make(5, 'no', -1, '위약 재발 (-1)')
      : facts.placeboRecurred === false
        ? make(5, 'ok', 1, '위약 비재발 (+1)')
        : make(5, 'na', 0, '위약 투여 미시행 (Not done, 0)');
  const q7 =
    facts.toxicLevelDetected === true
      ? make(6, 'ok', 1, '독성 농도 검출 (+1)')
      : make(6, 'na', 0, '혈중 약물농도 미측정/해당없음 (0)');
  const q8 =
    facts.doseDependent === true
      ? make(7, 'ok', 1, '용량/속도 비례 변화 (+1)')
      : make(7, 'na', 0, '용량·속도 변화 정보 없음 (0)');
  const q9 =
    facts.priorExposureAdr === true
      ? make(8, 'ok', 1, '과거 유사 약물 반응 (+1)')
      : make(8, 'na', 0, '유사 약물 과거력 정보 없음 (0)');
  const q10 = facts.objectiveEvidence
    ? make(9, 'ok', 1, '임상 기록·검사수치 등 객관적 증거 확인 (+1)')
    : make(9, 'na', 0, '객관적 증거 미확인 (0)');

  return [q1, q2, q3, q4, q5, q6, q7, q8, q9, q10];
}

export function getCaseKorItems(curCase: AdrCase): CausalityChecklistItem[] {
  if (curCase.evalSummary.korItems && curCase.evalSummary.korItems.length > 0) {
    return enrichChecklistItems(curCase.evalSummary.korItems, 'kor');
  }
  return buildDefaultKorItems(deriveClinicalFacts(curCase), curCase);
}

export function getCaseNaranjoItems(curCase: AdrCase): CausalityChecklistItem[] {
  if (curCase.evalSummary.naranjoItems && curCase.evalSummary.naranjoItems.length > 0) {
    return enrichChecklistItems(curCase.evalSummary.naranjoItems, 'naranjo');
  }
  return buildDefaultNaranjoItems(deriveClinicalFacts(curCase), curCase);
}

export function buildDefaultWhoChecks(
  curCase: AdrCase,
  overrideWhoKey?: string | null
): Record<string, WhoCheckItem[]> {
  const key = overrideWhoKey !== undefined ? overrideWhoKey : extractWhoKey(curCase.evalSummary.who);
  const blankLike = !key || curCase.isBlank;

  if (curCase.id === 'c1' && (!overrideWhoKey || overrideWhoKey === 'Probable')) {
    return {
      Certain: [
        { state: 'ok', note: '16:20 주입 시작 → 18:25 발열·오한 발현으로 시간적 선후성 성립' },
        { state: 'no', note: '동일 시간대 Velcade 저혈압 가능성(8~12%) 및 기저 고혈압약 병용 존재' },
        { state: 'ok', note: '주입 종료·수액 부하 및 대증처치 후 호전 (다만 00:15 지연 저혈압 동반)' },
        { state: 'no', note: '2~4차(5/28·6/4·6/11) 전처치 유지 하 무증상으로 재투여 양성 아님' },
      ],
      Probable: [
        { state: 'ok', note: 'Daratumumab 1차 정맥 주입 중 2시간 5분 뒤 급성 발열·오한 발현' },
        { state: 'ok', note: '1차 특이 IRR(37%) 양상과 부합해 병용약·기저질환 단독 가능성은 낮음' },
        { state: 'ok', note: '투여 종료 및 수액·트라마돌 처치 후 회복' },
        { state: 'ok', note: '동일 조건 무전처치 재투여 양성 정보 없음 (2~4차 표준 전처치 완료)' },
      ],
      Possible: [
        { state: 'ok', note: '시간적·약물학적 인과관계 타당' },
        { state: 'no', note: '주 의심약물은 다잘렉스주이나 엄격 기준 시 Velcade 설명 여지 잔존' },
        { state: 'no', note: '투여 중단 후 경과 및 회복 정보는 충분히 확인됨' },
      ],
      Unlikely: [
        { state: 'no', note: '약물과의 인과관계가 낮다고 보기 어려움 (1차 IRR 라벨 빈도 37%)' },
        { state: 'no', note: '질병·타 약물만으로 완전 설명되지 않음' },
      ],
      Conditional: [
        { state: 'no', note: '비정상적 단독 실험치 사례가 아님' },
        { state: 'no', note: '핵심 투약·발현·회복 시점 확보됨' },
      ],
      Unassessable: [
        { state: 'no', note: '필수 경과 정보가 확보되어 평가 가능' },
      ],
    };
  }

  const ctx = extractCaseContext(curCase);
  const facts = deriveClinicalFacts(curCase);
  const res: Record<string, WhoCheckItem[]> = {};

  for (const cat of WHO_OFFICIAL_CATS) {
    res[cat.key] = cat.items.map(() => ({
      state: 'na',
      note: '작성·리뷰 실행 후 각 항목 사유가 자동 채워집니다.',
    }));
  }
  if (blankLike) {
    return res;
  }

  const setCategory = (catKey: string, items: Array<[EvalCheckState, string]>) => {
    const target = res[catKey];
    if (!target) return;
    items.forEach(([state, note], idx) => {
      if (target[idx]) target[idx] = { state, note };
    });
  };

  const temporalOkMsg = `${ctx.suspectNames} 투약 후 ${ctx.adrNames} 발현으로 시간적 선후관계 타당`;
  const dechallengeMsg = `${ctx.firstAction || '투약 중단·조치'} 및 ${ctx.adrActionText || '대처'} 후 ${ctx.outcomeText || '임상적으로 합당한 호전'}`;
  const concomExist = Boolean(ctx.concomNames);
  const rechallengePos = facts?.rechallengeRecurred === true;

  if (key === 'Certain') {
    setCategory('Certain', [
      ['ok', temporalOkMsg],
      ['ok', concomExist ? `병용약(${ctx.concomNames})·기저질환 배제 후 ${ctx.suspectNames} 우위` : `다른 의약품·수반질환으로 ${ctx.adrNames} 설명 불가`],
      ['ok', dechallengeMsg],
      ['ok', rechallengePos ? `${ctx.suspectNames} 재투여 시 동일 이상사례 재발 확인` : '약물학적·임상적으로 결정적 근거 충족(수동 선택 포함)'],
    ]);
    setCategory('Probable', [
      ['ok', temporalOkMsg],
      ['ok', '대체 원인 가능성 적음'],
      ['ok', dechallengeMsg],
      ['no', 'Certain 기준(결정적 근거 또는 재투여 양성)이 이미 충족됨'],
    ]);
    setCategory('Possible', [
      ['ok', temporalOkMsg],
      ['no', '타 약물·수반질환으로 설명할 수 있는 여지가 작음'],
      ['no', '투여 중단 후 경과 및 회복 정보가 충분히 확인됨'],
    ]);
    setCategory('Unlikely', [
      ['no', `${ctx.suspectNames} 투약과의 인과관계 타당`],
      ['no', '질병·타 약물만으로 설명되지 않음'],
    ]);
    setCategory('Conditional', [
      ['no', '단독 비정상 검사소견이 아닌 임상 증상 사례임'],
      ['no', '핵심 투약력·발현 시점·회복 경과 확보됨'],
    ]);
    setCategory('Unassessable', [
      ['no', '필수 투약·경과 정보가 확보되어 인과성 평가 가능'],
    ]);
  } else if (key === 'Probable') {
    setCategory('Certain', [
      ['ok', temporalOkMsg],
      [concomExist ? 'no' : 'ok', concomExist ? `병용약물(${ctx.concomNames}) 병용 중${ctx.concomNote ? ` (${ctx.concomNote})` : ''}` : '타 의약품 단독 설명 가능성 낮음'],
      ['ok', dechallengeMsg],
      ['no', facts?.rechallengeRecurred === false ? '재투여 시 재발 없음(음성)' : '재투여 양성 반응 미시행/미확인'],
    ]);
    setCategory('Probable', [
      ['ok', temporalOkMsg],
      ['ok', concomExist ? `병용약(${ctx.concomNames})·기저질환 단독 가능성 낮음` : '다른 의약품이나 수반질환 가능성 적음'],
      ['ok', dechallengeMsg],
      ['ok', facts?.rechallengeRecurred === false ? `재투여(${ctx.rechallengeText}) 시 재발 없음` : '재투여 시행 정보 없음'],
    ]);
    setCategory('Possible', [
      ['ok', temporalOkMsg],
      ['no', `주 의심약(${ctx.suspectNames}) 설명력이 우세함`],
      ['no', '투여 중단 후 회복·조치 경과 확인됨'],
    ]);
    setCategory('Unlikely', [
      ['no', `${ctx.suspectNames} 투여와 ${ctx.adrNames}의 인과관계가 낮지 않음`],
      ['no', '질병·타 약물만으로 완전 설명되지 않음'],
    ]);
    setCategory('Conditional', [
      ['no', '핵심 투약 및 발현 시점이 확인된 사례임'],
      ['no', '현재 자료로 Probable 수준 평가 가능'],
    ]);
    setCategory('Unassessable', [
      ['no', '필수 임상 경과 정보가 확보되어 판단 가능'],
    ]);
  } else if (key === 'Possible') {
    const dechallengeState: EvalCheckState =
      facts?.dechallengeImproved === true
        ? 'ok'
        : facts?.dechallengeImproved === false
          ? 'no'
          : 'na';
    const dechallengeUnknownOrNo =
      facts?.dechallengeImproved === false
        ? '투여 중단 후 호전 없음 확인'
        : '중단 반응 정보 불분명';
    setCategory('Certain', [
      ['ok', temporalOkMsg],
      ['no', concomExist ? `병용약(${ctx.concomNames}) 또는 기저질환 감별 필요` : '수반질환 등 대체 원인 완전 배제 미흡'],
      [dechallengeState, facts?.dechallengeImproved === true ? dechallengeMsg : dechallengeUnknownOrNo],
      ['no', '재투여 양성 반응 정보 없음'],
    ]);
    setCategory('Probable', [
      ['ok', temporalOkMsg],
      ['no', concomExist ? `병용약(${ctx.concomNames}) 등 대체 원인 가능성 잔존` : '다른 의약품·기저질환 배제 불완전'],
      [
        dechallengeState,
        facts?.dechallengeImproved === true
          ? dechallengeMsg
          : facts?.dechallengeImproved === false
            ? '투여 중단 후 호전 없음 확인'
            : '투여 중단 후 경과 불명확',
      ],
      ['ok', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['ok', temporalOkMsg],
      ['ok', concomExist ? `병용약(${ctx.concomNames}) 또는 기저질환에 의한 설명 가능성 공존` : '수반질환·타 요인 설명 여지 존재'],
      [
        'ok',
        facts?.dechallengeImproved === true
          ? '감별 불확실성으로 Possible 적용'
          : facts?.dechallengeImproved === false
            ? '투여 중단 후 호전 없음이 확인되어 Possible 적용'
            : '투약 중단 관련 정보 부족 또는 불분명',
      ],
    ]);
    setCategory('Unlikely', [
      ['no', '시간적 선후관계가 성립하여 인과관계 배제 어려움'],
      ['no', `${ctx.suspectNames} 원인 가능성을 배제할 수 없음`],
    ]);
    setCategory('Conditional', [
      ['no', '임상 증상과 투약 시점이 확인됨'],
      ['na', '추가 병용약·검사 자료 확인 시 상위/하위 조정 가능'],
    ]);
    setCategory('Unassessable', [
      ['no', '기본 투약·발현 정보는 확보되어 평가 가능'],
    ]);
  } else if (key === 'Unlikely') {
    setCategory('Certain', [
      ['no', '시간적 선후관계 또는 약물학적 인과관계 부적합'],
      ['no', '타 약물 또는 기저질환으로 설명 가능'],
      ['no', '투여 중단 반응과 무관'],
      ['no', '재투여 양성 근거 없음'],
    ]);
    setCategory('Probable', [
      ['no', '인과관계 타당성 부족'],
      ['no', '대체 원인 가능성이 더 높음'],
      ['no', '중단 반응 연관성 미흡'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['no', '약물과의 시간적 연관성이 낮음'],
      ['no', '다른 의약품이나 수반질환으로 충분히 설명됨'],
      ['no', '투약 중단과 무관한 경과'],
    ]);
    setCategory('Unlikely', [
      ['ok', `${ctx.suspectNames} 투약과의 인과관계가 낮아 보이는 일시적 사례`],
      ['ok', '기저질환 또는 병용약물로 타당한 설명 가능'],
    ]);
    setCategory('Conditional', [
      ['no', 'Unlikely 판정에 충분한 경과 확인'],
      ['no', '추가 검사 대기 사례 아님'],
    ]);
    setCategory('Unassessable', [
      ['no', '정보가 확보되어 평가 가능'],
    ]);
  } else if (key === 'Conditional') {
    setCategory('Certain', [
      ['na', '선후관계 추가 확인 필요'],
      ['na', '대체 원인 배제 전'],
      ['na', '중단 경과 관찰 중'],
      ['no', '재투여 정보 없음'],
    ]);
    setCategory('Probable', [
      ['na', '인과관계 추가 자료 검토 중'],
      ['na', '병용약·질환 감별 보완 필요'],
      ['na', '중단 경과 확인 필요'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['na', '시간적 관계 추가 확인 중'],
      ['na', '대체 원인 설명 여부 확인 중'],
      ['na', '중단 여부 정보 제한적'],
    ]);
    setCategory('Unlikely', [
      ['no', '인과성 배제 전 추가 자료 검토 중'],
      ['no', '타 원인만으로 단정하기 이름'],
    ]);
    setCategory('Conditional', [
      ['ok', '비정상적 임상·실험실 소견으로 추가 판정 필요'],
      ['ok', '적정한 평가를 위해 추가 자료를 검토 중인 상태'],
    ]);
    setCategory('Unassessable', [
      ['no', '보완·확인 가능한 추가 자료 존재'],
    ]);
  } else if (key === 'Unassessable') {
    setCategory('Certain', [
      ['na', '투약일·발현일 정보 부족'],
      ['na', '병용약·수반질환 감별 정보 부족'],
      ['na', '투약 중단 여부 미확인'],
      ['no', '재투여 정보 없음'],
    ]);
    setCategory('Probable', [
      ['na', '시간적 선후관계 확인 불가'],
      ['na', '대체 원인 감별 불가'],
      ['na', '중단 후 경과 미확인'],
      ['na', '재투여 정보 없음'],
    ]);
    setCategory('Possible', [
      ['na', '투약·발현 정보 불충분'],
      ['na', '병용약·기저질환 정보 불명확'],
      ['na', '중단 정보 누락'],
    ]);
    setCategory('Unlikely', [
      ['na', '정보 부족으로 배제도 단정 어려움'],
      ['na', '대체 원인 자료 불충분'],
    ]);
    setCategory('Conditional', [
      ['na', '추가 자료 확보 자체가 어려운 상태'],
      ['no', '자료 보완 가능성 제한적'],
    ]);
    setCategory('Unassessable', [
      ['ok', '필수 투약력·증상 발현일 등 핵심 정보가 불충분하여 판단 불가'],
    ]);
  }

  return res;
}

export function buildDefaultCtcaeGrades(curCase: AdrCase): CtcaeGradeCheck[] {
  const ctx = extractCaseContext(curCase);
  const ctcaeText = (curCase.evalSummary.ctcae || '').trim();
  const parsedGrade = extractCtcaeGradeNumber(ctcaeText);
  const rank = parsedGrade > 0 ? parsedGrade : ctcaeText && ctcaeText !== '미평가' ? getDerivedSeverityRank(curCase) : 0;
  const customReason = (curCase.evalSummary.ctcaeReason || '').trim();
  return CTCAE_GRADE_DEFS.map((def) => {
    const isMatch = rank > 0 && def.grade === rank;
    const reason = isMatch
      ? customReason || `현재 판정 — ${ctx.adrNames}${ctx.adrActionText ? ` (${ctx.adrActionText})` : ''}`
      : rank === 0
        ? '본문·이상반응 입력 후 판정'
        : def.grade < rank
          ? `해당 없음 (${ctx.adrNames} 처치·경과 상 Grade ${rank} 해당)`
          : def.grade === 4
            ? '해당 없음 (생명 위협·승압제/중환자 중재 미확인)'
            : '해당 없음';
    return {
      grade: def.grade,
      label: def.label,
      definition: def.definition,
      state: rank === 0 ? 'na' : isMatch ? 'ok' : 'no',
      note: reason,
    };
  });
}

const INTERVENTION_NON_ACTUAL_RE =
  /(?:하지\s*않|안\s*함|안\s*했|미시행|불필요|제외|없음|없다|없었|교육|안내|설명|발생\s*시|필요\s*시|증상\s*시|예방|지참|소지|권고|예정|고려|\bPRN\b|\bif\b|not\s+(?:given|administered|performed|indicated))/i;

function clauseHasActualUrgentLifeThreat(clause: string): boolean {
  if (SEVERE_CLAUSE_NEGATION_RE.test(clause) || INTERVENTION_NON_ACTUAL_RE.test(clause)) return false;
  if (/아나필락시스\s*쇼크|anaphylactic\s*shock/i.test(clause)) return true;
  const target = /(?:승압제|에피네프린|epinephrine|기관삽관|intubation|중환자실|\bICU\b|심폐소생|\bCPR\b)/i;
  if (!target.test(clause)) return false;
  return (
    /(?:승압제|에피네프린|epinephrine|기관삽관|intubation|중환자실|\bICU\b|심폐소생|\bCPR\b)[^.\n]{0,20}(?:투여|투약|주사|시행|적용|입실|전실|실시|수행|진행|처치|치료|사용|started|administered|given|admitted|performed)/i.test(clause) ||
    /(?:투여|시행|입실|전실|긴급)[^.\n]{0,16}(?:승압제|에피네프린|epinephrine|기관삽관|intubation|중환자실|\bICU\b|심폐소생|\bCPR\b)/i.test(clause)
  );
}

function feverDurationExceeds24Hours(clauses: string[]): boolean {
  for (const clause of clauses) {
    if (SEVERE_CLAUSE_NEGATION_RE.test(clause)) continue;
    if (/24\s*(?:시간|hr|hrs|hours?)\s*(?:초과|넘|이상\s*지속)/i.test(clause)) return true;
    for (const match of clause.matchAll(/(\d+(?:\.\d+)?)\s*(?:시간|hr|hrs|hours?)/gi)) {
      if (Number(match[1]) > 24) return true;
    }
    for (const match of clause.matchAll(/(\d+)\s*(?:일|days?)\s*(?:이상|동안|지속)/gi)) {
      if (Number(match[1]) >= 2) return true;
    }
  }
  return false;
}

/**
 * AI 응답이나 수동 입력이 없을 때 본문·표의 명시적 객관 근거만으로 CTCAE v6.0 등급을 보조 추론한다.
 * 단순 중대성 라벨('비중대' 등)만으로는 등급을 추정하지 않는다.
 */
export function inferObjectiveCtcaeFromCase(curCase: AdrCase): { grade: number; reason: string } | null {
  if (
    curCase.adrRows.some(
      (row) => row.outcome === '치명적(사망)' || row.outcome === '사망' || row.sae === '중대 (사망)',
    )
  ) {
    return { grade: 5, reason: 'CTCAE v6.0 Grade 5: 이상사례와 관련된 사망 기록' };
  }

  const detail = (curCase.detail || '').trim();
  const clauses = detail ? detail.split(CLAUSE_SPLIT_RE).map((c) => c.trim()).filter(Boolean) : [];
  const minAnc = clauses.reduce<AncReading | null>((lowest, clause) => {
    const reading = extractClauseAncReading(clause);
    return isAncBelow(reading, lowest?.value ?? Infinity) ? reading : lowest;
  }, null);

  const hasUrgentLifeThreat = clauses.some((clause) => clauseHasActualUrgentLifeThreat(clause));
  if (hasUrgentLifeThreat || (isAncBelow(minAnc, 100))) {
    return {
      grade: 4,
      reason:
        isAncBelow(minAnc, 100)
          ? 'CTCAE v6.0 호중구수 감소 Grade 4 (<100/mm³)'
          : 'CTCAE v6.0 Grade 4: 생명 위협 및 실제 긴급 중재 근거',
    };
  }

  let maxFeverTemp = 0;
  const mentionsFever =
    curCase.adrRows.some((row) => /발열|고열|fever/i.test(row.term)) || /발열|고열|fever/i.test(detail);
  if (mentionsFever && clauses.length > 0) {
    for (const clause of clauses) {
      if (SEVERE_CLAUSE_NEGATION_RE.test(clause)) continue;
      for (const match of clause.matchAll(/(?:체온|\bBT\b|발열|열)?\s*[:=]?\s*(3[7-9](?:\.\d+)?|4[0-2](?:\.\d+)?)\s*(?:℃|°C|도(?:\s|$|[,.]))/gi)) {
        const temp = Number(match[1]);
        if (Number.isFinite(temp) && temp > maxFeverTemp) maxFeverTemp = temp;
      }
    }
  }
  const feverOver24h = maxFeverTemp > 40.0 && feverDurationExceeds24Hours(clauses);
  if (feverOver24h) {
    return {
      grade: 4,
      reason: `CTCAE v6.0 발열 Grade 4 (>40.0°C · 24시간 초과 지속, ${maxFeverTemp}°C)`,
    };
  }

  const hasHospitalization = clauses.some(
    (clause) =>
      !SEVERE_CLAUSE_NEGATION_RE.test(clause) &&
      !/(?:입원[^.\n]{0,12}(?:연장|지연)|재입원)[^.\n]{0,16}(?:없|아님|불필요|배제|제외|미시행)/.test(clause) &&
      /(?:입원[^.\n]{0,12}(?:연장|지연)|재입원|입원\s*치료|역격리|reverse\s*isolation)/i.test(clause),
  );

  if ((isAncBelow(minAnc, 500)) || hasHospitalization || maxFeverTemp > 40.0) {
    return {
      grade: 3,
      reason:
        isAncBelow(minAnc, 500)
          ? 'CTCAE v6.0 호중구수 감소 Grade 3 (<500–100/mm³)'
          : maxFeverTemp > 40.0
            ? `CTCAE v6.0 발열 Grade 3 (>40.0°C · 24시간 이하, ${maxFeverTemp}°C)`
            : 'CTCAE v6.0 Grade 3: 입원·입원기간 연장 또는 격리 치료 근거',
    };
  }
  if ((isAncBelow(minAnc, 1000)) || maxFeverTemp > 39.0) {
    return {
      grade: 2,
      reason:
        isAncBelow(minAnc, 1000)
          ? 'CTCAE v6.0 호중구수 감소 Grade 2 (<1,000–500/mm³)'
          : `CTCAE v6.0 발열 Grade 2 (>39.0–40.0°C, ${maxFeverTemp}°C)`,
    };
  }
  if ((isAncBelow(minAnc, 1500)) || maxFeverTemp >= 38.0) {
    return {
      grade: 1,
      reason:
        isAncBelow(minAnc, 1500)
          ? 'CTCAE v6.0 호중구수 감소 Grade 1 (<1,500–1,000/mm³)'
          : `CTCAE v6.0 발열 Grade 1 (38.0–39.0°C, ${maxFeverTemp}°C)`,
    };
  }
  return null;
}

export function buildDefaultSaeItems(curCase: AdrCase): SaeCriterionCheck[] {
  const ctx = extractCaseContext(curCase);
  const saeRowsText = curCase.adrRows.map((r) => r.sae).join(' ');
  const ctcaeText = curCase.evalSummary.ctcae || '';
  const hasSerious =
    (/중대/.test(saeRowsText) && !/^\s*비중대\s*$/.test(saeRowsText.trim())) ||
    (/중대/.test(ctcaeText) && !/비중대/.test(ctcaeText));
  const death = /사망|생명/.test(saeRowsText);
  const hosp = /입원/.test(saeRowsText);
  const disability = /장애/.test(saeRowsText);
  const congenital = /선천/.test(saeRowsText);
  const medImportant = /의학적으로\s*중요/.test(saeRowsText) || (hasSerious && !death && !hosp && !disability && !congenital);

  const flags = [death, hosp, disability, congenital, medImportant];
  return SAE_CRITERIA_LABELS.map((label, idx) => ({
    label,
    state: flags[idx] ? 'ok' : 'no',
    note: flags[idx]
      ? `${ctx.adrNames} 경과·조치(${ctx.adrActionText || '중대 이상사례'}) 기준 해당 (15일 신속보고 검토)`
      : '해당 없음 (비중대 경과)',
  }));
}

/**
 * 본문에 ANC<500·무과립구증·역격리·G-CSF 같은 객관적 근거가 있으면
 * 비중대로 남아 있는 이상반응 행을 의학적으로 중요한 중대 이상사례로 올린다.
 */
export function reconcileAdrSeverity(c: AdrCase): AdrCase {
  if (!hasObjectiveSevereEvidence(c.detail)) return c;
  // 중대성은 사건별로 연결된 객관적 근거가 있는 행만 승격한다.
  const activeCount = c.adrRows.filter((row) => !isPlaceholderText(row.term)).length || c.adrRows.length;
  let changed = false;
  const adrRows = c.adrRows.map((row) => {
    const sae = row.sae.trim();
    if (sae && sae !== '비중대') return row;
    if (!hasObjectiveSevereEvidenceForTerm(c.detail, row.term, activeCount)) return row;
    changed = true;
    return { ...row, sae: '중대 (의학적으로 중요)' };
  });
  return changed ? { ...c, adrRows } : c;
}

/**
 * 표·본문 어디에도 중대 근거가 없는데 검토의견이 `[중대한 이상사례]`로 시작하면
 * 같은 보고서 안에서 중대성 표기와 검토의견이 충돌하므로 해당 표기만 제거한다.
 */
export function reconcileOpinionSeverity(opinion: string, c: AdrCase): string {
  const text = opinion || '';
  if (!text || !/\[\s*중대한\s*이상사례\s*\]/.test(text)) return text;
  const anySerious =
    c.adrRows.some((row) => {
      const sae = row.sae.trim();
      return Boolean(sae) && sae !== '비중대';
    }) ||
    hasObjectiveSevereEvidence(c.detail) ||
    hasNarrativeSeriousOutcome(c.detail);
  if (anySerious) return text;
  return text
    .replace(/\[\s*중대한\s*이상사례\s*\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Builds sensitivity/shift explanations displayed in RightPanel "판단 기준별 변동 조건". */
export function buildDynamicConditions(
  curCase: AdrCase,
  facts: ClinicalFactsPayload | null
): ConditionShift[] {
  if (!facts) return [];
  const ctx = extractCaseContext(curCase);
  const out: ConditionShift[] = [];
  if (ctx.concomNames) {
    out.push({
      term: `병용약(${ctx.concomNames.split(',')[0].trim()}) 상호작용·감별`,
      tip: `병용 투여된 ${ctx.concomNames} 역시 이상반응 기여 가능성이 있으면 주 의심약 단일 설명력이 낮아집니다.`,
      result: facts.rechallengeRecurred ? 'Probable (상당히 확실함) 검토' : 'Possible (가능함) 유지·하향',
    });
  }
  if (!facts.rechallengeRecurred) {
    out.push({
      term: '재투여 정보 확보 시',
      tip: '동일 의심약 재투여 시 이상사례 재발 여부가 확인되면 WHO-UMC Certain 상향 또는 Naranjo +2/-1 변동됩니다.',
      result: 'Certain 상향 또는 Unlikely 검토',
    });
  }
  if (facts.delayedAfterStop) {
    out.push({
      term: 'Dechallenge 엄격 기준',
      tip: '투약 중단 후 수일 이상 지연된 경과나 잔존 증상이 있으면 엄격 감사 기준에서는 인과성 점수를 보수적으로 판정합니다.',
      result: '엄격 규제 시 1단계 하향',
    });
  }
  return out;
}

export function formatKorSummary(items: CausalityChecklistItem[]): string {
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  const grade = total >= 12 ? 'Certain' : total >= 6 ? 'Probable' : total >= 2 ? 'Possible' : 'Unlikely';
  return `${total}점 (${grade})`;
}

export function formatNaranjoSummary(items: CausalityChecklistItem[]): string {
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  const grade = total >= 9 ? 'Definite' : total >= 5 ? 'Probable' : total >= 1 ? 'Possible' : 'Doubtful';
  return `${total}점 (${grade})`;
}

export function isInsufficientCausalityFacts(facts: ClinicalFactsPayload): boolean {
  // 시간적 선후관계가 없으면 WHO-UMC는 Unassessable이므로 한국형·Naranjo 수치 점수도 남기지 않는다.
  // 중단 후 호전만 확인된 경우에도 세 척도를 같은 정책(평가불가)으로 맞춘다.
  return facts.temporalOk === null;
}

export function formatCausalityScaleSummary(score: number, grade: string): string {
  const clean = (grade || '').trim();
  if (!clean || clean === 'Unassessable' || clean === '평가불가') {
    return '평가불가 (정보 부족)';
  }
  return `${score}점 (${clean})`;
}

/**
 * WHO-UMC 등급에 붙는 한국어 괄호 표기. 등급을 바꿀 때 괄호도 같은 뜻으로
 * 맞춰 "Unassessable (가능함)"처럼 서로 모순되는 표기가 남지 않게 한다.
 */
const WHO_KO_LABEL: Record<string, string> = {
  Certain: '확실함',
  Probable: '상당히 확실함',
  Possible: '가능함',
  Unlikely: '가능성 적음',
  Conditional: '조건부',
  Unassessable: '평가불가',
};

function whoGradeKey(value: string): string | null {
  const match = (value || '').match(/(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/i);
  return match ? match[1] : null;
}

function pairWhoGrades(evalSummary: AdrCase['evalSummary']): string[] {
  return (evalSummary.pairEvals || [])
    .map((pair) => whoGradeKey(pair.who))
    .filter((key): key is string => Boolean(key));
}

/**
 * 쌍별 한국형·Naranjo 표기를 동기화 판정 키로 바꾼다.
 * `평가불가` 쌍도 키에 포함해 `평가불가 + 4점` 혼재를 단일 점수로 오인하지 않는다.
 */
function pairScaleKey(value?: string): string | null {
  const text = (value || '').trim();
  if (!text) return null;
  if (text.includes('평가불가')) return '평가불가';
  const score = text.match(/(-?\d+)\s*점/)?.[1];
  return score ?? null;
}

function pairScaleKeys(evalSummary: AdrCase['evalSummary'], field: 'kor' | 'naranjo'): string[] {
  return (evalSummary.pairEvals || [])
    .map((pair) => pairScaleKey(pair[field]))
    .filter((key): key is string => Boolean(key));
}

/**
 * 다중 쌍 보고서에서 쌍별 등급이 서로 다르면 검토의견의 한 등급 표기가 어느
 * 쌍을 가리키는지 알 수 없다. 이때 사례 대표값으로 문장을 덮어쓰지 않는다.
 */
function canSyncDimension(
  targetKey: string,
  pairKeys: string[],
): { allowed: boolean; warning?: string } {
  if (pairKeys.length <= 1) return { allowed: true };
  const uniform = pairKeys.every((key) => key.toLowerCase() === targetKey.toLowerCase());
  if (uniform) return { allowed: true };
  return {
    allowed: false,
    warning: '쌍별 인과성 등급이 서로 달라 검토의견의 등급 표기를 자동 동기화하지 않았습니다.',
  };
}

/**
 * 표·쌍별 계산에서 확정된 최종 인과성 등급/점수와 AI가 작성한 검토의견 내
 * WHO-UMC·한국형·Naranjo 표기가 충돌하면 최종 평가표 값으로 동기화한다.
 */
export function reconcileOpinionCausality(
  opinion: string,
  evalSummary: AdrCase['evalSummary'],
): { opinion: string; warnings: string[] } {
  const original = (opinion || '').trim();
  if (!original || !evalSummary.who || evalSummary.who === '미평가') {
    return { opinion, warnings: [] };
  }
  const targetWho = shortWhoLabel(evalSummary.who);
  const warnings: string[] = [];
  let next = opinion;
  const pairWho = pairWhoGrades(evalSummary);

  if (targetWho) {
    const whoGuard = canSyncDimension(targetWho, pairWho);
    if (!whoGuard.allowed) {
      if (whoGuard.warning) warnings.push(whoGuard.warning);
    } else {
      const whoMentionRe = /\b(WHO[-\s]?UMC)\s*(?:기준상?|등급|판정|:|은|는)?\s*['"‘“]?(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(\s*\([^)'"’”]+\))?['"’”]?/gi;
      next = next.replace(whoMentionRe, (full, _prefix: string, foundGrade: string, paren?: string) => {
        if (foundGrade.toLowerCase() === targetWho.toLowerCase()) {
          if (!paren) return full;
          const targetKo = WHO_KO_LABEL[targetWho];
          if (!targetKo) return full;
          const synced = full.replace(paren, ` (${targetKo})`);
          if (synced !== full) {
            warnings.push(
              `검토의견의 WHO-UMC(${foundGrade}) 한국어 표기가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`,
            );
          }
          return synced;
        }
        warnings.push(`검토의견의 WHO-UMC(${foundGrade})가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`);
        const targetKo = WHO_KO_LABEL[targetWho];
        if (paren && targetKo) {
          return full
            .replace(new RegExp(foundGrade, 'i'), targetWho)
            .replace(paren, ` (${targetKo})`);
        }
        return full.replace(new RegExp(foundGrade, 'i'), targetWho);
      });
    }
  }

  const targetKor = (evalSummary.kor || '').trim();
  if (targetKor && targetKor !== '미평가') {
    const targetKorScore = targetKor.match(/(-?\d+)\s*점/)?.[1];
    const pairKor = pairScaleKeys(evalSummary, 'kor');
    const korGuard = canSyncDimension(
      targetKor.includes('평가불가') ? '평가불가' : targetKorScore || targetKor,
      pairKor,
    );
    if (!korGuard.allowed) {
      if (korGuard.warning) warnings.push(korGuard.warning);
    } else {
      const korMentionRe = /(한국형(?:\s*v?2\.0)?)\s*(?:체크(?:리스트)?|기준|점수|:)?\s*(-?\d+)\s*점(?:\s*\([^)]+\))?/gi;
      next = next.replace(korMentionRe, (full, label: string, foundScore: string) => {
        if (targetKor.includes('평가불가')) {
          warnings.push(`검토의견의 한국형 점수(${foundScore}점)가 최종 평가표(${targetKor})와 달라 일치시켰습니다.`);
          return `${label} ${targetKor}`;
        }
        if (targetKorScore !== undefined && foundScore !== targetKorScore) {
          warnings.push(`검토의견의 한국형 점수(${foundScore}점)가 최종 평가표(${targetKor})와 달라 일치시켰습니다.`);
          return `${label} ${targetKor}`;
        }
        return full;
      });
    }
  }

  const targetNaranjo = (evalSummary.naranjo || '').trim();
  if (targetNaranjo && targetNaranjo !== '미평가') {
    const targetNaranjoScore = targetNaranjo.match(/(-?\d+)\s*점/)?.[1];
    const pairNaranjo = pairScaleKeys(evalSummary, 'naranjo');
    const naranjoGuard = canSyncDimension(
      targetNaranjo.includes('평가불가') ? '평가불가' : targetNaranjoScore || targetNaranjo,
      pairNaranjo,
    );
    if (!naranjoGuard.allowed) {
      if (naranjoGuard.warning) warnings.push(naranjoGuard.warning);
    } else {
      const naranjoMentionRe = /(Naranjo|나란조)\s*(?:척도|알고리즘|점수|:)?\s*(-?\d+)\s*점(?:\s*\([^)]+\))?/gi;
      next = next.replace(naranjoMentionRe, (full, label: string, foundScore: string) => {
        if (targetNaranjo.includes('평가불가')) {
          warnings.push(`검토의견의 Naranjo 점수(${foundScore}점)가 최종 평가표(${targetNaranjo})와 달라 일치시켰습니다.`);
          return `${label} ${targetNaranjo}`;
        }
        if (targetNaranjoScore !== undefined && foundScore !== targetNaranjoScore) {
          warnings.push(`검토의견의 Naranjo 점수(${foundScore}점)가 최종 평가표(${targetNaranjo})와 달라 일치시켰습니다.`);
          return `${label} ${targetNaranjo}`;
        }
        return full;
      });
    }
  }

  return { opinion: next, warnings: Array.from(new Set(warnings)) };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}

/** "CTCAE G3 · 중대성(SAE) 검토" → "G3" */
export function shortCtcaeLabel(ctcaeText: string): string {
  const m = (ctcaeText || '').match(/G([1-5])/i);
  return m ? `G${m[1]}` : (ctcaeText || '').trim() || '미평가';
}

/** "4점 (Possible)" → "4점", "평가불가 (정보 부족)" → "평가불가" */
export function shortNaranjoScore(naranjoText: string): string {
  if ((naranjoText || '').includes('평가불가')) return '평가불가';
  const m = (naranjoText || '').match(/(-?\d+)\s*점/);
  return m ? `${m[1]}점` : (naranjoText || '미평가').trim();
}

/**
 * 데스크톱 백엔드(causality.rs)와 동일한 문항 가중치·WHO-UMC 기준으로 로컬 인과성을 계산한다.
 * 비Tauri 웹 폴백이나 백엔드 호출 실패 시에도 3상태(호전/비호전/미상) 점수가 정확히 일치한다.
 */
export function evaluateFactsLocalFallback(
  facts: ClinicalFactsPayload,
  p: PolicyMode,
  curCase?: AdrCase,
  existingLocked?: ExistingLockedItems,
) {
  const previousKor = existingLocked ? existingLocked.korItems : curCase?.evalSummary.korItems;
  const previousNaranjo = existingLocked ? existingLocked.naranjoItems : curCase?.evalSummary.naranjoItems;
  const korItems = mergeLockedChecklistItems(buildDefaultKorItems(facts, curCase), previousKor);
  const naranjoItems = mergeLockedChecklistItems(buildDefaultNaranjoItems(facts, curCase), previousNaranjo);
  const insufficient = isInsufficientCausalityFacts(facts);
  const kor =
    insufficient && !korItems.some((item) => item.locked)
      ? '평가불가 (정보 부족)'
      : formatKorSummary(korItems);
  const naranjo =
    insufficient && !naranjoItems.some((item) => item.locked)
      ? '평가불가 (정보 부족)'
      : formatNaranjoSummary(naranjoItems);
  const strictDowngrade = p === 'strict' && facts.delayedAfterStop;
  const who =
    facts.temporalOk === false
      ? 'Unlikely (가능성 적음)'
      : facts.temporalOk === true &&
          facts.dechallengeImproved === true &&
          facts.concomCanExplain === false &&
          facts.nonDrugExplain === false &&
          facts.rechallengeRecurred === true
        ? 'Certain (확실함)'
        : facts.temporalOk === true &&
            facts.dechallengeImproved === true &&
            !strictDowngrade &&
            facts.concomCanExplain === false &&
            facts.nonDrugExplain === false
          ? 'Probable (상당히 확실함)'
          : facts.temporalOk === true
            ? 'Possible (가능함)'
            : 'Unassessable (평가불가)';
  // causality.rs의 ctcae_summary와 같은 표기를 쓴다.
  const saeText =
    facts.saeHospitalization || facts.saeMedicallyImportant
      ? '중대성(SAE) 검토'
      : '비중대';
  const validCtcaeGrade =
    Number.isInteger(facts.ctcaeGrade) && facts.ctcaeGrade >= 1 && facts.ctcaeGrade <= 5
      ? facts.ctcaeGrade
      : 0;
  // causality.rs의 emr_label_advice와 같은 분기·문구를 쓴다.
  const emrBox =
    p === 'strict' || (!facts.firstDoseIrr && facts.rechallengeRecurred === true)
      ? '주의 경고 라벨 등록 검토 (보수적 규제 기준)'
      : facts.firstDoseIrr && facts.rechallengeRecurred !== true
        ? '영구 금기 등록 지양 → "1차 주입 특이 IRR (전처치 하 재투여 가능)" 기록'
        : '임상 경과 및 재투여 여부에 따라 알레르기 라벨 판단';
  return {
    who,
    kor,
    naranjo,
    ctcae: `CTCAE ${validCtcaeGrade ? `G${validCtcaeGrade}` : '미평가'} · ${saeText}`,
    emrBox,
    korItems,
    naranjoItems,
  };
}
