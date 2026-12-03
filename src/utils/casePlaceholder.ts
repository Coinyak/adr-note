const PLACEHOLDER_STRINGS = new Set([
  '',
  '이상반응 입력',
  '의심약명',
  '병용약명',
  '투여 목적 입력',
]);

export function isPlaceholderText(val?: string | null): boolean {
  return PLACEHOLDER_STRINGS.has((val ?? '').trim());
}
