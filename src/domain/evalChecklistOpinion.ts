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
        found = `${grade}${paren}`;
        reason = `검토의견의 WHO-UMC(${grade}${paren}) 한국어 표기가 최종 평가표(${targetWho})와 다릅니다.`;
        return replaceParen(input, ` (${targetKo})`);
      }
      found = `${grade}${paren ?? ''}`;
      reason = `검토의견의 WHO-UMC(${grade})가 최종 평가표(${targetWho})와 다릅니다.`;
      const replaced = replaceGrade(input);
      return paren && targetKo ? replaceParen(replaced, ` (${targetKo})`) : replaced;
    };
    let text = sentence.replace(prefixedRe, (full, _prefix: string, grade: string, paren?: string) => applyOne(
      full,
      grade,
      paren,
      (value) => value.replace(new RegExp(grade, 'i'), targetWho),
      (value, nextParen) => value.replace(new RegExp(escapeRegex(paren ?? ''), 'i'), nextParen),
    ));
    text = text.replace(bareRe, (full, grade: string, paren?: string) => applyOne(
      full,
      grade,
      paren,
      (value) => value.replace(new RegExp(grade, 'i'), targetWho),
      (value, nextParen) => value.replace(new RegExp(escapeRegex(paren ?? ''), 'i'), nextParen),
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
    const text = sentence.replace(re, (full, label: string, score: string, grade?: string) => {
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
  const text = sentence.replace(re, (full, label: string, score: string, grade?: string) => {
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
  if (!original || !evalSummary.who || evalSummary.who === '미평가') {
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
  const original = (opinion || '').trim();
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
    const targetKorGrade = targetKor.match(/\(([^)]+)\)/)?.[1]?.trim();
    const pairKor = pairScaleKeys(evalSummary, 'kor');
    const korGuard = canSyncDimension(
      targetKor.includes('평가불가') ? '평가불가' : targetKorScore || targetKor,
      pairKor,
    );
    if (!korGuard.allowed) {
      if (korGuard.warning) warnings.push(korGuard.warning);
    } else {
      const korMentionRe = /(한국형(?:\s*v?2\.0)?)\s*(?:체크(?:리스트)?|기준|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
      next = next.replace(korMentionRe, (full, label: string, foundScore: string, foundGrade?: string) => {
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
  }

  const targetNaranjo = (evalSummary.naranjo || '').trim();
  if (targetNaranjo && targetNaranjo !== '미평가') {
    const targetNaranjoScore = targetNaranjo.match(/(-?\d+)\s*점/)?.[1];
    const targetNaranjoGrade = targetNaranjo.match(/\(([^)]+)\)/)?.[1]?.trim();
    const pairNaranjo = pairScaleKeys(evalSummary, 'naranjo');
    const naranjoGuard = canSyncDimension(
      targetNaranjo.includes('평가불가') ? '평가불가' : targetNaranjoScore || targetNaranjo,
      pairNaranjo,
    );
    if (!naranjoGuard.allowed) {
      if (naranjoGuard.warning) warnings.push(naranjoGuard.warning);
    } else {
      const naranjoMentionRe = /(Naranjo|나란조)\s*(?:척도|알고리즘|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
      next = next.replace(naranjoMentionRe, (full, label: string, foundScore: string, foundGrade?: string) => {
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
  }

  void original;
  return { opinion: next, warnings: Array.from(new Set(warnings)), conflicts: [] };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}
