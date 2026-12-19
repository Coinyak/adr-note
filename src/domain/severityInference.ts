import { extractCtcaeGradeNumber } from '../constants/ctcaeGuideline';
import type { AdrCase, CtcaeGradeCheck, SaeCriterionCheck } from '../types/adr';
import { getDerivedSeverityRank, isPlaceholderText } from './adrUpdate';
import {
  CLAUSE_SPLIT_RE,
  CTCAE_GRADE_DEFS,
  SAE_CRITERIA_LABELS,
  extractCaseContext,
} from './evalContext';

const SEVERE_CLAUSE_NEGATION_RE =
  /(?:없음|없다|없었|아님|아니|(?:배제|제외)(?!\s*(?:되지|하지\s*(?:못|않)|할\s*수\s*없|못|불가))|안\s*함|안됨|미시행|불필요|negative|ruled\s*out|\bnot\s+(?:admitted|hospitalized)\b|\bno\s+(?:admission|hospitalization|agranulocytosis|reverse\s+isolation|readmission|death|fatal))/i;
const HISTORICAL_OR_RULEOUT_RE =
  /(?:과거\s*병?력|기왕력|과거\s*이력|과거\s*알레르기|과거에|이전\s*(?:이력|병력|에|발생|투여|복용|보고|기록|평가|입원|재입원)|선행\s*(?:재?입원)|기존\s*(?:재?입원)|종전\s*(?:재?입원)|과거\s*(?:보고|기록|평가|입원|재입원)|입원\s*(?:한\s*)?(?:적|이력|병력|력)(?![가-힣])|입원\s*전(?:\s*부터|\s*에는?|\s*의)?(?![가-힣])|(?:prior|previous|past|previously)\s+(?:admission|hospitalization|hospitalized)|phx\b|past\s*history|history\s*of|\bs\/p\b|\br\/o\b|rule\s*out|의심\s*(?:이력|병력))/i;
const ANC_NEGATION_RE =
  /(?:ANC|절대\s*호중구|호중구\s*수)[^.\n,;]{0,20}(?:정상|없음|없다|없었|아님|아니|(?:배제|제외)(?!\s*(?:되지|하지\s*(?:못|않)|할\s*수\s*없|못|불가)))/i;
const UNRELATED_EVENT_CAUSE_RE =
  /(?:무관|관련\s*없|별개(?:로|의|인|이며)?|독립적(?:으로|인)?|다른\s*(?:원인|질환|수술|목적|문제)|unrelated|not\s+related)/i;
const UNRELATED_NEGATED_RE = /(?:무관하지\s*않|무관할\s*수\s*없|관련\s*없지\s*않)/i;
const PLANNED_OR_CONDITIONAL_HOSPITALIZATION_RE =
  /(?:(?:재입원|입원|입원\s*(?:치료|관찰))[^.\n]{0,20}(?:예정|계획|예약|고려|가능성|검토|필요\s*시|발생\s*시)|(?:예정|계획|예약|고려|scheduled|planned)[^.\n]{0,20}(?:재입원|입원))/i;
const ACTUAL_HOSPITALIZATION_RE =
  /(?:입원[^.\n]{0,12}(?:연장|지연)|(?:재)?입원\s*(?:하여|해|함|했다|하였다|하였음|됨|중|하다)|(?:재)?입원\s*(?:을|를)?\s*(?:하였다|했다|함|시작|받(?:았다|음)?(?![가-힣]))|입원\s*(?:치료|관찰)\s*(?:를|을)?\s*(?:받(?:았다|음)?(?![가-힣])|후|중|함|했다|하였다|시행(?:되었다|하였다|했다|함)|시행\s*중)|(?:admitted|hospitalized))/i;
const ONGOING_HOSPITALIZATION_RE = /(?:(?:재)?입원|입원)\s*(?:중|(?:하여|해|한)\s*(?:치료|관찰)?\s*중|후\s*(?:치료|관찰)?\s*중)|입원\s*(?:치료|관찰)\s*중/;
const ADMISSION_CAUSE_RE =
  /([^.\n,;]{1,40}?)\s*(?:때문에|때문|으로\s*인한|로\s*인한|으로\s*인해|로\s*인해|으로|(?<!대)로|위해|위한|목적으로|(?:이|가)?\s*있어|하여)\s*(?:재)?입원/;
const GENERIC_ADVERSE_EVENT_RE =
  /(?:이상반응|이상사례|부작용|약물\s*이상|약제\s*이상|의심약|adverse\s+(?:event|reaction|drug\s+reaction))/i;
const FAMILY_HISTORY_RE =
  /(?:어머니|아버지|부모|형제|자매|자녀|가족|배우자|mother|father|family)[^.\n]{0,16}(?:입원|복용|투여|병력|력|앓)/i;
const UNCERTAIN_OR_PLANNED_SEVERE_RE =
  /(?:의심|추정|가능성|우려|예정|계획|예약|고려|필요\s*시|발생\s*시)/;

function hasUnrelatedEventCause(clause: string): boolean {
  return UNRELATED_EVENT_CAUSE_RE.test(clause) && !UNRELATED_NEGATED_RE.test(clause);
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
  return clauseSevereEvidenceKind(clause) !== null;
}

type SevereEvidenceKind = 'hospitalization' | 'objective';

interface SevereClauseContext {
  termTokens?: string[];
}

const SEVERE_SUBCLAUSE_SPLIT_RE =
  /(?:\s*,\s+|(?:(?<=으나)|(?<=지만)|(?<=는데)|(?<=었고)|(?<=았고)|(?<=있고)|(?<=했고)|(?<=하며)|(?<=이며))\s+)/;

/** 한 문장 안의 양보·병렬 절을 나눠 과거 입원과 현재 입원이 서로를 지우지 않게 한다. */
function expandSevereClauses(text: string): string[] {
  const normalized = (text || '').replace(/[ \t]+/g, ' ').trim();
  if (!normalized) return [];
  return normalized
    .split(CLAUSE_SPLIT_RE)
    .flatMap((clause) => clause.split(SEVERE_SUBCLAUSE_SPLIT_RE))
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function mentionsTermTokens(text: string, termTokens?: string[]): boolean {
  if (!termTokens?.length) return false;
  const lower = text.toLowerCase();
  return termTokens.some((token) => lower.includes(token));
}

function trimAdmissionCause(raw: string): string {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  let cut = 0;
  for (let i = 0; i < tokens.length - 1; i += 1) {
    if (/(?:고|으나|지만|며|하여|해서|되어|하고|후)$/.test(tokens[i])) cut = i + 1;
  }
  return tokens.slice(cut).join(' ');
}

function extractAdmissionCause(clause: string): string {
  const raw = clause.match(ADMISSION_CAUSE_RE)?.[1] || '';
  return raw ? trimAdmissionCause(raw) : '';
}

function admissionCauseIsOther(cause: string, termTokens?: string[]): boolean {
  if (!cause) return false;
  if (mentionsTermTokens(cause, termTokens)) return false;
  if (GENERIC_ADVERSE_EVENT_RE.test(cause)) return false;
  return true;
}

function hasEnglishOtherAdmissionCause(clause: string, termTokens?: string[]): boolean {
  const match = clause.match(/(?:admitted|hospitalized)[^.\n]{0,20}?\bfor\s+([^,.;\n]{1,40})/i);
  if (!match) return false;
  const cause = match[1].trim();
  if (mentionsTermTokens(cause, termTokens)) return false;
  if (GENERIC_ADVERSE_EVENT_RE.test(cause)) return false;
  return true;
}

function termPrecedesAdmissionAsCause(clause: string, termTokens?: string[]): boolean {
  if (!termTokens?.length) return false;
  const admissionIndex = clause.search(/(?:재)?입원|입원\s*(?:치료|관찰)/);
  if (admissionIndex <= 0) return false;
  const prefix = clause.slice(0, admissionIndex);
  if (!mentionsTermTokens(prefix, termTokens)) return false;
  return /(?:발생|악화|심해|생겨|생기|나타나|동반|인한|때문|하여|해\s|으로\s|로\s)/.test(prefix);
}

function clauseSevereEvidenceKind(clause: string, context?: SevereClauseContext): SevereEvidenceKind | null {
  if (!clause.trim()) return null;
  if (HISTORICAL_OR_RULEOUT_RE.test(clause)) return null;
  if (FAMILY_HISTORY_RE.test(clause)) return null;
  if (hasUnrelatedEventCause(clause)) return null;
  const uncertainOrPlanned = UNCERTAIN_OR_PLANNED_SEVERE_RE.test(clause);
  if (parseLowAncInClause(clause) && !uncertainOrPlanned) return 'objective';
  const negatedTarget =
    /(?:무과립구증|agranulocytosis|역격리|reverse\s*isolation|재입원|입원[^.\n]{0,12}(?:연장|지연))[^.\n]{0,16}(?:없|아님|불필요|미시행|(?:배제|제외)(?!\s*(?:되지|하지\s*(?:못|않)|할\s*수\s*없|못|불가)))/i;
  if (negatedTarget.test(clause) || SEVERE_CLAUSE_NEGATION_RE.test(clause)) return null;
  const gcsfMention = /(?:G-?CSF|과립구\s*집락\s*자극)/i.test(clause) && /호중구|neutropenia|ANC/i.test(clause);
  const gcsfNegated = /(?:미투여|미시행|투여하지\s*(?:않|못)|투여\s*(?:않|안)|시행하지\s*(?:않|못)|시작하지\s*(?:않|못)|논의\s*중|여부|not\s+(?:given|administered|started))/i.test(clause);
  const gcsfCompleted = /(?<!미)(?:투여|시행|적용|사용|치료|투약)(?:를|을)?\s*(?:하였다|했다|함|됨|하였음|시작|중|진행|받(?:았다|음)?)|(?:started|given|administered|received)/i.test(clause);
  const gcsfRecommendOnly = /(?:예정|고려|계획|미시행|보류|예상|필요\s*시|발생\s*시|권고|권유|제안|논의|여부)/.test(clause);
  const gcsfActual = gcsfMention && !gcsfNegated && (
    gcsfCompleted
    || (!gcsfRecommendOnly && /(?:투여|시행|적용|사용|치료)/.test(clause))
  );
  const cause = extractAdmissionCause(clause);
  let hospitalization = ACTUAL_HOSPITALIZATION_RE.test(clause);
  if (hospitalization && context?.termTokens) {
    if (admissionCauseIsOther(cause, context.termTokens)) hospitalization = false;
    if (hasEnglishOtherAdmissionCause(clause, context.termTokens)) hospitalization = false;
    const ongoing = ONGOING_HOSPITALIZATION_RE.test(clause);
    const prolonged = /입원[^.\n]{0,12}(?:연장|지연)/.test(clause);
    if (hospitalization && ongoing && !prolonged) {
      const linkedByCause = Boolean(cause) && mentionsTermTokens(cause, context.termTokens);
      if (!linkedByCause && !termPrecedesAdmissionAsCause(clause, context.termTokens)) hospitalization = false;
    }
  }
  if (
    (!uncertainOrPlanned && /무과립구증|agranulocytosis/i.test(clause)) ||
    (!uncertainOrPlanned && /역격리|reverse\s*isolation/i.test(clause)) ||
    gcsfActual
  ) return 'objective';
  return hospitalization ? 'hospitalization' : null;
}

/** ANC<500·무과립구증·역격리·G-CSF·입원 연장처럼 객관적 중대성 근거가 본문에 있는지 확인한다. */
export function hasObjectiveSevereEvidence(detail: string): boolean {
  return expandSevereClauses(detail).some((clause) => clauseHasObjectiveSevereEvidence(clause));
}

function severeEvidenceKindsForTerm(detail: string, term: string, totalAdrCount: number): Set<SevereEvidenceKind> {
  const kinds = new Set<SevereEvidenceKind>();
  const text = (detail || '').trim();
  if (!text) return kinds;
  const isNeutropeniaRow = /호중구|중성구|무과립구|백혈구|혈구|neutrop|agranulocyt|anc/i.test(term);
  const termTokens = term
    .split(/[\s,;/·()]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);
  for (const clause of expandSevereClauses(text)) {
    const kind = clauseSevereEvidenceKind(clause, { termTokens });
    if (!kind) continue;
    const lowerClause = clause.toLowerCase();
    if (isNeutropeniaRow && (/ANC|무과립구|agranulocyt|역격리|G-?CSF|호중구/i.test(clause))) {
      kinds.add(kind);
      continue;
    }
    if (termTokens.some((tok) => lowerClause.includes(tok))) {
      kinds.add(kind);
      continue;
    }
    // 단일 이상반응 사례에서 원문이 특정 증상명 대신 '이상반응'으로 지칭하거나
    // 별도 문장에 입원·처치만 적힌 경우를 허용한다(다른 원인 입원은 위에서 이미 제외).
    if (totalAdrCount <= 1 && GENERIC_ADVERSE_EVENT_RE.test(clause)) {
      kinds.add(kind);
      continue;
    }
    if (totalAdrCount <= 1 && kind === 'hospitalization') kinds.add(kind);
  }
  return kinds;
}

export function hasObjectiveSevereEvidenceForTerm(detail: string, term: string, totalAdrCount: number): boolean {
  return severeEvidenceKindsForTerm(detail, term, totalAdrCount).size > 0;
}

export function hasNarrativeSeriousOutcome(detail: string): boolean {
  return expandSevereClauses(detail).some(
    (clause) =>
      !SEVERE_CLAUSE_NEGATION_RE.test(clause) &&
      !HISTORICAL_OR_RULEOUT_RE.test(clause) &&
      !FAMILY_HISTORY_RE.test(clause) &&
      (
        /(?:사망|생명\s*위협|생명을\s*위협|영구적\s*장애|지속적\s*장애|중환자실|\bICU\b|fatal|death|life[- ]threatening)/i.test(clause)
        || ACTUAL_HOSPITALIZATION_RE.test(clause)
      ),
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
  const clauses = detail
    ? expandSevereClauses(detail).filter((c) => !HISTORICAL_OR_RULEOUT_RE.test(c) && !hasUnrelatedEventCause(c))
    : [];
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
    curCase.adrRows.some((row) => /발열|고열|fever/i.test(row.term)) || clauses.some((clause) => /발열|고열|fever/i.test(clause));
  if (mentionsFever && clauses.length > 0) {
    for (const clause of clauses) {
      if (SEVERE_CLAUSE_NEGATION_RE.test(clause)) continue;
      for (const match of clause.matchAll(/(?:체온|\bBT\b|발열|열)?\s*[:=]?\s*(3[7-9](?:\.\d+)?|4[0-2](?:\.\d+)?)\s*(?:℃|°C|도(?=\s|$|[,.]))/gi)) {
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

  const activeTerms = curCase.adrRows
    .map((row) => row.term.trim())
    .filter((term) => term && !isPlaceholderText(term));
  const genericTermTokens = ['이상반응', '이상사례', '부작용', '약물 이상', '약제 이상', '의심약'];
  const hasGenericAdmission = clauses.some(
    (clause) => GENERIC_ADVERSE_EVENT_RE.test(clause)
      && clauseSevereEvidenceKind(clause, { termTokens: genericTermTokens }) === 'hospitalization',
  );
  const hasHospitalization = activeTerms.some((term) => {
    const kinds = severeEvidenceKindsForTerm(detail, term, activeTerms.length);
    if (kinds.has('hospitalization')) return true;
    return kinds.has('objective')
      && /역격리|reverse\s*isolation|무과립구증|agranulocytosis/i.test(detail);
  }) || hasGenericAdmission || (activeTerms.length === 0 && clauses.some(
    (clause) =>
      clauseSevereEvidenceKind(clause) === 'hospitalization'
      || (
        /역격리|reverse\s*isolation/i.test(clause)
        && !SEVERE_CLAUSE_NEGATION_RE.test(clause)
        && !hasUnrelatedEventCause(clause)
        && !PLANNED_OR_CONDITIONAL_HOSPITALIZATION_RE.test(clause)
      ),
  ));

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
      return Boolean(sae) && /중대/.test(sae) && !/^비중대/.test(sae);
    }) ||
    (/중대/.test(ctcaeText) && !/비중대/.test(ctcaeText));
  const death = /사망|생명/.test(saeRowsText);
  const hosp = /입원/.test(saeRowsText) && !/비중대[^·\n]*입원|입원[^·\n]*아님/.test(saeRowsText);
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

/** 본문에 ANC<500·무과립구증·역격리·G-CSF·연결된 입원 같은 객관적 근거가 있으면 비중대 행을 중대로 올린다. */
export function reconcileAdrSeverity(c: AdrCase): AdrCase {
  if (!hasObjectiveSevereEvidence(c.detail)) return c;
  const activeCount = c.adrRows.filter((row) => !isPlaceholderText(row.term)).length || c.adrRows.length;
  let changed = false;
  const adrRows = c.adrRows.map((row) => {
    const sae = row.sae.trim();
    if (sae && !/^비중대/.test(sae)) return row;
    const kinds = severeEvidenceKindsForTerm(c.detail, row.term, activeCount);
    if (kinds.size === 0) return row;
    changed = true;
    return {
      ...row,
      sae: kinds.has('objective') ? '중대 (의학적으로 중요)' : '중대 (입원/연장)',
    };
  });
  return changed ? { ...c, adrRows } : c;
}

/** 표·본문에 중대 근거가 없는데 검토의견에 `[중대한 이상사례]`가 붙으면 해당 표기만 제거한다. */
export function reconcileOpinionSeverity(opinion: string, c: AdrCase): string {
  const text = opinion || '';
  if (!text || !/\[\s*중대한\s*이상사례\s*\]/.test(text)) return text;
  const activeAdrCount = c.adrRows.filter((row) => !isPlaceholderText(row.term)).length || c.adrRows.length;
  const anySerious =
    c.adrRows.some((row) => {
      const sae = row.sae.trim();
      return Boolean(sae) && !/^비중대/.test(sae);
    }) ||
    c.adrRows.some((row) => hasObjectiveSevereEvidenceForTerm(c.detail, row.term, activeAdrCount)) ||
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
