import { extractCtcaeGradeNumber } from '../constants/ctcaeGuideline';
import type { AdrCase, CtcaeGradeCheck, SaeCriterionCheck } from '../types/adr';
import { getDerivedSeverityRank, isPlaceholderText } from './adrUpdate';
import {
  CLAUSE_SPLIT_RE,
  CTCAE_GRADE_DEFS,
  SAE_CRITERIA_LABELS,
  extractCaseContext,
} from './evalContext';
import { isFamilyExperiencer } from './experiencerContext';

const NEGATION_FORMS =
  '(?:않(?:다|음|고|는|는다|았|았던|을|아|으면|아도|아서|는지|았는지|았다|겠|도록)?|아니(?:다|라|었|면|고|지|함|냐|야)?|아님|없(?:다|음|었|는|이|던|고|으면|어도|어)?|안\\s*(?:함|됨|했|한다|하다|하기|한|할|되|된|되고)|못\\s*(?:하|했|함|한다|하게)|불가(?!피)|불능|불필요|배제|제외|부인|거부|음성|\\bnot\\b|\\bno\\b|without|denies|denied|negative|ruled\\s*out|absent)';
const CLAUSE_NEGATION_RE = new RegExp(NEGATION_FORMS, 'i');
const SEVERE_CLAUSE_NEGATION_RE = new RegExp(
  `(?:${NEGATION_FORMS}|미시행|\\bno\\s+(?:agranulocytosis|reverse\\s+isolation|readmission|hospitalization|death|fatal))`,
  'i',
);
const HISTORICAL_OR_RULEOUT_RE =
  /(?:과거\s*병?력|기왕력|과거\s*이력|과거\s*알레르기|과거에|이전\s*(?:이력|병력|에|발생|투여|복용)|phx\b|past\s*history|history\s*of|\bs\/p\b|\br\/o\b|rule\s*out|의심\s*(?:이력|병력)|(?:재입원|입원|무과립구증|역격리)[^.\n,;]{0,12}(?:병력|과거력|기왕력)|과거\s*(?:[가-힣A-Za-z0-9]+\s*)?(?:재입원|입원|무과립구증|역격리))/i;
const ANC_NEGATION_RE = new RegExp(
  `(?:ANC|절대\\s*호중구|호중구\\s*수)[^.\\n,;]{0,20}(?:정상|없(?:음|다|었|는)|아니|배제|제외|${NEGATION_FORMS})`,
  'i',
);
// 원인·양보·시점 표현이나 다른 서술어로 넘어간 뒤의 부정·계획은 이 사건에 걸리지 않는다.
const PREDICATE_BREAK_RE =
  /[.!?。\n,;]|(?<=고|고도|며|면서|지만|으나|는데|서|후|뒤|다음|이후|하여|되어|당시|에도|에도\s불구하고)\s+|^(?:으로|로)(?:\s*인(?:해|한|하여))?\s+(?!\s*(?:진단|의심|추정|판단|보|볼|확인|생각|평가|이어|발전|진행))/;
/** 무과립구증·역격리가 아직 일어나지 않은 위험·예방·조건 표현. */
const FINDING_NOT_PRESENT_RE =
  /^(?:의|이|가|은|는|을|를)?\s*(?:(?:발생|발현|시행|실시|적용)(?:을|를|의)?\s*)?(?:고?위험(?!\s*(?:상태|수준))|예방|우려|가능성|여부|시\s|필요\s*시|예정|계획|고려|되면|하면|생기면|나타나면)/;
const NON_ACTUAL_EVENT_RE =
  /(?:고려|계획|예정|예상|가능성|가능(?:하|성)|권고|권유|상담|논의|검토|희망|원하|요청|주장|제안|우려|필요\s*(?:시|하|한|할)|발생\s*시|증상\s*시|나타나면|발생하면|하면|경우|될\s*수|할\s*수|수\s*있|여부|미상|불명|확인\s*(?:중|필요)|planned|consider|planning|\bplan\b|possible|\bcould\b|\bmay\b|\bwould\b|\bif\b|\bwhen\b|unknown|unclear)/i;
const CONDITIONAL_BEFORE_RE =
  /(?:발생\s*시|증상\s*시|필요\s*시|나타나면|발생하면|하면|되면|심해지면|경우|(?<![그이]|[았었했였났됐]을\s?)때|\bif\b|\bwhen\b|(?<=[가-힣A-Za-z)\]]\s*)(?<![즉다일동임])시)\s*$/i;
const REFERENCE_FOLLOW_RE =
  /^\s*(?:은|는|이|가|을|를|의|에\s*대한)?\s*(?:기준|정의|조건|참고치|criteria|definition|guideline)/i;
const REFERENCE_PREFIX_RE =
  /(?:참고\s*기준(?:상|으로|에\s*따르면)?|기준상?|정의|criteria|definition)\s*[:：]?\s*$/i;
const REFERENCE_CLAUSE_RE =
  /(?:재입원|입원)\s*(?:기준|정의|조건|참고치)|(?:참고\s*기준|기준상|기준|정의|criteria|definition)\s*(?:[:：]|상|에\s*따르면|은|는)\s*[^.\n,;]{0,20}(?:재입원|입원)/i;
const ACTUAL_EVENT_PREDICATE_RE =
  /(?:하였|했다|함|됨|받았|받음|시행|치료|관찰|입원\s*(?:하|함)|admitted|hospitalized)/i;
const HOSPITALIZATION_EVENT_RE = /(?:입원[^.\n]{0,12}(?:연장|지연)|재입원|입원\s*(?:치료|관찰)|readmi(?:tted|ssion)|rehospitali[sz](?:ed|ation)|hospitali[sz](?:ed|ation))/i;

function localPredicate(rest: string): string {
  return rest.split(PREDICATE_BREAK_RE)[0] ?? rest;
}

interface TargetMentionCheck {
  clause: string;
  before: string;
  rest: string;
  predicate: string;
}

/** 대상 단어의 같은 절 안에서 부정·조건·보호자·참고 기준 문맥을 확인한다. */
function firstActualTargetMention(
  clause: string,
  target: RegExp,
  extraCheck?: (mention: TargetMentionCheck) => boolean,
): boolean {
  const flags = target.flags.includes('g') ? target.flags : `${target.flags}g`;
  for (const match of clause.matchAll(new RegExp(target.source, flags))) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = clause.slice(0, start);
    const rest = clause.slice(end);
    const predicate = localPredicate(rest);
    if (CLAUSE_NEGATION_RE.test(predicate)) continue;
    if (/(?:\bno\b|\bnot\b|\bwithout\b|denies|denied|negative|ruled\s*out|absent)\s*$/i.test(before)) continue;
    if (extraCheck && !extraCheck({ clause, before, rest, predicate })) continue;
    return true;
  }
  return false;
}

function isConfirmedPatientEventMention(mention: TargetMentionCheck): boolean {
  const { clause, before, rest, predicate } = mention;
  if (NON_ACTUAL_EVENT_RE.test(predicate)) return false;
  if (CONDITIONAL_BEFORE_RE.test(before)) return false;
  if (REFERENCE_FOLLOW_RE.test(rest)) return false;
  if (REFERENCE_PREFIX_RE.test(before)) return false;
  if (REFERENCE_CLAUSE_RE.test(clause) && !ACTUAL_EVENT_PREDICATE_RE.test(predicate)) return false;
  if (isFamilyExperiencer(before)) return false;
  return true;
}

function isPresentFinding({ rest }: TargetMentionCheck): boolean {
  return !FINDING_NOT_PRESENT_RE.test(rest);
}

function clauseHasActualHospitalization(clause: string): boolean {
  if (HISTORICAL_OR_RULEOUT_RE.test(clause)) return false;
  return firstActualTargetMention(clause, HOSPITALIZATION_EVENT_RE, isConfirmedPatientEventMention);
}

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
  /^\s*(?:[:=]\s*)?(<=|<|≤)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?!\d|,\d)([^\n.;,()[\]{]{0,20})?/i;
const ANC_SUFFIX_RE = /^(?:미만|이하|까지|로|으로|에서)(?=\s|$)/;

/** ANC 표기에서 측정값과 상한(이하·미만) 표기를 구분해 읽는다. */
export function extractClauseAncReading(clause: string): AncReading | null {
  if (ANC_NEGATION_RE.test(clause)) return null;
  let best: AncReading | null = null;
  for (const match of clause.matchAll(ANC_LABEL_RE)) {
    const before = clause.slice(0, match.index ?? 0);
    if (/(?:참고\s*기준(?:상|으로|에\s*따르면)?|기준상?|기준치|참고치|정의|criteria|definition)\s*[:：]?\s*$/i.test(before)) continue;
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
  if (HISTORICAL_OR_RULEOUT_RE.test(clause)) return false;
  if (parseLowAncInClause(clause)) return true;
  if (firstActualTargetMention(clause, /(?:무과립구증|agranulocytosis)/i, isPresentFinding)) return true;
  if (firstActualTargetMention(clause, /(?:역격리|reverse\s*isolation)/i, isPresentFinding)) return true;
  if (clauseHasActualHospitalization(clause)) return true;
  const gcsfMention = /(?:G-?CSF|과립구\s*집락\s*자극)/i.test(clause) && /호중구|neutropenia|ANC/i.test(clause);
  if (!gcsfMention) return false;
  const gcsfPlanned = NON_ACTUAL_EVENT_RE.test(clause);
  if (gcsfPlanned) return false;
  const actionRegex = /(?:투여|시행|적용|사용|치료|투약)/gi;
  for (const action of clause.matchAll(actionRegex)) {
    const actionEnd = (action.index ?? 0) + action[0].length;
    const predicate = localPredicate(clause.slice(actionEnd));
    if (CLAUSE_NEGATION_RE.test(predicate)) continue;
    if (/(?:하였다|했다|함|됨|하였음|시작|중|진행|받|started|given|administered|received)/i.test(predicate)) return true;
    return true;
  }
  return false;
}

/** ANC<500·무과립구증·역격리·G-CSF·입원 연장처럼 객관적 중대성 근거가 본문에 있는지 확인한다. */
export function hasObjectiveSevereEvidence(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => clauseHasObjectiveSevereEvidence(clause));
}

export function hasObjectiveSevereEvidenceForTerm(detail: string, term: string, totalAdrCount: number): boolean {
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

export function hasNarrativeSeriousOutcome(detail: string): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some(
      (clause) =>
        !SEVERE_CLAUSE_NEGATION_RE.test(clause) &&
        !HISTORICAL_OR_RULEOUT_RE.test(clause) &&
        /(?:사망|생명\s*위협|생명을\s*위협|영구적\s*장애|선천성\s*기형|fatal|death|life[- ]threatening)/i.test(clause),
    );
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
  if (
    SEVERE_CLAUSE_NEGATION_RE.test(clause) ||
    INTERVENTION_NON_ACTUAL_RE.test(clause) ||
    HISTORICAL_OR_RULEOUT_RE.test(clause)
  ) return false;
  if (/아나필락시스\s*쇼크|anaphylactic\s*shock/i.test(clause)) return true;
  const target = /(?:승압제|에피네프린|epinephrine|기관삽관|intubation|중환자실|\bICU\b|심폐소생|\bCPR\b)/i;
  if (!target.test(clause)) return false;
  return (
    /(?:승압제|에피네프린|epinephrine|기관삽관|intubation|중환자실|\bICU\b|심폐소생|\bCPR\b)[^.\n]{0,20}(?:투여|투약|주사|시행|적용|입실|전실|실시|수행|진행|처치|치료|사용|started|administered|given|admitted|performed)/i.test(clause) ||
    /(?:투여|시행|입실|전실|긴급)[^.\n]{0,16}(?:승압제|에피네프린|epinephrine|기관삽관|intubation|중환자실|\bICU\b|심폐소생|\bCPR\b)/i.test(clause)
  );
}

const FEVER_DURATION_CONTEXT_RE = /(?:발열|고열|체온|\bBT\b|°C|℃|fever|temperature)/i;

function feverDurationExceeds24Hours(clauses: string[]): boolean {
  for (const clause of clauses) {
    if (SEVERE_CLAUSE_NEGATION_RE.test(clause)) continue;
    if (!FEVER_DURATION_CONTEXT_RE.test(clause)) continue;
    if (/24\s*(?:시간|hr|hrs|hours?)\s*(?:초과|넘)/i.test(clause)) return true;
    for (const match of clause.matchAll(/(\d+(?:\.\d+)?)\s*(?:시간|hr|hrs|hours?)/gi)) {
      if (Number(match[1]) > 24) return true;
    }
    for (const match of clause.matchAll(/(\d+)\s*(?:일|days?)\s*(?:이상|동안|지속)/gi)) {
      if (Number(match[1]) >= 2) return true;
    }
  }
  return false;
}

/** AI 응답이나 수동 입력이 없을 때 본문·표의 명시적 객관 근거만으로 CTCAE v6.0 등급을 보조 추론한다. */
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
      clauseHasActualHospitalization(clause)
      || firstActualTargetMention(clause, /(?:역격리|reverse\s*isolation)/i, isPresentFinding),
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
    curCase.adrRows.some((row) => {
      const sae = row.sae.trim();
      return Boolean(sae) && /중대/.test(sae) && !/^비중대$/.test(sae);
    }) ||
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

/** 본문에 ANC<500·무과립구증·역격리·G-CSF 같은 객관적 근거가 있으면 비중대 행을 중대로 올린다. */
export function reconcileAdrSeverity(c: AdrCase): AdrCase {
  if (!hasObjectiveSevereEvidence(c.detail)) return c;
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

/** 표·본문에 중대 근거가 없는데 검토의견에 `[중대한 이상사례]`가 붙으면 해당 표기만 제거한다. */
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
  return text.replace(/\[\s*중대한\s*이상사례\s*\][ \t]*/g, (match, offset: number, source: string) => {
    const before = source.slice(0, offset);
    const after = source.slice(offset + match.length);
    if (!before.trim() || /(?:^|\n)[ \t]*$/.test(before) || /^[\r\n]/.test(after) || !after.trim()) return '';
    if (/[ \t]$/.test(before) || /^[ \t]/.test(after)) return '';
    return ' ';
  });
}
