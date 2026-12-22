import { KAERS_SAE_OPTS } from '../constants/kaers';

const SERIOUS_KIND_OPTIONS: ReadonlyArray<[RegExp, (typeof KAERS_SAE_OPTS)[number]]> = [
  [/사망/, '중대 (사망)'], [/생명/, '중대 (생명위협)'], [/입원/, '중대 (입원/연장)'],
  [/장애/, '중대 (장애/기능저하)'], [/기형|선천/, '중대 (선천적 기형)'],
];

/**
 * AI가 '중대 (입원)'처럼 선택지 모양으로 적은 값만 선택지에 맞춘다.
 * '중대하지 않음'·'입원하지 않음' 같은 서술은 뜻을 추측하지 않고 비워 둔 채 확인을 부탁한다.
 */
export function normalizeSae(raw: unknown, warnings: string[], label: string): string {
  const options = KAERS_SAE_OPTS as readonly string[];
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || options.includes(s)) return s;
  if (options.includes(`중대 (${s})`)) return `중대 (${s})`;
  if (/^비중대(?![가-힣])/.test(s)) return '비중대';
  const serious = /^중대(?![가-힣])/.test(s);
  if (!serious || /확인/.test(s)) warnings.push(`이상반응 "${label}" 중대성("${s}") 확인 필요`);
  return serious ? SERIOUS_KIND_OPTIONS.find(([kind]) => kind.test(s))?.[1] ?? '중대 (의학적으로 중요)' : '';
}
