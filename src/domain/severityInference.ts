import { extractCtcaeGradeNumber } from '../constants/ctcaeGuideline';
import type { AdrCase, CtcaeGradeCheck, SaeCriterionCheck } from '../types/adr';
import { getDerivedSeverityRank, isPlaceholderText } from './adrUpdate';
import { judgeMention } from './emrIndex/contextTagger';
import {
  CLAUSE_SPLIT_RE,
  CTCAE_GRADE_DEFS,
  SAE_CRITERIA_LABELS,
  extractCaseContext,
} from './evalContext';

const SEVERE_CLAUSE_NEGATION_RE =
  /(?:없음|없다|없었|아님|아니|배제|제외|안\s*함|안됨|미시행|불필요|negative|ruled\s*out|\bno\s+(?:agranulocytosis|reverse\s+isolation|readmission|hospitalization|death|fatal))/i;
const HISTORICAL_OR_RULEOUT_RE =
  /(?:과거\s*병?력|기왕력|과거\s*이력|과거\s*알레르기|과거에|이전\s*(?:이력|병력|에|발생|투여|복용)|phx\b|past\s*history|history\s*of|\bs\/p\b|\br\/o\b|rule\s*out|의심\s*(?:이력|병력))/i;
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
  /^\s*(?:[:=]\s*)?(<=|<|≤)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?!\d|,\d)([^\n.;,()[\]{]{0,20})?/i;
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

const SERIOUS_RECORD_RE = /무과립구증|agranulocytosis|역격리|reverse\s*isolation|재입원|입원[^.\n]{0,12}(?:연장|지연)|입원\s*(?:치료|관찰)\s*(?:필요|시행|권고)/gi;
const GCSF_ACTION_RE =
  /(?<=(?:G-?CSF|과립구\s*집락\s*자극)[^\n]{0,20})(?<!미)(?:투여|투약|시행|적용|사용|치료|started|given|administered|received)/gi;
const SERIOUS_OUTCOME_RE = /사망|생명\s*위협|생명을\s*위협|영구적\s*장애|선천성\s*기형|fatal|death|life[- ]threatening/gi;

/** 같은 절에 있는 다른 부정('이상 없었으나 재입원함')에 걸리지 않도록 언급마다 직접 붙은 표현만 본다. */
function recordsEvent(clause: string, event: RegExp): boolean {
  return !HISTORICAL_OR_RULEOUT_RE.test(clause) && [...clause.matchAll(event)].some((match) => (
    judgeMention(clause, match.index, match.index + match[0].length) === 'confirmed'
  ));
}

function clauseHasObjectiveSevereEvidence(clause: string): boolean {
  return (parseLowAncInClause(clause) && !HISTORICAL_OR_RULEOUT_RE.test(clause))
    || recordsEvent(clause, SERIOUS_RECORD_RE)
    || (/호중구|neutropenia|ANC/i.test(clause) && recordsEvent(clause, GCSF_ACTION_RE));
}

/** ANC<500·무과립구증·역격리·G-CSF·입원 연장처럼 객관적 중대성 근거가 본문에 있는지 확인한다. */
export function hasObjectiveSevereEvidence(detail: string): boolean {
  return clausesOf(detail).some(clauseHasObjectiveSevereEvidence);
}

function clausesOf(detail: string): string[] {
  return (detail || '').split(CLAUSE_SPLIT_RE).map((clause) => clause.trim()).filter(Boolean);
}

const NEUTROPENIA_TERM_RE = /호중구|중성구|무과립구|(?<!적)혈구|neutrop|agranulocyt|\banc\b/i;

/** 측정된 ANC가 500 미만이고 이 행이 호중구에 관한 것일 때만 인정한다. 다른 이상반응에는 수치를 옮겨 붙이지 않는다. */
export function hasSevereLabForTerm(detail: string, term: string): boolean {
  return NEUTROPENIA_TERM_RE.test(term)
    && clausesOf(detail).some((clause) => parseLowAncInClause(clause) && !HISTORICAL_OR_RULEOUT_RE.test(clause));
}

export function hasNarrativeSeriousOutcome(detail: string): boolean {
  return clausesOf(detail).some((clause) => recordsEvent(clause, SERIOUS_OUTCOME_RE));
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

/**
 * AI 응답이나 수동 입력이 없을 때 표의 사망 결과와 측정값(호중구 행의 ANC, 발열 행의 체온)으로만 CTCAE v6.0 등급을 계산한다.
 * '재입원'·'에피네프린' 같은 서술로 누구의 어떤 사건인지 추측해 등급을 만들지 않는다.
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
  const hasRow = (term: RegExp) => curCase.adrRows.some((row) => term.test(row.term));
  const minAnc = (hasRow(NEUTROPENIA_TERM_RE) ? clauses : []).reduce<AncReading | null>((lowest, clause) => {
    const reading = extractClauseAncReading(clause);
    return isAncBelow(reading, lowest?.value ?? Infinity) ? reading : lowest;
  }, null);

  if (isAncBelow(minAnc, 100)) {
    return { grade: 4, reason: 'CTCAE v6.0 호중구수 감소 Grade 4 (<100/mm³)' };
  }

  let maxFeverTemp = 0;
  if (hasRow(/발열|고열|fever/i)) {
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

  if (isAncBelow(minAnc, 500) || maxFeverTemp > 40.0) {
    return {
      grade: 3,
      reason:
        isAncBelow(minAnc, 500)
          ? 'CTCAE v6.0 호중구수 감소 Grade 3 (<500–100/mm³)'
          : `CTCAE v6.0 발열 Grade 3 (>40.0°C · 24시간 이하, ${maxFeverTemp}°C)`,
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

function isUnratedRow(row: AdrCase['adrRows'][number]): boolean {
  return !isPlaceholderText(row.term) && (!row.sae.trim() || row.sae.trim() === '비중대');
}

/** 측정된 ANC가 500 미만인 호중구 행만 중대로 올린다. '재입원' 같은 서술은 뜻을 추측해 값을 바꾸지 않는다. */
export function reconcileAdrSeverity(c: AdrCase): AdrCase {
  const adrRows = c.adrRows.map((row) => (isUnratedRow(row) && hasSevereLabForTerm(c.detail, row.term)
    ? { ...row, sae: '중대 (의학적으로 중요)' }
    : row));
  return adrRows.some((row, index) => row !== c.adrRows[index]) ? { ...c, adrRows } : c;
}

/** 절에 이상반응명이나 그 일부 단어가 있는지 본다. 다른 사건의 기록을 이 반응에 옮겨 붙이지 않기 위한 확인이다. */
export function clauseMentionsTerm(clause: string, term: string): boolean {
  const text = clause.toLowerCase();
  const name = term.trim().toLowerCase();
  return Boolean(name) && (text.includes(name)
    || name.split(/[\s,;/·()]+/).some((token) => token.length >= 2 && text.includes(token)));
}

/** AI가 비중대로 둔 행에 중대성 관련 서술이 있으면 원문을 그대로 보여 주는 참고 안내. 답변을 요구하지 않는다. */
export function severityRecordNotices(c: AdrCase): string[] {
  const active = c.adrRows.filter((row) => !isPlaceholderText(row.term));
  return active.filter(isUnratedRow).flatMap((row) => {
    const record = clausesOf(c.detail).find((clause) => (
      (clauseHasObjectiveSevereEvidence(clause) || hasNarrativeSeriousOutcome(clause))
      && (active.length <= 1 || clauseMentionsTerm(clause, row.term)
        || (NEUTROPENIA_TERM_RE.test(row.term) && /ANC|무과립구|agranulocyt|역격리|G-?CSF|호중구/i.test(clause)))
    ));
    return record ? [`${row.term.trim()}: 원문에 "${record}"라는 기록이 있습니다. 표의 중대성(${row.sae.trim() || '미입력'})을 볼 때 참고하세요.`] : [];
  });
}

/** 표의 이상반응이 모두 비중대인데 검토의견에 `[중대한 이상사례]`가 붙으면 해당 표기만 제거한다. 미입력 행이 있으면 두고 V4가 안내한다. */
export function reconcileOpinionSeverity(opinion: string, c: AdrCase): string {
  const text = opinion || '';
  if (!text || !/\[\s*중대한\s*이상사례\s*\]/.test(text)) return text;
  const active = c.adrRows.filter((row) => !isPlaceholderText(row.term));
  if (active.length === 0 || active.some((row) => row.sae.trim() !== '비중대')) return text;
  return text.replace(/\[\s*중대한\s*이상사례\s*\][ \t]*/g, (match, offset: number, source: string) => {
    const before = source.slice(0, offset);
    const after = source.slice(offset + match.length);
    if (!before.trim() || /(?:^|\n)[ \t]*$/.test(before) || /^[\r\n]/.test(after) || !after.trim()) return '';
    if (/[ \t]$/.test(before) || /^[ \t]/.test(after)) return '';
    return ' ';
  });
}
