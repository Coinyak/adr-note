const KOREAN_PARTICLE_PREFIX_RE =
  /^(?:은|는|이|가|을|를|에|에서|에게|께|로|으로|와|과|도|만|의|부터|까지|보다|처럼|하고|이나|나)(?![가-힣])/;

/** 약물명 뒤에 붙은 한국어 조사는 이름 경계로 인정한다. */
function isBoundaryAfter(rest: string): boolean {
  if (!rest) return true;
  if (!/[\p{L}\p{N}]/u.test(rest[0])) return true;
  return KOREAN_PARTICLE_PREFIX_RE.test(rest);
}

/** 약물명 경계 일치: 부분 문자열 약물명(예: A vs AB)을 같은 약으로 오인하지 않는다. */
export function drugNameMatches(name: string, query: string): boolean {
  const value = name.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  let index = value.indexOf(needle);
  while (index >= 0) {
    const before = value.slice(0, index).slice(-1);
    const after = value.slice(index + needle.length);
    if (!/[\p{L}\p{N}]/u.test(before) && isBoundaryAfter(after)) return true;
    index = value.indexOf(needle, index + 1);
  }
  return false;
}
