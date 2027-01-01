import { matchDrugMentionInSentence } from '../utils/drugNameMatch';
import { stripSpaces } from '../utils/drugStructure';
import type { ParsedOpinionMentions, ScaleMention, WhoMention } from './opinionGradeParser';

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

/** 문장 속 약물·이상반응 귀속 결과를 유일 대상·총괄 결론·명시적 타 약·모호함으로 구분한다. */
export function resolveSentencePairAttribution<T extends { drug: string; term: string }>(
  sentence: string,
  pairs: readonly T[],
): SentencePairAttribution<T> {
  if (pairs.length === 0) return { kind: 'case_conclusion' };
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
  const resolved = pick(matches.filter((m) => m.termMatch && m.exactDrug))
    ?? pick(matches.filter((m) => m.termMatch && m.drugMatch))
    ?? pick(matches.filter((m) => m.exactDrug))
    ?? pick(matches.filter((m) => m.drugMatch));
  if (resolved) return resolved;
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
  if (termOnly.length === 1) return { kind: 'pair', pair: termOnly[0].pair };
  if (termOnly.length === 0 || termOnly.length === pairs.length) return { kind: 'case_conclusion' };
  return { kind: 'ambiguous' };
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
