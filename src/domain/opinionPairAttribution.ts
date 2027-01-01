import { matchDrugMentionInSentence } from '../utils/drugNameMatch';
import {
  buildStrengthSpans,
  canonicalDrugText,
  KOREAN_PARTICLE_PREFIX_RE,
  stripSpaces,
  WORD_CHAR_RE,
} from '../utils/drugStructure';
import { hasTopicHeaderSuffix, isAllowedIntroPrefix } from './opinionGradeContext';
import {
  parseOpinionScaleMentions,
  type ParsedOpinionMentions,
  type ScaleMention,
  type WhoMention,
} from './opinionGradeParser';

export type SentencePairAttribution<T> =
  | { kind: 'pair'; pair: T; mentionSpan?: { start: number; end: number } }
  | { kind: 'case_conclusion' }
  | { kind: 'other_drug'; mentionSpan?: { start: number; end: number } }
  | { kind: 'ambiguous' };

function normalizeName(value: string): string {
  return stripSpaces(value.toLowerCase()).replace(/[()]/g, '');
}

function nameTokens(name: string): string[] {
  const normalized = normalizeName(name);
  const base = normalized.split(/[+/,·]/)[0] ?? normalized;
  return Array.from(new Set([normalized, base, base.replace(/(\d+(?:\.\d+)?(?:mg|g|mcg|ml|iu).*)$/i, '')]))
    .filter((token) => token.length >= 2);
}

function isStrictlyContainedSpan(
  inner: { start?: number; end?: number },
  outer: { start?: number; end?: number },
): boolean {
  if (inner.start === undefined || inner.end === undefined || outer.start === undefined || outer.end === undefined) {
    return false;
  }
  return outer.start <= inner.start && outer.end >= inner.end && (outer.start < inner.start || outer.end > inner.end);
}

function isEmptyOrParticleOrIntro(rest: string): boolean {
  const trimmed = rest.trim();
  if (!trimmed || !WORD_CHAR_RE.test(trimmed) || isAllowedIntroPrefix(trimmed)) return true;
  const particle = trimmed.match(KOREAN_PARTICLE_PREFIX_RE)?.[0];
  if (!particle) return false;
  const after = trimmed.slice(particle.length).trim();
  return !after || !WORD_CHAR_RE.test(after) || isAllowedIntroPrefix(after);
}

function endsWithKoreanParticle(text: string): boolean {
  const tokens = text.trim().split(' ').filter(Boolean);
  const last = tokens[tokens.length - 1] ?? '';
  if (last.length < 2 || !WORD_CHAR_RE.test(last)) return false;
  for (let i = 1; i < last.length; i += 1) {
    const suffix = last.slice(i);
    if (suffix.match(KOREAN_PARTICLE_PREFIX_RE)?.[0] === suffix) return true;
  }
  return false;
}

function hasExplicitUnmatchedSubject(prefixText: string, anchored: boolean): boolean {
  if (isAllowedIntroPrefix(prefixText)) return false;
  if (buildStrengthSpans(prefixText).length > 0) return true;
  if (hasTopicHeaderSuffix(prefixText)) return true;
  return anchored && endsWithKoreanParticle(prefixText);
}

function textBeforeTermInPrefix(prefixText: string, tokens: readonly string[]): string {
  let norm = '';
  const origIndices: number[] = [];
  const lower = prefixText.toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    const ch = lower[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '(' || ch === ')') continue;
    norm += ch;
    origIndices.push(i);
  }
  let earliest = -1;
  for (const token of tokens) {
    const idx = norm.indexOf(token);
    if (idx >= 0 && (earliest < 0 || idx < earliest)) earliest = idx;
  }
  return earliest >= 0 ? prefixText.slice(0, origIndices[earliest]).trim() : prefixText.trim();
}

function firstScaleMentionStart(parsed: ParsedOpinionMentions, fallback: number): number {
  const starts = [
    ...parsed.who.map((m) => m.start),
    ...parsed.kor.map((m) => m.start),
    ...parsed.naranjo.map((m) => m.start),
    ...parsed.korGradeOnly.map((m) => m.start),
    ...parsed.naranjoGradeOnly.map((m) => m.start),
  ];
  return starts.length > 0 ? Math.min(...starts) : fallback;
}

/** 문장 속 약물·이상반응 귀속 결과를 유일 대상·총괄 결론·명시적 타 약·모호함으로 구분한다. */
export function resolveSentencePairAttribution<T extends { drug: string; term: string }>(
  sentence: string,
  pairs: readonly T[],
): SentencePairAttribution<T> {
  if (pairs.length === 0) return { kind: 'case_conclusion' };
  const parsed = parseOpinionScaleMentions(sentence);
  const firstStart = firstScaleMentionStart(parsed, sentence.length);
  const prefix = sentence.slice(0, firstStart);
  const prefixTrimmed = prefix.trim();
  const canonPrefix = canonicalDrugText(prefix);
  const hasAnchoredScale = parsed.who.some((m) => m.anchored)
    || parsed.kor.length > 0
    || parsed.naranjo.length > 0
    || parsed.korGradeOnly.length > 0
    || parsed.naranjoGradeOnly.length > 0;

  const sentenceNorm = normalizeName(sentence);
  const rawMatches = pairs.map((pair) => {
    const termMatch = nameTokens(pair.term).some((token) => sentenceNorm.includes(token));
    const hit = matchDrugMentionInSentence(sentence, pair.drug, pair.term);
    return { pair, termMatch, kind: hit.kind, start: hit.start, end: hit.end };
  });
  const activeDrugMatch = (m: (typeof rawMatches)[number]) => m.kind === 'exact' || m.kind === 'compatible';
  const matches = rawMatches.map((item) => {
    const shadowed = activeDrugMatch(item)
      && rawMatches.some((other) => other !== item && activeDrugMatch(other) && isStrictlyContainedSpan(item, other));
    return {
      ...item,
      exactDrug: !shadowed && item.kind === 'exact',
      drugMatch: !shadowed && activeDrugMatch(item),
      drugConflict: item.kind === 'conflict',
    };
  });
  const pick = (group: typeof matches): SentencePairAttribution<T> | null => {
    if (group.length === 1) {
      const m = group[0];
      return {
        kind: 'pair',
        pair: m.pair,
        ...(m.start !== undefined && m.end !== undefined ? { mentionSpan: { start: m.start, end: m.end } } : {}),
      };
    }
    return group.length > 1 ? { kind: 'ambiguous' } : null;
  };
  const bothResolved = pick(matches.filter((m) => m.termMatch && m.exactDrug))
    ?? pick(matches.filter((m) => m.termMatch && m.drugMatch));
  if (bothResolved) return bothResolved;

  const drugOnlyAll = matches.filter((m) => m.drugMatch);
  if (drugOnlyAll.length > 0) {
    const validDrugOnly = drugOnlyAll.filter((m) => {
      if (m.end !== undefined && m.end <= canonPrefix.length) {
        return isEmptyOrParticleOrIntro(canonPrefix.slice(m.end));
      }
      if (m.start !== undefined && m.start >= canonPrefix.length) {
        return !hasExplicitUnmatchedSubject(prefixTrimmed, hasAnchoredScale);
      }
      return true;
    });
    if (validDrugOnly.length === 0) return { kind: 'other_drug' };
    return pick(validDrugOnly.filter((m) => m.exactDrug)) ?? pick(validDrugOnly)!;
  }

  const conflict = matches.find((m) => m.drugConflict);
  if (conflict) {
    return {
      kind: 'other_drug',
      ...(conflict.start !== undefined && conflict.end !== undefined
        ? { mentionSpan: { start: conflict.start, end: conflict.end } }
        : {}),
    };
  }
  const termOnly = matches.filter((m) => m.termMatch);
  if (termOnly.length > 0) {
    const hasForeignPrefix = termOnly.some((m) => !isAllowedIntroPrefix(textBeforeTermInPrefix(prefix, nameTokens(m.pair.term))));
    // 약물 일치 없이 증상 뒤에 함량이 남으면 증상만으로 소유자를 정할 수 없다.
    if (buildStrengthSpans(prefix).length > 0) return { kind: 'ambiguous' };
    if (hasForeignPrefix) return { kind: 'other_drug' };
    if (termOnly.length === 1) return { kind: 'pair', pair: termOnly[0].pair };
    if (termOnly.length === pairs.length) return { kind: 'case_conclusion' };
    return { kind: 'ambiguous' };
  }
  if (hasExplicitUnmatchedSubject(prefixTrimmed, hasAnchoredScale)) {
    return { kind: 'other_drug' };
  }
  return { kind: 'case_conclusion' };
}

/** 문장이 가리키는 쌍. 약물 언급 범위만 대조하며, 명시된 약이 충돌하면 증상만 같은 다른 약으로 넘기지 않는다. */
export function matchPairForSentence<T extends { drug: string; term: string }>(
  sentence: string,
  pairs: readonly T[],
): T | null {
  const resolved = resolveSentencePairAttribution(sentence, pairs);
  return resolved.kind === 'pair' ? resolved.pair : null;
}

/** 문장 단위 파싱 오프셋을 전체 검토의견 문자열 기준 오프셋으로 이동한다. */
export function shiftParsedMentions(parsed: ParsedOpinionMentions, offset: number): ParsedOpinionMentions {
  const shiftWho = (m: WhoMention): WhoMention => ({
    ...m,
    start: m.start + offset,
    end: m.end + offset,
    unitStart: m.unitStart + offset,
    unitEnd: m.unitEnd + offset,
    ...(m.enPart ? { enPart: { ...m.enPart, start: m.enPart.start + offset, end: m.enPart.end + offset } } : {}),
    ...(m.koPart ? { koPart: { ...m.koPart, start: m.koPart.start + offset, end: m.koPart.end + offset } } : {}),
    ...(m.clinicalParen
      ? {
          clinicalParen: {
            ...m.clinicalParen,
            contentStart: m.clinicalParen.contentStart + offset,
            contentEnd: m.clinicalParen.contentEnd + offset,
          },
        }
      : {}),
  });
  const shiftScale = (m: ScaleMention): ScaleMention => ({
    ...m,
    start: m.start + offset,
    end: m.end + offset,
    valueStart: m.valueStart + offset,
    ...(m.paren
      ? {
          paren: {
            ...m.paren,
            contentStart: m.paren.contentStart + offset,
            contentEnd: m.paren.contentEnd + offset,
          },
        }
      : {}),
  });
  const shiftGradeOnly = (m: ParsedOpinionMentions['korGradeOnly'][number]) => ({
    ...m,
    start: m.start + offset,
    end: m.end + offset,
  });
  return {
    who: parsed.who.map(shiftWho),
    kor: parsed.kor.map(shiftScale),
    naranjo: parsed.naranjo.map(shiftScale),
    korGradeOnly: parsed.korGradeOnly.map(shiftGradeOnly),
    naranjoGradeOnly: parsed.naranjoGradeOnly.map(shiftGradeOnly),
  };
}
