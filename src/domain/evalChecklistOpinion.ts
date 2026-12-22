import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, PairEval } from '../types/adr';
import { computeDataSufficiency } from './causalityRules';
import { comparedMention, extractWhoMentions, koreanWhoKey, otherValuesNotice, sentenceAround } from './opinionGradeContext';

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
  /** 불일치 문장을 평가자가 선택했을 때만 true로 적용한다. */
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

function applyEdits(text: string, edits: Array<{ start: number; end: number; value: string }>): string {
  if (edits.length === 0) return text;
  return [...edits]
    .sort((left, right) => right.start - left.start)
    .reduce((current, edit) => current.slice(0, edit.start) + edit.value + current.slice(edit.end), text);
}

interface FieldConflict {
  found: string;
  expected: string;
  sentence: string;
  reason: string;
}

interface FieldOutcome {
  normalizedText: string;
  appliedText: string;
  conflict?: FieldConflict;
}

function reconcileWhoText(text: string, expectedRaw: string): FieldOutcome {
  const targetWho = extractWhoKey(expectedRaw) || whoGradeKey(expectedRaw);
  if (!targetWho) return { normalizedText: text, appliedText: text };
  const targetKo = WHO_KO_LABEL[targetWho];
  const mentions = extractWhoMentions(text);
  const isTarget = (grade: string) => (whoGradeKey(grade) || grade).toLowerCase() === targetWho.toLowerCase();
  const finalMention = comparedMention(mentions, (mention) => isTarget(mention.grade));
  if (!finalMention) return { normalizedText: text, appliedText: text };
  const paren = finalMention.paren;
  const parenKey = paren ? koreanWhoKey(paren.content) : null;
  const mentionKey = whoGradeKey(finalMention.grade) || finalMention.grade;
  const parenDisplay = paren ? ` (${paren.content.trim()})` : '';
  const replaceMention = (gradeValue: string, parenContent?: string) => applyEdits(text, [
    ...(gradeValue !== finalMention.grade
      ? [{ start: finalMention.gradeStart, end: finalMention.gradeEnd, value: gradeValue }]
      : []),
    ...(paren && parenContent !== undefined && parenContent !== paren.content
      ? [{ start: paren.contentStart, end: paren.contentEnd, value: parenContent }]
      : []),
  ]);
  const sentence = sentenceAround(text, finalMention.start, finalMention.end);
  if (mentionKey.toLowerCase() === targetWho.toLowerCase()) {
    if (paren && parenKey && targetKo && parenKey !== targetWho) {
      const found = `${finalMention.grade}${parenDisplay}`;
      return {
        normalizedText: text,
        appliedText: replaceMention(finalMention.grade, targetKo),
        conflict: {
          found,
          expected: expectedRaw,
          sentence,
          reason: `검토의견의 WHO-UMC(${found}) 한국어 표기가 최종 평가표(${targetWho})와 다릅니다.`,
        },
      };
    }
    if (paren && parenKey === targetWho && targetKo && paren.content !== targetKo) {
      return { normalizedText: replaceMention(finalMention.grade, targetKo), appliedText: replaceMention(finalMention.grade, targetKo) };
    }
    return { normalizedText: text, appliedText: text };
  }
  const found = `${finalMention.grade}${parenDisplay}`;
  const reason = `검토의견의 WHO-UMC(${finalMention.grade}${paren ? ` ${paren.content.trim()}` : ''})가 최종 평가표(${targetWho})와 다릅니다.`;
  const parenFix = paren && parenKey && targetKo ? targetKo : undefined;
  return {
    normalizedText: text,
    appliedText: replaceMention(targetWho, parenFix),
    conflict: { found, expected: expectedRaw, sentence, reason },
  };
}

interface ScaleMention {
  start: number;
  end: number;
  label: string;
  score: string;
  scoreStart: number;
  grade?: string;
}

const KOR_MENTION_RE = /(한국형(?:\s*v?2\.0)?)\s*(?:체크(?:리스트)?|기준|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
const NARANJO_MENTION_RE = /(Naranjo|나란조)\s*(?:척도|알고리즘|점수|:)?\s*(-?\d+)\s*점(?:\s*\(([^)]+)\))?/gi;
const SCALE_GRADE_LABEL_RE =
  /^(?:Certain|Probable|Possible|Unlikely|Conditional|Unassessable|Definite|Doubtful|확실함|상당히\s*확실함|가능함|가능성\s*적음|평가곤란|평가불가|조건부)$/i;

function extractScaleMentions(text: string, field: 'kor' | 'naranjo'): ScaleMention[] {
  const pattern = field === 'kor' ? KOR_MENTION_RE : NARANJO_MENTION_RE;
  const mentions: ScaleMention[] = [];
  for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
    const start = match.index ?? 0;
    mentions.push({
      start,
      end: start + match[0].length,
      label: match[1],
      score: match[2],
      scoreStart: start + match[0].indexOf(match[2], match[1].length),
      ...(match[3] ? { grade: match[3] } : {}),
    });
  }
  return mentions.sort((left, right) => left.start - right.start);
}

function reconcileScaleText(text: string, field: 'kor' | 'naranjo', expectedRaw: string): FieldOutcome {
  const expected = expectedRaw.trim();
  if (!expected || expected === '미평가') return { normalizedText: text, appliedText: text };
  const expectedScore = expected.match(/(-?\d+)\s*점/)?.[1];
  const finalMention = comparedMention(extractScaleMentions(text, field), (mention) => mention.score === expectedScore);
  if (!finalMention) return { normalizedText: text, appliedText: text };
  const scaleLabel = field === 'kor' ? '한국형' : 'Naranjo';
  const sentence = sentenceAround(text, finalMention.start, finalMention.end);
  const found = `${finalMention.score}점${finalMention.grade ? ` ${finalMention.grade.trim()}` : ''}`;
  const gradeIsLabel = Boolean(finalMention.grade && SCALE_GRADE_LABEL_RE.test(finalMention.grade.trim()));
  const targetGrade = expected.match(/\(([^)]+)\)/)?.[1]?.trim();
  // 괄호 안이 등급이 아니라 근거 설명이면 점수 자리만 바꾸고 나머지 본문은 그대로 둔다.
  const appliedText = applyEdits(text, [finalMention.grade && !gradeIsLabel && expectedScore !== undefined
    ? { start: finalMention.scoreStart, end: finalMention.scoreStart + finalMention.score.length, value: expectedScore }
    : { start: finalMention.start, end: finalMention.end, value: `${finalMention.label} ${expected}` }]);
  if (expected.includes('평가불가')) {
    return {
      normalizedText: text,
      appliedText,
      conflict: {
        found,
        expected: expectedRaw,
        sentence,
        reason: `검토의견의 ${scaleLabel} 표기(${found})가 최종 평가표(${expectedRaw})와 다릅니다.`,
      },
    };
  }
  const mismatch = (expectedScore !== undefined && finalMention.score !== expectedScore)
    || Boolean(gradeIsLabel && finalMention.grade && targetGrade && finalMention.grade.trim().toLowerCase() !== targetGrade.toLowerCase());
  if (!mismatch) return { normalizedText: text, appliedText: text };
  return {
    normalizedText: text,
    appliedText,
    conflict: {
      found,
      expected: expectedRaw,
      sentence,
      reason: `검토의견의 ${scaleLabel} 표기(${found})가 최종 평가표(${expectedRaw})와 다릅니다.`,
    },
  };
}

type ScaleField = 'who' | 'kor' | 'naranjo';

function otherValuesIn(text: string, field: ScaleField, expected: string): string | null {
  if (field === 'who') {
    return otherValuesNotice('WHO-UMC', extractWhoMentions(text).map((mention) => mention.grade), extractWhoKey(expected) ?? '');
  }
  const scores = extractScaleMentions(text, field).map((mention) => `${mention.score}점`);
  return otherValuesNotice(field === 'kor' ? '한국형' : 'Naranjo', scores, `${expected.match(/(-?\d+)\s*점/)?.[1]}점`);
}

function reconcileFields(
  text: string,
  fields: ReadonlyArray<{ field: ScaleField; expected: string }>,
  apply: boolean,
): { text: string; conflicts: Array<FieldConflict & { field: ScaleField }>; notices: string[] } {
  let working = text;
  const notices: string[] = [];
  const conflicts: Array<FieldConflict & { field: ScaleField }> = [];
  for (const { field, expected } of fields) {
    if (!expected || expected === '미평가') continue;
    const outcome = field === 'who'
      ? reconcileWhoText(working, expected)
      : reconcileScaleText(working, field, expected);
    if (outcome.conflict) {
      conflicts.push({ field, ...outcome.conflict });
      if (apply) working = outcome.appliedText;
    } else {
      const notice = otherValuesIn(working, field, expected);
      if (notice) notices.push(notice);
      working = apply ? outcome.appliedText : outcome.normalizedText;
    }
  }
  return { text: working, conflicts, notices };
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
  const apply = options.apply === true;
  const warnings: string[] = [];
  const conflicts: OpinionCausalityConflict[] = [];
  const pairs = evalSummary.pairEvals || [];

  if (pairs.length > 1) {
    const mixedWho = new Set(pairWhoGrades(evalSummary)).size > 1;
    const mixedKor = new Set(pairScaleKeys(evalSummary, 'kor')).size > 1;
    const mixedNaranjo = new Set(pairScaleKeys(evalSummary, 'naranjo')).size > 1;
    if (mixedWho || mixedKor || mixedNaranjo) {
      const parts = splitSentencesKeepingSeparators(opinion).map(({ sentence, separator }) => {
        if (!sentence.trim()) return sentence + separator;
        const matched = matchPairForSentence(sentence, pairs);
        if (!matched) return sentence + separator;
        const fields: Array<{ field: ScaleField; expected: string }> = [
          { field: 'who', expected: matched.who },
          { field: 'kor', expected: matched.kor },
          { field: 'naranjo', expected: matched.naranjo },
        ];
        const detected = reconcileFields(sentence, fields, false);
        for (const conflict of detected.conflicts) {
          conflicts.push({
            pairKey: `${matched.drug}::${matched.term}`,
            term: matched.term,
            drug: matched.drug,
            field: conflict.field,
            found: conflict.found,
            expected: conflict.expected,
            sentence: conflict.sentence,
            reason: conflict.reason,
            applied: apply,
          });
          warnings.push(`${matched.drug} — ${matched.term}: ${conflict.reason}`);
        }
        warnings.push(...detected.notices.map((notice) => `${matched.drug} — ${matched.term}: ${notice}`));
        const nextSentence = apply && detected.conflicts.length > 0
          ? reconcileFields(sentence, fields, true).text
          : detected.conflicts.length === 0
            ? detected.text
            : sentence;
        return nextSentence + separator;
      });
      if (conflicts.length === 0) {
        warnings.push('쌍별 인과성 등급이 서로 달라 검토의견의 등급 표기를 자동 동기화하지 않았습니다.');
      }
      return {
        opinion: apply && conflicts.length > 0 ? parts.join('') : opinion,
        warnings: Array.from(new Set(warnings)),
        conflicts,
      };
    }
  }

  const basePair = pairs.length === 1 ? pairs[0] : undefined;
  const fields: Array<{ field: ScaleField; expected: string }> = [
    { field: 'who', expected: evalSummary.who },
    { field: 'kor', expected: evalSummary.kor },
    { field: 'naranjo', expected: evalSummary.naranjo },
  ];
  const detected = reconcileFields(opinion, fields, false);
  const finalOpinion = detected.conflicts.length === 0
    ? detected.text
    : apply
      ? reconcileFields(opinion, fields, true).text
      : opinion;
  for (const conflict of detected.conflicts) {
    conflicts.push({
      pairKey: basePair ? `${basePair.drug}::${basePair.term}` : 'case',
      term: basePair?.term || '',
      drug: basePair?.drug || '',
      field: conflict.field,
      found: conflict.found,
      expected: conflict.expected,
      sentence: conflict.sentence,
      reason: conflict.reason,
      applied: apply,
    });
    warnings.push(conflict.reason);
  }
  warnings.push(...detected.notices);
  return { opinion: finalOpinion, warnings: Array.from(new Set(warnings)), conflicts };
}

/** "Possible (가능함)" → "Possible" 처럼 등급 표기를 짧게 줄인다. */
export function shortWhoLabel(whoText: string): string {
  const key = extractWhoKey(whoText);
  return key || (whoText || '미평가').trim();
}
