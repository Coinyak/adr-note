import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, PairEval } from '../types/adr';
import { computeDataSufficiency } from './causalityRules';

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

export function isInsufficientCausalityFacts(facts: ClinicalFactsPayload): boolean {
  return computeDataSufficiency(facts) === 'insufficient';
}

export function formatCausalityScaleSummary(score: number, grade: string): string {
  const clean = (grade || '').trim();
  if (!clean || clean === 'Unassessable' || clean === '평가불가') {
    return '평가불가 (정보 부족)';
  }
  return `${score}점 (${clean})`;
}

const WHO_KO_LABEL: Record<string, string> = {
  Certain: '확실함',
  Probable: '상당히 확실함',
  Possible: '가능함',
  Unlikely: '가능성 적음',
  Conditional: '평가곤란',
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

export interface OpinionCausalityConflict {
  pairKey: string;
  term: string;
  drug: string;
  field: 'who' | 'kor' | 'naranjo';
  found: string;
  expected: string;
  sentence: string;
  reason: string;
  applied: boolean;
}

export interface ReconcileOpinionOptions {
  /** 다중 쌍에서 불일치 문장을 평가자가 선택했을 때만 true로 적용한다. */
  apply?: boolean;
}

export interface ReconcileOpinionResult {
  opinion: string;
  warnings: string[];
  conflicts: OpinionCausalityConflict[];
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '').replace(/[()]/g, '');
}

function nameTokens(name: string): string[] {
  const normalized = normalizeName(name);
  const base = normalized.split(/[+/,·]/)[0] ?? normalized;
  return Array.from(new Set([normalized, base, base.replace(/(\d+(?:\.\d+)?(?:mg|g|mcg|ml|iu).*)$/i, '')]))
    .filter((token) => token.length >= 2);
}

function matchPairForSentence(sentence: string, pairs: readonly PairEval[]): PairEval | null {
  const sentenceNorm = normalizeName(sentence);
  const matches = pairs.map((pair) => {
    const termMatch = nameTokens(pair.term).some((token) => sentenceNorm.includes(token));
    const drugMatch = nameTokens(pair.drug).some((token) => sentenceNorm.includes(token));
    return { pair, termMatch, drugMatch };
  });
  const both = matches.filter((item) => item.termMatch && item.drugMatch);
  if (both.length === 1) return both[0].pair;
  if (both.length > 1) return null;
  const partial = matches.filter((item) => item.termMatch || item.drugMatch);
  return partial.length === 1 ? partial[0].pair : null;
}

function splitSentencesKeepingSeparators(text: string): Array<{ sentence: string; separator: string }> {
  const parts: Array<{ sentence: string; separator: string }> = [];
  let last = 0;
  for (const match of text.matchAll(/(?<=[.!?。])\s+|(?<=[^\n])\n+/g)) {
    const start = match.index ?? 0;
    if (start > last) parts.push({ sentence: text.slice(last, start), separator: match[0] });
    last = start + match[0].length;
  }
  if (last < text.length) parts.push({ sentence: text.slice(last), separator: '' });
  return parts;
}

const ASSESSMENT_HISTORY_RE =
  /(?:원\s*보고자|원\s*보고|보고자|신고자|초기|최초|당시|과거|원래|종전|변경(?:했다|됨|하였다|된|전)|이전\s*(?:보고|기록|평가|판정)|보고서에는[^.\n]{0,30}(?:기재|기록)|기존\s*(?:평가|기록|보고)|기재되어\s*있었다|reporter|initial\s+(?:assessment|report)|prior\s+assessment|previously)/i;
const THIRD_PARTY_ASSESSMENT_RE =
  /(?:담당\s*의(?:사)?|주치의|협진\s*(?:의사|의료진)?|자문\s*(?:의사|의료진)?|타\s*의료진|타인|제3자|의료진|전문의|교수|선생님?|약사|간호사|[가-힣]{1,6}과\s*(?:에서는|의료진|전문의)|다른\s*(?:의사|전문가|의료진)|외부\s*(?:의사|전문가|기관)|consultant|attending|other\s+(?:physician|clinician)|third\s+party)/i;
const NON_ASSERTIVE_ASSESSMENT_RE =
  /(?:어렵|힘들|불가능|아니|못\s*(?:하|한|할|했|해)|보다는|대신|가능성\s*(?:낮|적)|어려울|반면|비교하면|만약|만일|한다면|하다면|하면|되면|으면|(?:할|했을|였을|될)\s*경우|경우에는|수[는도]?\s*있(?:으나|지만|어도)|볼\s*수\s*있|여지|있으나|있지만|(?:단정|확정|평가|판정)할\s*수\s*없|(?:단정|확정|평가|판정)(?:하)?지\s*않|(?:단정|확정|평가|판정)되지\s*않)/i;

function localAssessmentClause(sentence: string, index: number, length: number): string {
  const before = sentence.slice(0, index);
  const after = sentence.slice(index + length);
  const breakRe = /[\n;。]|(?<!\d)[.,](?!\d)|(?<=고)\s+|(?:으나|지만|는데|하며|이며|으며|되며)/g;
  let left = 0;
  for (const match of before.matchAll(breakRe)) left = (match.index ?? 0) + match[0].length;
  const right = after.search(breakRe);
  if (right < 0) return `${before.slice(left)}${sentence.slice(index, index + length)}${after}`;
  const trailingConjunction = after.slice(right).match(/^(?:으나|지만|는데|하며|이며|으며|되며)/)?.[0] || '';
  return `${before.slice(left)}${sentence.slice(index, index + length)}${after.slice(0, right + trailingConjunction.length)}`;
}

/** 원보고자·타인 평가와 초기·변경 이력 문맥의 등급 표기는 현 최종 등급으로 덮어쓰지 않는다. */
function isPreservedAssessmentContext(sentence: string, index: number, length: number): boolean {
  const clause = localAssessmentClause(sentence, index, length);
  return ASSESSMENT_HISTORY_RE.test(clause) || THIRD_PARTY_ASSESSMENT_RE.test(clause);
}

/** 같은 절 안에서 부정·조건·비교 문맥에 놓인 등급 표기는 자동 치환하지 않는다. */
function isNonAssertiveGradeContext(sentence: string, index: number, length: number): boolean {
  return NON_ASSERTIVE_ASSESSMENT_RE.test(localAssessmentClause(sentence, index, length));
}

function isProtectedGradeContext(sentence: string, index: number, length: number): boolean {
  return isPreservedAssessmentContext(sentence, index, length)
    || isNonAssertiveGradeContext(sentence, index, length);
}

/** 괄호 안이 등급명(한국어·영문)일 때만 동기화 대상으로 본다. 근거 서술 괄호는 보존한다. */
function isWhoGradeParen(paren?: string): boolean {
  if (!paren) return false;
  const inner = paren.trim().replace(/^\(/, '').replace(/\)$/, '').trim();
  return /^(?:확실함?|상당히\s*확실함?|가능함?|가능성\s*(?:적음|낮음)|평가\s*곤란|조건부|평가\s*불가|certain|probable|possible|unlikely|conditional|unassessable)$/i.test(inner);
}

function syncSentenceScale(
  sentence: string,
  field: 'who' | 'kor' | 'naranjo',
  expected: string,
): { text: string; found?: string; warning?: string; reason?: string } {
  if (field === 'who') {
    const targetWho = whoGradeKey(expected);
    if (!targetWho) return { text: sentence };
    const targetKo = WHO_KO_LABEL[targetWho];
    const prefixedRe = /\b(WHO[-\s]?UMC)\s*(?:기준상?|등급|판정|:|은|는)?\s*['"‘“]?(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(\s*\([^)'"’”]+\))?['"’”]?/gi;
    const bareRe = /(?<![A-Za-z])(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(\s*\([^)'"’”]+\))?['"’”]?(?=\s*(?:로|으로|등급|평가|판정|소견|입니다|이다|이며|이고|[.,;!?]|$))/gi;
    let found: string | undefined;
    let reason: string | undefined;
    const applyOne = (
      input: string,
      grade: string,
      paren: string | undefined,
      replaceGrade: (value: string) => string,
      replaceParen: (value: string, nextParen: string) => string,
    ): string => {
      if (grade.toLowerCase() === targetWho.toLowerCase()) {
        if (!paren || !targetKo) return input;
        if (paren.trim() === `(${targetKo})`) return input;
        if (!isWhoGradeParen(paren)) return input;
        found = `${grade}${paren}`;
        reason = `검토의견의 WHO-UMC(${grade}${paren}) 한국어 표기가 최종 평가표(${targetWho})와 다릅니다.`;
        return replaceParen(input, ` (${targetKo})`);
      }
      found = `${grade}${paren ?? ''}`;
      reason = `검토의견의 WHO-UMC(${grade})가 최종 평가표(${targetWho})와 다릅니다.`;
      const replaced = replaceGrade(input);
      return paren && targetKo && isWhoGradeParen(paren) ? replaceParen(replaced, ` (${targetKo})`) : replaced;
    };
    let text = sentence.replace(prefixedRe, (full, _prefix: string, grade: string, paren: string | undefined, offset: number, source: string) => (
      isProtectedGradeContext(source, offset, full.length)
        ? full
        : applyOne(
            full,
            grade,
            paren,
            (value) => value.replace(new RegExp(grade, 'i'), targetWho),
            (value, nextParen) => value.replace(new RegExp(escapeRegex(paren ?? ''), 'i'), nextParen),
          )
    ));
    text = text.replace(bareRe, (full, grade: string, paren: string | undefined, offset: number, source: string) => (
      isProtectedGradeContext(source, offset, full.length)
        ? full
        : applyOne(
            full,
            grade,
            paren,
            (value) => value.replace(new RegExp(grade, 'i'), targetWho),
            (value, nextParen) => value.replace(new RegExp(escapeRegex(paren ?? ''), 'i'), nextParen),
          )
    ));
    return found ? { text, found, warning: reason, reason } : { text: sentence };
  }
  if (field === 'kor') {
    const targetKor = expected.trim();
    if (!targetKor || targetKor === '미평가') return { text: sentence };
    const targetScore = targetKor.match(/(-?\d+)\s*점/)?.[1];
    const targetGrade = targetKor.match(/\(([^)]+)\)/)?.[1]?.trim();
    const re = /(한국형(?:\s*v?2\.0)?)\s*(?:체크(?:리스트)?|기준|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
    let found: string | undefined;
    let reason: string | undefined;
    const text = sentence.replace(re, (full, label: string, score: string, grade: string | undefined, offset: number, source: string) => {
      if (isProtectedGradeContext(source, offset, full.length)) return full;
      if (targetKor.includes('평가불가')) {
        found = `${score}점`;
        reason = `검토의견의 한국형 점수(${score}점)가 최종 평가표(${targetKor})와 다릅니다.`;
        return `${label} ${targetKor}`;
      }
      const mismatch = (targetScore !== undefined && score !== targetScore)
        || Boolean(grade && targetGrade && grade.trim().toLowerCase() !== targetGrade.toLowerCase());
      if (!mismatch) return full;
      found = `${score}점${grade ? ` ${grade.trim()}` : ''}`;
      reason = `검토의견의 한국형 표기(${found})가 최종 평가표(${targetKor})와 다릅니다.`;
      return `${label} ${targetKor}`;
    });
    return found ? { text, found, warning: reason, reason } : { text: sentence };
  }
  const targetNaranjo = expected.trim();
  if (!targetNaranjo || targetNaranjo === '미평가') return { text: sentence };
  const targetScore = targetNaranjo.match(/(-?\d+)\s*점/)?.[1];
  const targetGrade = targetNaranjo.match(/\(([^)]+)\)/)?.[1]?.trim();
  const re = /(Naranjo|나란조)\s*(?:척도|알고리즘|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
  let found: string | undefined;
  let reason: string | undefined;
  const text = sentence.replace(re, (full, label: string, score: string, grade: string | undefined, offset: number, source: string) => {
    if (isProtectedGradeContext(source, offset, full.length)) return full;
    if (targetNaranjo.includes('평가불가')) {
      found = `${score}점`;
      reason = `검토의견의 Naranjo 점수(${score}점)가 최종 평가표(${targetNaranjo})와 다릅니다.`;
      return `${label} ${targetNaranjo}`;
    }
    const mismatch = (targetScore !== undefined && score !== targetScore)
      || Boolean(grade && targetGrade && grade.trim().toLowerCase() !== targetGrade.toLowerCase());
    if (!mismatch) return full;
    found = `${score}점${grade ? ` ${grade.trim()}` : ''}`;
    reason = `검토의견의 Naranjo 표기(${found})가 최종 평가표(${targetNaranjo})와 다릅니다.`;
    return `${label} ${targetNaranjo}`;
  });
  return found ? { text, found, warning: reason, reason } : { text: sentence };
}

/**
 * 최종 평가표와 검토의견의 등급을 대조한다.
 * 다중 쌍은 약물·이상반응이 문장에 명시된 경우에만 그 쌍의 등급과 매핑해 불일치를
 * 문장별 충돌 카드로 제시하고, `apply: true`로 평가자가 선택할 때만 문장을 바꾼다.
 * 단일 쌍이거나 모든 쌍의 등급이 같으면 기존처럼 안전하게 동기화한다.
 */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function reconcileOpinionCausality(
  opinion: string,
  evalSummary: AdrCase['evalSummary'],
  options: ReconcileOpinionOptions = {},
): ReconcileOpinionResult {
  const original = (opinion || '').trim();
  const hasWho = Boolean(evalSummary.who && evalSummary.who !== '미평가');
  const hasKor = Boolean(evalSummary.kor && evalSummary.kor !== '미평가');
  const hasNaranjo = Boolean(evalSummary.naranjo && evalSummary.naranjo !== '미평가');
  if (!original || (!hasWho && !hasKor && !hasNaranjo)) {
    return { opinion, warnings: [], conflicts: [] };
  }
  const warnings: string[] = [];
  const conflicts: OpinionCausalityConflict[] = [];
  const pairs = evalSummary.pairEvals || [];

  // 다중 쌍 + 쌍별 등급 비균일: 문장-쌍 매핑 경고·선택 적용.
  if (pairs.length > 1) {
    const whoKeys = pairWhoGrades(evalSummary);
    const mixedWho = new Set(whoKeys).size > 1;
    const mixedKor = new Set(pairScaleKeys(evalSummary, 'kor')).size > 1;
    const mixedNaranjo = new Set(pairScaleKeys(evalSummary, 'naranjo')).size > 1;
    if (mixedWho || mixedKor || mixedNaranjo) {
      const apply = options.apply === true;
      let changed = false;
      const sentences = splitSentencesKeepingSeparators(opinion).map(({ sentence, separator }) => {
        if (!sentence.trim()) return sentence + separator;
        const matched = matchPairForSentence(sentence, pairs);
        if (!matched) return sentence + separator;
        let next = sentence;
        for (const field of ['who', 'kor', 'naranjo'] as const) {
          const expected = field === 'who' ? matched.who : field === 'kor' ? matched.kor : matched.naranjo;
          if (!expected || expected === '미평가') continue;
          const result = syncSentenceScale(next, field, expected);
          if (result.found) {
            conflicts.push({
              pairKey: `${matched.drug}::${matched.term}`,
              term: matched.term,
              drug: matched.drug,
              field,
              found: result.found,
              expected,
              sentence,
              reason: result.reason || result.warning || '',
              applied: apply,
            });
            warnings.push(`${matched.drug} — ${matched.term}: ${result.reason}`);
            if (apply) {
              next = result.text;
              changed = true;
            }
          }
        }
        return next + separator;
      });
      if (conflicts.length === 0) {
        warnings.push('쌍별 인과성 등급이 서로 달라 검토의견의 등급 표기를 자동 동기화하지 않았습니다.');
      }
      return {
        opinion: apply && changed ? sentences.join('') : opinion,
        warnings: Array.from(new Set(warnings)),
        conflicts,
      };
    }
  }

  return legacyReconcile(opinion, evalSummary);
}

function legacyReconcile(opinion: string, evalSummary: AdrCase['evalSummary']): ReconcileOpinionResult {
  const rawWho = shortWhoLabel(evalSummary.who);
  const targetWho = rawWho && rawWho !== '미평가' ? rawWho : '';
  const warnings: string[] = [];
  const pairWho = pairWhoGrades(evalSummary);
  const whoGuard = targetWho ? canSyncDimension(targetWho, pairWho) : { allowed: false };
  if (targetWho && !whoGuard.allowed && whoGuard.warning) warnings.push(whoGuard.warning);
  const targetKor = (evalSummary.kor || '').trim();
  const targetKorScore = targetKor.match(/(-?\d+)\s*점/)?.[1];
  const targetKorGrade = targetKor.match(/\(([^)]+)\)/)?.[1]?.trim();
  const pairKor = pairScaleKeys(evalSummary, 'kor');
  const korGuard = targetKor && targetKor !== '미평가'
    ? canSyncDimension(targetKor.includes('평가불가') ? '평가불가' : targetKorScore || targetKor, pairKor)
    : { allowed: false };
  if (targetKor && targetKor !== '미평가' && !korGuard.allowed && korGuard.warning) warnings.push(korGuard.warning);
  const targetNaranjo = (evalSummary.naranjo || '').trim();
  const targetNaranjoScore = targetNaranjo.match(/(-?\d+)\s*점/)?.[1];
  const targetNaranjoGrade = targetNaranjo.match(/\(([^)]+)\)/)?.[1]?.trim();
  const pairNaranjo = pairScaleKeys(evalSummary, 'naranjo');
  const naranjoGuard = targetNaranjo && targetNaranjo !== '미평가'
    ? canSyncDimension(targetNaranjo.includes('평가불가') ? '평가불가' : targetNaranjoScore || targetNaranjo, pairNaranjo)
    : { allowed: false };
  if (targetNaranjo && targetNaranjo !== '미평가' && !naranjoGuard.allowed && naranjoGuard.warning) warnings.push(naranjoGuard.warning);

  const whoMentionRe = /\b(WHO[-\s]?UMC)\s*(?:기준상?|등급|판정|:|은|는)?\s*['"‘“]?(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(\s*\([^)'"’”]+\))?['"’”]?/gi;
  const bareWhoRe = /(?<![A-Za-z])(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(\s*\([^)'"’”]+\))?['"’”]?(?=\s*(?:로|으로|등급|평가|판정|소견|입니다|이다|이며|이고|[.,;!?]|$))/gi;
  const korMentionRe = /(한국형(?:\s*v?2\.0)?)\s*(?:체크(?:리스트)?|기준|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
  const naranjoMentionRe = /(Naranjo|나란조)\s*(?:척도|알고리즘|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
  const next = splitSentencesKeepingSeparators(opinion).map(({ sentence, separator }) => {
    if (!sentence.trim()) return sentence + separator;
    let text = sentence;
    const targetKo = WHO_KO_LABEL[targetWho];
    if (targetWho && whoGuard.allowed && targetKo) {
      text = text.replace(whoMentionRe, (full, _prefix: string, foundGrade: string, paren: string | undefined, offset: number, source: string) => {
        if (isProtectedGradeContext(source, offset, full.length)) return full;
        if (foundGrade.toLowerCase() === targetWho.toLowerCase()) {
          if (!paren || !isWhoGradeParen(paren)) return full;
          const synced = full.replace(paren, ` (${targetKo})`);
          if (synced !== full) {
            warnings.push(
              `검토의견의 WHO-UMC(${foundGrade}) 한국어 표기가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`,
            );
          }
          return synced;
        }
        warnings.push(`검토의견의 WHO-UMC(${foundGrade})가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`);
        const replaced = full.replace(new RegExp(foundGrade, 'i'), targetWho);
        return paren && isWhoGradeParen(paren) ? replaced.replace(paren, ` (${targetKo})`) : replaced;
      });
      text = text.replace(bareWhoRe, (full, foundGrade: string, paren: string | undefined, offset: number, source: string) => {
        if (isProtectedGradeContext(source, offset, full.length)) return full;
        if (foundGrade.toLowerCase() === targetWho.toLowerCase()) {
          if (!paren || !isWhoGradeParen(paren)) return full;
          if (paren.trim() === `(${targetKo})`) return full;
          const synced = full.replace(paren, ` (${targetKo})`);
          if (synced !== full) {
            warnings.push(
              `검토의견의 WHO-UMC(${foundGrade}) 한국어 표기가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`,
            );
          }
          return synced;
        }
        warnings.push(`검토의견의 WHO-UMC(${foundGrade})가 최종 평가표(${targetWho})와 달라 일치시켰습니다.`);
        const replaced = full.replace(new RegExp(foundGrade, 'i'), targetWho);
        return paren && isWhoGradeParen(paren) ? replaced.replace(paren, ` (${targetKo})`) : replaced;
      });
    }
    if (targetKor && targetKor !== '미평가' && korGuard.allowed) {
      text = text.replace(korMentionRe, (full, label: string, foundScore: string, foundGrade: string | undefined, offset: number, source: string) => {
        if (isProtectedGradeContext(source, offset, full.length)) return full;
        if (targetKor.includes('평가불가')) {
          warnings.push(`검토의견의 한국형 점수(${foundScore}점)가 최종 평가표(${targetKor})와 달라 일치시켰습니다.`);
          return `${label} ${targetKor}`;
        }
        const gradeMismatch = Boolean(
          foundGrade && targetKorGrade && foundGrade.trim().toLowerCase() !== targetKorGrade.toLowerCase(),
        );
        if ((targetKorScore !== undefined && foundScore !== targetKorScore) || gradeMismatch) {
          warnings.push(`검토의견의 한국형 표기(${foundScore}점${foundGrade ? ` ${foundGrade.trim()}` : ''})가 최종 평가표(${targetKor})와 달라 일치시켰습니다.`);
          return `${label} ${targetKor}`;
        }
        return full;
      });
    }
    if (targetNaranjo && targetNaranjo !== '미평가' && naranjoGuard.allowed) {
      text = text.replace(naranjoMentionRe, (full, label: string, foundScore: string, foundGrade: string | undefined, offset: number, source: string) => {
        if (isProtectedGradeContext(source, offset, full.length)) return full;
        if (targetNaranjo.includes('평가불가')) {
          warnings.push(`검토의견의 Naranjo 점수(${foundScore}점)가 최종 평가표(${targetNaranjo})와 달라 일치시켰습니다.`);
          return `${label} ${targetNaranjo}`;
        }
        const gradeMismatch = Boolean(
          foundGrade && targetNaranjoGrade && foundGrade.trim().toLowerCase() !== targetNaranjoGrade.toLowerCase(),
        );
        if ((targetNaranjoScore !== undefined && foundScore !== targetNaranjoScore) || gradeMismatch) {
          warnings.push(`검토의견의 Naranjo 표기(${foundScore}점${foundGrade ? ` ${foundGrade.trim()}` : ''})가 최종 평가표(${targetNaranjo})와 달라 일치시켰습니다.`);
          return `${label} ${targetNaranjo}`;
        }
        return full;
      });
    }
    return text + separator;
  }).join('');
  return { opinion: next, warnings: Array.from(new Set(warnings)), conflicts: [] };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}
