import type {
  ParityConflict,
  ParityInput,
  ParityResult,
  VerificationViolation,
} from './types';
import { comparedMention, extractWhoMentions, otherGradesNotice } from '../opinionGradeContext';

function nameMatches(text: string, name: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/\s+/g, '');
  const haystack = norm(text);
  const target = norm(name);
  if (!target) return false;
  if (haystack.includes(target)) return true;
  const base = target.replace(/\([^)]*\)/g, '').replace(/\d+(?:\.\d+)?(?:mg|mcg|g|ml|iu).*$/i, '');
  return base.length >= 2 && haystack.includes(base);
}

function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?。])\s+|(?<=[^\n])\n+/).filter((part) => part.trim());
}

/**
 * V4. Table ↔ Detail ↔ Opinion Parity: 표·본문·검토의견의 약물·중대성·결과·등급을 대조하고
 * 자동 덮어쓰기 대신 충돌 쌍과 문장을 하이라이트용으로 반환한다.
 */
export function verifyParity(input: ParityInput): ParityResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const conflicts: ParityConflict[] = [];
  const opinion = String(input.opinion ?? '');
  const adrs = input.adrRows ?? [];

  if (opinion.trim()) {
    const anySerious = adrs.some((row) => {
      const sae = String(row.sae ?? '').trim();
      return Boolean(sae) && sae !== '비중대';
    });
    if (!anySerious && /\[\s*중대한\s*이상사례\s*\]/.test(opinion)) {
      violations.push({
        code: 'V4',
        severity: 'error',
        message: '표에 중대 이상사례가 없는데 검토의견에 [중대한 이상사례] 표기가 있습니다.',
        sentence: opinion.match(/[^\n]*\[\s*중대한\s*이상사례\s*\][^\n]*/)?.[0],
      });
    }
    for (const row of adrs) {
      const term = String(row.term ?? '').trim();
      const outcome = String(row.outcome ?? '').trim();
      if (!term || !outcome) continue;
      const sentence = splitSentences(opinion).find(
        (item) => nameMatches(item, term) && /(?:회복됨|회복중|회복되지\s*않|사망)/.test(item),
      );
      if (!sentence) continue;
      const mentioned = sentence.match(/(회복되지\s*않음?|회복되지\s*않|미회복|회복중|회복됨|사망|치명적\(사망\))/)?.[1];
      if (!mentioned) continue;
      const normalizedMention = mentioned.replace(/\s+/g, '');
      const normalizedOutcome = outcome.replace(/\s+/g, '');
      const mismatch =
        (normalizedOutcome.includes('회복되지') && /회복됨|회복중/.test(normalizedMention) && !/회복되지/.test(normalizedMention))
        || (normalizedOutcome === '회복됨' && /회복중|회복되지/.test(normalizedMention))
        || (normalizedOutcome === '회복중' && /회복됨|회복되지/.test(normalizedMention))
        || (/(?:사망|치명적)/.test(normalizedOutcome) !== /(?:사망|치명적)/.test(normalizedMention));
      if (mismatch) {
        conflicts.push({
          pairKey: `${term}`, term, drug: '', field: 'outcome',
          found: mentioned, expected: outcome, sentence,
        });
        violations.push({
          code: 'V4',
          severity: 'error',
          message: `검토의견의 '${term}' 회복 결과(${mentioned})가 표(${outcome})와 다릅니다.`,
          sentence,
          pairKey: term,
        });
      }
    }
  }

  for (const pair of input.pairEvals ?? []) {
    const sentence = splitSentences(opinion).find(
      (item) => nameMatches(item, pair.drug) || nameMatches(item, pair.term),
    );
    if (!sentence) continue;
    const expectedWho = pair.who.match(/(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/i)?.[1];
    const whoFound = comparedMention(extractWhoMentions(sentence), (mention) => mention.grade.toLowerCase() === expectedWho?.toLowerCase())?.grade;
    const notice = expectedWho ? otherGradesNotice(sentence, expectedWho) : null;
    if (notice) warnings.push(`${pair.drug} — ${pair.term}: ${notice}`);
    if (whoFound && expectedWho && whoFound.toLowerCase() !== expectedWho.toLowerCase()) {
      conflicts.push({
        pairKey: `${pair.drug}::${pair.term}`, term: pair.term, drug: pair.drug, field: 'who',
        found: whoFound, expected: expectedWho, sentence,
      });
      violations.push({
        code: 'V4',
        severity: 'error',
        message: `${pair.drug} — ${pair.term}의 검토의견 등급(${whoFound})이 쌍별 평가표(${expectedWho})와 다릅니다.`,
        pairKey: `${pair.drug}::${pair.term}`,
        sentence,
      });
    }
  }
  return { code: 'V4', ok: violations.length === 0, violations, warnings, conflicts };
}

export function verifyV4Parity(input: ParityInput): ParityResult {
  return verifyParity(input);
}
