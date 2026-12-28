import { deriveSaeStatus } from '../../constants/ctcaeGuideline';
import { isKeptValue } from '../../utils/kaersValues';
import type {
  ParityConflict,
  ParityInput,
  ParityResult,
  VerificationViolation,
} from './types';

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
 * V4. Table ↔ Opinion Parity: 검토의견의 중대성 표기와 회복 결과를 표와 대조한다.
 * 회복 결과는 같은 문장의 낱말이 누구의 무엇을 가리키는지 알 수 없어 안내로만 남긴다.
 * 등급은 최종 평가표가 정해진 뒤 reconcileOpinionCausality가 한 번만 대조한다.
 */
export function verifyParity(input: ParityInput): ParityResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const conflicts: ParityConflict[] = [];
  const opinion = String(input.opinion ?? '');
  const adrs = input.adrRows ?? [];

  if (opinion.trim()) {
    if (deriveSaeStatus(adrs) === 'non-serious' && /\[\s*중대한\s*이상사례\s*\]/.test(opinion)) {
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
      if (!term || !outcome || isKeptValue('outcome', outcome)) continue;
      const sentence = splitSentences(opinion).find(
        (item) => nameMatches(item, term) && /(?:회복됨|회복중|회복되지\s*않|미회복|사망|치명적\(사망\))/.test(item),
      );
      if (!sentence) continue;
      const mentioned = sentence.match(/(회복되지\s*않음?|회복되지\s*않|미회복|회복중|회복됨|사망|치명적\(사망\))/)?.[1];
      if (!mentioned) continue;
      const normalizedMention = mentioned.replace(/\s+/g, '');
      const normalizedOutcome = outcome.replace(/\s+/g, '');
      const unrecovered = (value: string) => /회복되지|미회복/.test(value);
      const mismatch =
        (unrecovered(normalizedOutcome) && /회복됨|회복중/.test(normalizedMention) && !unrecovered(normalizedMention))
        || (normalizedOutcome === '회복됨' && (/회복중/.test(normalizedMention) || unrecovered(normalizedMention)))
        || (normalizedOutcome === '회복중' && (/회복됨/.test(normalizedMention) || unrecovered(normalizedMention)))
        || (/(?:사망|치명적)/.test(normalizedOutcome) !== /(?:사망|치명적)/.test(normalizedMention));
      if (mismatch) {
        conflicts.push({
          pairKey: `${term}`, term, drug: '', field: 'outcome',
          found: mentioned, expected: outcome, sentence,
        });
        violations.push({
          code: 'V4',
          severity: 'warning',
          message: `검토의견의 '${term}' 문장에 '${mentioned}' 표현이 있고, 표의 결과는 '${outcome}'입니다. 같은 내용인지 확인하세요.`,
          sentence,
          pairKey: term,
        });
      }
    }
  }
  return { code: 'V4', ok: violations.every((item) => item.severity !== 'error'), violations, warnings, conflicts };
}
