const KOREAN_PARTICLE_PREFIX_RE =
  /^(?:은|는|이|가|을|를|에|에서|에게|께|로|으로|와|과|도|만|의|부터|까지|보다|처럼|하고|이나|나)(?![가-힣])/;

/** 약물명 뒤에 붙은 한국어 조사는 이름 경계로 인정한다. */
function isBoundaryAfter(rest: string): boolean {
  if (!rest) return true;
  if (!/[\p{L}\p{N}]/u.test(rest[0])) return true;
  return KOREAN_PARTICLE_PREFIX_RE.test(rest);
}

/** 약물명 경계 일치: 부분 문자열 약물명(예: A vs AB, 새론 vs 새론플러스)을 같은 약으로 오인하지 않는다. */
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

/** 질문 문구에서 추출한 대상(`병용약 B가`)이 표의 약물명(`병용약 B`)에 조사만 붙은 형태인지 확인한다. */
export function drugNameMatchesExactOrParticle(rowDrug: string, extractedTarget: string): boolean {
  if (drugNameMatches(rowDrug, extractedTarget)) return true;
  const row = rowDrug.trim().toLowerCase();
  const target = extractedTarget.trim().toLowerCase();
  if (!row || !target.startsWith(row)) return false;
  const rest = target.slice(row.length);
  return Boolean(rest) && KOREAN_PARTICLE_PREFIX_RE.test(rest);
}

export function stripParentheticalModifiers(value: string): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/[\(（][^)）]*[\)）]/g, ' ')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const STRENGTH_TOKEN_RE = /\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|%)\b/g;

export function extractStrengthSet(value: string): string[] {
  const normalized = (value || '').normalize('NFKC').toLowerCase();
  const matches = normalized.match(STRENGTH_TOKEN_RE);
  return matches ? Array.from(new Set(matches.map((m) => m.replace(/\s+/g, '')))) : [];
}

export type DrugStrengthRelation = 'exact' | 'only_a' | 'only_b' | 'both_unspecified' | 'conflict';
export type DrugMatchKind = 'exact' | 'compatible' | 'conflict' | 'none';

/** 두 약물 표기의 명시 함량 집합 관계를 판별한다. 일부 겹침이나 서로 다른 함량은 conflict다. */
export function compareDrugStrengths(a: string, b: string): DrugStrengthRelation {
  const sA = extractStrengthSet(a);
  const sB = extractStrengthSet(b);
  if (sA.length === 0 && sB.length === 0) return 'both_unspecified';
  if (sA.length === 0) return 'only_b';
  if (sB.length === 0) return 'only_a';
  if (sA.length === sB.length && sA.every((item) => sB.includes(item))) return 'exact';
  return 'conflict';
}

/** 함량 토큰 내부 공백(`8 mg` → `8mg`)만 통일한 정규 약물명 키. */
export function canonicalDrugText(value: string): string {
  return (value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(STRENGTH_TOKEN_RE, (token) => token.replace(/\s+/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripBaseDrugName(value: string): string {
  return stripParentheticalModifiers(value || '')
    .replace(STRENGTH_TOKEN_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 동일성(exact), 한쪽 함량/수식 생략 호환(compatible), 함량 충돌(conflict), 무관(none)을 구분한다. */
export function classifyDrugMatch(a: string, b: string): DrugMatchKind {
  const rel = compareDrugStrengths(a, b);
  if (rel === 'conflict') return 'conflict';
  const canonA = canonicalDrugText(a);
  const canonB = canonicalDrugText(b);
  if (!canonA || !canonB) return 'none';
  if (canonA === canonB) return 'exact';
  const baseA = stripBaseDrugName(a);
  const baseB = stripBaseDrugName(b);
  const nameHit =
    drugNameMatches(canonA, canonB)
    || drugNameMatches(canonB, canonA)
    || (Boolean(baseA) && drugNameMatches(canonB, baseA))
    || (Boolean(baseB) && drugNameMatches(canonA, baseB))
    || (Boolean(baseA) && Boolean(baseB) && (
      baseA === baseB
      || drugNameMatches(baseA, baseB)
      || drugNameMatches(baseB, baseA)
    ));
  if (!nameHit) return 'none';
  if (rel === 'exact') return 'exact';
  return 'compatible';
}

/** exact 일치를 우선 반환하고, 없을 때만 compatible 후보의 정규 약물명이 유일한 경우 반환한다. */
export function resolveUniqueDrugMatch<T>(
  items: readonly T[],
  targetDrug: string,
  getDrug: (item: T) => string,
): T[] {
  if (!targetDrug?.trim()) return [];
  const exact = items.filter((item) => classifyDrugMatch(getDrug(item), targetDrug) === 'exact');
  if (exact.length > 0) return exact;
  const compatible = items.filter((item) => classifyDrugMatch(getDrug(item), targetDrug) === 'compatible');
  if (compatible.length === 0) return [];
  const distinctDrugs = new Set(compatible.map((item) => canonicalDrugText(getDrug(item))));
  return distinctDrugs.size === 1 ? compatible : [];
}

export function strengthsCompatible(a: string, b: string): boolean {
  const sA = extractStrengthSet(a);
  const sB = extractStrengthSet(b);
  if (sA.length === 0 || sB.length === 0) return true;
  return sA.some((item) => sB.includes(item));
}

function nonNumericNameTokens(drug?: string): string[] {
  return stripParentheticalModifiers(drug || '')
    .replace(STRENGTH_TOKEN_RE, ' ')
    .split(/[\s,;/·()[\]+-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 1 && !/^\d+(?:\.\d+)?$/.test(token));
}

/**
 * 절 안에서 대상 약물·타 약물이 유니코드 단어 경계 및 함량 호환성을 만족하며 언급됐는지 판별한다.
 * 부분 문자열 일치나 최장 일치를 쓰지 않고, 양쪽 모두 맞거나 모호하면 `'none'`으로 보류한다.
 */
export function drugMentionedInClause(
  text: string,
  targetDrug?: string,
  otherDrugs: readonly string[] = [],
): 'match' | 'other' | 'none' {
  const hay = (text || '').normalize('NFKC').toLowerCase();
  if (!hay.trim()) return 'none';
  const target = (targetDrug || '').trim();
  const targetTokens = nonNumericNameTokens(target);
  const otherEntries = otherDrugs
    .map((drug) => ({ drug: drug.trim(), tokens: nonNumericNameTokens(drug) }))
    .filter((entry) => entry.drug && entry.tokens.length > 0);
  if (targetTokens.length === 0 && otherEntries.length === 0) return 'none';

  const shared = new Set(targetTokens.filter((t) => otherEntries.some((o) => o.tokens.includes(t))));
  const uniqueTarget = targetTokens.filter((t) => !shared.has(t));

  const matchesSingle = (drug: string, tokens: string[], uniqueTokens: string[]) => {
    if (tokens.length === 0) return false;
    if (uniqueTokens.length === 0) {
      // 이름 토큰이 다른 약(예: 함량만 다른 제제)과 같으면 함량까지 확인한다.
      if (!strengthsCompatible(hay, drug)) return false;
      const base = stripParentheticalModifiers(drug).replace(STRENGTH_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
      return drugNameMatches(hay, drug) || (Boolean(base) && drugNameMatches(hay, base));
    }
    return uniqueTokens.some((token) => drugNameMatches(hay, token));
  };

  const targetMatched = target ? matchesSingle(target, targetTokens, uniqueTarget) : false;
  const otherMatched = otherEntries.some((entry) => {
    const uniqueOther = entry.tokens.filter((t) => !targetTokens.includes(t));
    return matchesSingle(entry.drug, entry.tokens, uniqueOther);
  });

  if (targetMatched && !otherMatched) return 'match';
  if (otherMatched && !targetMatched) return 'other';
  return 'none';
}
