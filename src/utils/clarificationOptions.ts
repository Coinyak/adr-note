import type { EditQuestionOption } from '../types/adr';

const DIRECT_ENTRY_PATTERNS: readonly RegExp[] = [
  /^(?:기타\s*)?\(?\s*직접\s*입력\s*\)?$/,
  /^직접\s*입력\s*(?:\(\s*기타\s*\)|기타)$/,
  /^직접\s*입력\s*(?:해|하세요|해\s*주세요|해\s*줘)?$/,
];

/** The UI owns this action; model-generated copies are not answers. */
export function isDirectEntryOption(option: EditQuestionOption): boolean {
  const normalize = (text: string) => (text ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return [option.label, option.value].some((value) => {
    const text = normalize(value);
    return Boolean(text) && DIRECT_ENTRY_PATTERNS.some((pattern) => pattern.test(text));
  });
}
