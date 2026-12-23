const PLACEHOLDER_STRINGS = new Set([
  '',
  '이상반응 입력',
  '의심약명',
  '병용약명',
  '투여 목적 입력',
]);

/** 값을 적지 않고 비웠거나 모른다고만 적은 칸. */
export function isUnknownText(value: string): boolean {
  return /^(?:확인되지\s*않음|확인\s*불가|알\s*수\s*없음?|미상|모름|불명|unknown|n\/a|not\s*(?:known|available)|-+)?$/i.test(value.trim());
}

export function isPlaceholderText(val?: string | null): boolean {
  return PLACEHOLDER_STRINGS.has((val ?? '').trim());
}
