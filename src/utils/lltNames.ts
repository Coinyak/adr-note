import type { AdrCase } from '../types/adr';
import { splitMeddraPhrases } from '../domain/meddraTable';
import { formatMeddraKoCode } from './ruleEngine';

type NamedCase = Pick<AdrCase, 'lltNames' | 'meddra'>;

const withoutCodes = (value: string) => value.replace(/\(\d{8}\)/g, '');
const compact = (value: string) => value.replace(/[\s,;·/]+/g, '').toLowerCase();

function resolveLlt(c: NamedCase, text: string, rowCode = ''): { llt: string; isFallback: boolean } {
  const names = c.lltNames ?? {};
  const code = /\d{8}/.exec(rowCode)?.[0];
  const phrases = splitMeddraPhrases(text);
  if (code && phrases.length <= 1) {
    const ko = Object.values(names).find((name) => name.code === code)?.ko
      ?? c.meddra.find((tag) => tag.code === code)?.ko.trim();
    return ko ? { llt: `${ko}(${code})`, isFallback: false } : { llt: formatMeddraKoCode(text, rowCode), isFallback: true };
  }
  if (!phrases.some((phrase) => names[phrase])) return { llt: '', isFallback: false };
  return {
    llt: phrases.map((phrase) => (names[phrase] ? `${names[phrase].ko}(${names[phrase].code})` : phrase)).join(', '),
    isFallback: false,
  };
}

/**
 * 표에 적힌 말의 공식 한글 LLT명과 코드. 예: `고혈압(10020772)`.
 * 한 칸에 여러 개면 쉼표로 잇고 찾지 못한 말은 적힌 그대로 둔다. 하나도 찾지 못하면 빈 글이다.
 */
export function lltText(c: NamedCase, text: string, rowCode = ''): string {
  return resolveLlt(c, text, rowCode).llt;
}

/** 적힌 말과 공식 이름이 띄어쓰기만 다른지. 같으면 두 번 적을 필요가 없다. */
export const sameAsLlt = (text: string, llt: string) => compact(withoutCodes(llt)) === compact(text);

/** 복사 글에 적을 이름. 적힌 말이 공식 이름과 다르면 함께 적는다. 예: `오심 · 구역(10028813)`. */
export function lltLabel(c: NamedCase, text: string, rowCode = ''): string {
  const { llt, isFallback } = resolveLlt(c, text, rowCode);
  if (!llt) return text;
  const trimmed = text.trim();
  if (!trimmed || sameAsLlt(trimmed, llt)) return llt;
  if (isFallback && llt.startsWith(`${trimmed} · `)) return llt;
  return `${trimmed} · ${llt}`;
}
