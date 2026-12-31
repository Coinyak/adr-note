const KOREAN_PARTICLE_PREFIX_RE =
  /^(?:은|는|이|가|을|를|에|에서|에게|께|로|으로|와|과|도|만|의|부터|까지|보다|처럼|하고|이나|나)(?![가-힣])/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

/** 약물명 뒤에 붙은 한국어 조사는 이름 경계로 인정한다. */
function isBoundaryAfter(rest: string): boolean {
  if (!rest) return true;
  if (!WORD_CHAR_RE.test(rest[0])) return true;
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
    if (!WORD_CHAR_RE.test(before) && isBoundaryAfter(after)) return true;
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

const PAREN_BLOCK_RE = /[\(（]([^)）]*)[\)）]/g;

export function stripParentheticalModifiers(value: string): string {
  return (value || '')
    .normalize('NFKC')
    .replace(PAREN_BLOCK_RE, ' ')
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

/**
 * 괄호 안의 명시 정보를 함량과 묶은 채로 추출한다(`/`는 분해하지 않음).
 * `+`로 나뉜 모든 조각에 비함량 라벨이 있으면 개별 묶음으로 펼치고,
 * 모든 묶음이 비함량 라벨을 가질 때만 순서 무관 비교를 위해 정렬한다.
 */
function extractParentheticalItems(value: string): string[] {
  const normalized = (value || '').normalize('NFKC').toLowerCase();
  const items: string[] = [];
  for (const match of normalized.matchAll(PAREN_BLOCK_RE)) {
    const cleaned = canonicalDrugText((match[1] || '').replace(/\*/g, ''));
    if (!cleaned) continue;
    if (cleaned.includes('+')) {
      const parts = cleaned.split('+').map((part) => part.trim()).filter(Boolean);
      if (parts.length >= 2 && parts.every((part) => Boolean(stripBaseDrugName(part)))) {
        items.push(...parts);
        continue;
      }
    }
    items.push(cleaned);
  }
  return items.every((item) => Boolean(stripBaseDrugName(item))) ? [...items].sort() : items;
}

export type DrugStrengthRelation = 'exact' | 'only_a' | 'only_b' | 'both_unspecified' | 'conflict';
export type DrugMatchKind = 'exact' | 'compatible' | 'conflict' | 'none';

function compareStringSets(sA: readonly string[], sB: readonly string[]): DrugStrengthRelation {
  if (sA.length === 0 && sB.length === 0) return 'both_unspecified';
  if (sA.length === 0) return 'only_b';
  if (sB.length === 0) return 'only_a';
  if (sA.length === sB.length && sA.every((item) => sB.includes(item))) return 'exact';
  return 'conflict';
}

function compareStringLists(sA: readonly string[], sB: readonly string[]): DrugStrengthRelation {
  if (sA.length === 0 && sB.length === 0) return 'both_unspecified';
  if (sA.length === 0) return 'only_b';
  if (sB.length === 0) return 'only_a';
  if (sA.length === sB.length && sA.every((item, index) => item === sB[index])) return 'exact';
  return 'conflict';
}

/** 두 약물 표기의 명시 함량 집합 관계를 판별한다. 일부 겹침이나 서로 다른 함량은 conflict다. */
export function compareDrugStrengths(a: string, b: string): DrugStrengthRelation {
  return compareStringSets(extractStrengthSet(a), extractStrengthSet(b));
}

/** 두 약물 표기의 괄호 내 성분·함량 묶음 관계를 판별한다(중복·함량 결합·미라벨 순서 보존). */
function compareParentheticals(a: string, b: string): DrugStrengthRelation {
  return compareStringLists(extractParentheticalItems(a), extractParentheticalItems(b));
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

function outsideDrugText(value: string): string {
  return canonicalDrugText(stripParentheticalModifiers(value));
}

function stripBaseDrugName(value: string): string {
  return stripParentheticalModifiers(value || '')
    .replace(STRENGTH_TOKEN_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 공백 변형·동일 괄호 위치·라벨이 온전한 성분-함량 묶음 순서만 흡수하는 구조적 동일성 키. */
export function drugIdentityKey(value: string): string {
  const outside = outsideDrugText(value);
  const parens = extractParentheticalItems(value);
  if (!outside && parens.length === 0) return canonicalDrugText(value);
  return JSON.stringify([outside, parens]);
}

/** 동일성(exact), 한쪽 정보 생략 호환(compatible), 명시 정보 충돌(conflict), 무관(none)을 구분한다. */
export function classifyDrugMatch(a: string, b: string): DrugMatchKind {
  const canonA = canonicalDrugText(a);
  const canonB = canonicalDrugText(b);
  if (!canonA || !canonB) return 'none';
  if (canonA === canonB || drugIdentityKey(a) === drugIdentityKey(b)) return 'exact';
  const strengthRel = compareDrugStrengths(a, b);
  if (strengthRel === 'conflict') return 'conflict';
  const parenRel = compareParentheticals(a, b);
  if (parenRel === 'conflict') return 'conflict';
  // 양쪽 모두 함량을 명시한 경우, 바깥 표기가 같고 한쪽에만 괄호 부기가 있는 단일 제품만 호환으로 본다.
  if (strengthRel === 'exact') {
    return outsideDrugText(a) === outsideDrugText(b) && (parenRel === 'only_a' || parenRel === 'only_b')
      ? 'compatible'
      : 'conflict';
  }
  const baseA = stripBaseDrugName(a);
  const baseB = stripBaseDrugName(b);
  if (!baseA || !baseB) return 'none';
  if (baseA === baseB) return 'compatible';
  const aInB = drugNameMatches(baseB, baseA);
  const bInA = drugNameMatches(baseA, baseB);
  if (!aInB && !bInA) return 'none';
  // 한쪽에만 함량을 명시했는데 다른 쪽에 추가 기본 명칭이 있으면(예: 8mg vs 서방) 순수 축약이 아니므로 충돌로 본다.
  if ((aInB && strengthRel === 'only_a') || (bInA && strengthRel === 'only_b')) {
    return 'conflict';
  }
  return 'compatible';
}

function matchStrengthAt(hay: string, pos: number): string {
  const re = new RegExp(STRENGTH_TOKEN_RE.source, STRENGTH_TOKEN_RE.flags);
  const match = re.exec(hay.slice(pos));
  return match && match.index === 0 ? match[0] : '';
}

function skipSpaces(hay: string, pos: number): number {
  let i = pos;
  while (i < hay.length && (hay[i] === ' ' || hay[i] === '\t')) i += 1;
  return i;
}

function readWordToken(hay: string, pos: number): { token: string; end: number } {
  let i = pos;
  while (i < hay.length && (WORD_CHAR_RE.test(hay[i]) || hay[i] === '.' || hay[i] === '-')) i += 1;
  return { token: hay.slice(pos, i), end: i };
}

function matchParenBlockAt(hay: string, pos: number): { inner: string; end: number } | null {
  const open = hay[pos];
  if (open !== '(' && open !== '（') return null;
  const close = open === '(' ? ')' : '）';
  const closeIdx = hay.indexOf(close, pos + 1);
  if (closeIdx < 0) return null;
  return { inner: hay.slice(pos + 1, closeIdx), end: closeIdx + 1 };
}

function leadingDrugAnchor(pairDrug: string): string {
  const canon = canonicalDrugText(pairDrug);
  const parenPositions = [canon.indexOf('('), canon.indexOf('（')].filter((i) => i >= 0);
  const re = new RegExp(STRENGTH_TOKEN_RE.source, STRENGTH_TOKEN_RE.flags);
  const strengthMatch = re.exec(canon);
  const cutPositions = [...parenPositions, ...(strengthMatch ? [strengthMatch.index] : [])];
  if (cutPositions.length > 0) {
    const cut = canon.slice(0, Math.min(...cutPositions)).trim();
    if (cut) return cut;
  }
  return stripBaseDrugName(pairDrug);
}

/** 약물 앵커 직후에 붙은 함량·단위·괄호 부기·`+ 성분 함량` 범위만 확장해 문장 내 타 괄호(WHO 한글 병기·검토일)와 분리한다. */
function extendDrugMention(hay: string, startEnd: number, normTerm: string): number {
  let pos = startEnd;
  let sawStrengthOrParen = false;
  let sawModifierWord = false;
  while (pos < hay.length) {
    // 직접 붙은 '/' 단위·복합 함량(예: 8mg/4mg, 10mg/ml)
    if (hay[pos] === '/') {
      const next = readWordToken(hay, pos + 1);
      if (next.token) {
        pos = next.end;
        sawStrengthOrParen = true;
        continue;
      }
      break;
    }
    const afterSpace = skipSpaces(hay, pos);
    if (afterSpace === pos) break;
    // 공백 뒤 '/' 함량
    if (hay[afterSpace] === '/') {
      const sPos = skipSpaces(hay, afterSpace + 1);
      const strength = matchStrengthAt(hay, sPos);
      if (strength) {
        pos = sPos + strength.length;
        sawStrengthOrParen = true;
        continue;
      }
      break;
    }
    // 공백 뒤 괄호 블록(이상반응명 괄호 `(발진)`는 제외)
    const paren = matchParenBlockAt(hay, afterSpace);
    if (paren) {
      const innerNorm = paren.inner.trim().toLowerCase();
      if (normTerm && innerNorm === normTerm) break;
      pos = paren.end;
      sawStrengthOrParen = true;
      continue;
    }
    // 공백 뒤 함량 토큰
    const strength = matchStrengthAt(hay, afterSpace);
    if (strength) {
      pos = afterSpace + strength.length;
      sawStrengthOrParen = true;
      continue;
    }
    // 공백 뒤 '+' + (0~2 단어) + 함량 토큰(인라인 복합제 `성분가 8mg + 성분나 4mg`)
    if (hay[afterSpace] === '+') {
      let scan = skipSpaces(hay, afterSpace + 1);
      let foundStrengthEnd = -1;
      for (let step = 0; step < 3; step += 1) {
        const s = matchStrengthAt(hay, scan);
        if (s) {
          foundStrengthEnd = scan + s.length;
          break;
        }
        const word = readWordToken(hay, scan);
        if (!word.token) break;
        scan = skipSpaces(hay, word.end);
      }
      if (foundStrengthEnd > 0) {
        pos = foundStrengthEnd;
        sawStrengthOrParen = true;
        continue;
      }
      break;
    }
    // 앵커 직후 1개 제형·수식어 뒤에 함량이 바로 붙는 경우(예: `가상제제 모래 서방 8mg`)
    if (!sawStrengthOrParen && !sawModifierWord) {
      const word = readWordToken(hay, afterSpace);
      if (word.token) {
        const nextPos = skipSpaces(hay, word.end);
        const nextStrength = matchStrengthAt(hay, nextPos);
        if (nextStrength) {
          pos = nextPos + nextStrength.length;
          sawStrengthOrParen = true;
          sawModifierWord = true;
          continue;
        }
      }
    }
    break;
  }
  return pos;
}

const MATCH_PRIORITY: Record<DrugMatchKind, number> = { exact: 3, compatible: 2, conflict: 1, none: 0 };

/** 문장 전체가 아닌 약물 언급 범위만 잘라 `classifyDrugMatch`로 판정한다. */
export function matchDrugInSentence(sentence: string, pairDrug: string, pairTerm?: string): DrugMatchKind {
  const hay = canonicalDrugText(sentence);
  const pairCanon = canonicalDrugText(pairDrug);
  if (!hay || !pairCanon) return 'none';
  const anchor = leadingDrugAnchor(pairDrug);
  const needles = Array.from(new Set([pairCanon, anchor].filter(Boolean)));
  const normTerm = (pairTerm || '').normalize('NFKC').trim().toLowerCase();
  let best: DrugMatchKind = 'none';
  for (const needle of needles) {
    let index = hay.indexOf(needle);
    while (index >= 0) {
      const before = hay.slice(0, index).slice(-1);
      const after = hay.slice(index + needle.length);
      if (!WORD_CHAR_RE.test(before) && isBoundaryAfter(after)) {
        const end = extendDrugMention(hay, index + needle.length, normTerm);
        const kind = classifyDrugMatch(hay.slice(index, end), pairDrug);
        if (MATCH_PRIORITY[kind] > MATCH_PRIORITY[best]) best = kind;
        if (best === 'exact') return 'exact';
      }
      index = hay.indexOf(needle, index + 1);
    }
  }
  return best;
}

/** 문자열 길이 대신 구조적 명시 정보(함량·괄호·포함 관계)로 더 구체적인 표기를 선택한다. */
export function preferMoreSpecificDrug(a: string, b: string): string {
  const strengthRel = compareDrugStrengths(a, b);
  if (strengthRel === 'only_a') return a;
  if (strengthRel === 'only_b') return b;
  const parenRel = compareParentheticals(a, b);
  if (parenRel === 'only_a') return a;
  if (parenRel === 'only_b') return b;
  const baseA = stripBaseDrugName(a);
  const baseB = stripBaseDrugName(b);
  if (baseA && baseB && baseA !== baseB) {
    if (drugNameMatches(baseA, baseB) && !drugNameMatches(baseB, baseA)) return a;
    if (drugNameMatches(baseB, baseA) && !drugNameMatches(baseA, baseB)) return b;
  }
  return a;
}

export interface MatchDrugPairsOptions {
  /** 축약(compatible) 매칭 시 평가 측 약명을 표 전체 후보와 대조해 모호한 연결과 충돌 이전을 막는다. */
  disambiguate?: {
    side: 'left' | 'right';
    tableDrugs: readonly string[];
  };
}

function passesTableDisambiguation(
  evaluatedDrug: string,
  otherDrug: string,
  tableDrugs: readonly string[],
): boolean {
  if (tableDrugs.length === 0) return true;
  if (tableDrugs.some((drug) => classifyDrugMatch(drug, evaluatedDrug) === 'exact')) return true;
  const compatible = tableDrugs.filter((drug) => classifyDrugMatch(drug, evaluatedDrug) === 'compatible');
  const distinctKeys = new Set(compatible.map((drug) => drugIdentityKey(drug)));
  if (distinctKeys.size >= 2) return false;
  if (distinctKeys.size === 1) return classifyDrugMatch(compatible[0], otherDrug) !== 'conflict';
  return true;
}

/**
 * 전체 집합 기준·순서 독립적 2단계(exact → compatible) 쌍 매칭.
 * 2단계에서도 이미 짝지어진 항목을 후보 검사에서 제외하지 않아 행 순서에 따라 소유자가 바뀌지 않는다.
 */
export function matchDrugPairs<
  L extends { term: string; drug: string },
  R extends { term: string; drug: string },
>(
  left: readonly L[],
  right: readonly R[],
  normalizeTerm: (term: string) => string,
  opts?: MatchDrugPairsOptions,
): Map<number, number> {
  const result = new Map<number, number>();
  const matchedLeft = new Set<number>();
  const matchedRight = new Set<number>();
  const groupByTerm = (items: ReadonlyArray<{ term: string }>) => {
    const groups = new Map<string, number[]>();
    items.forEach((item, index) => {
      const key = normalizeTerm(item.term);
      const list = groups.get(key);
      if (list) list.push(index);
      else groups.set(key, [index]);
    });
    return groups;
  };
  const leftGroups = groupByTerm(left);
  const rightGroups = groupByTerm(right);
  const isCompat = (a: string, b: string) => {
    const kind = classifyDrugMatch(a, b);
    return kind === 'exact' || kind === 'compatible';
  };

  for (const [termKey, lIdxs] of leftGroups) {
    const rIdxs = rightGroups.get(termKey);
    if (!rIdxs?.length) continue;
    for (const li of lIdxs) {
      const exactR = rIdxs.filter((ri) => classifyDrugMatch(left[li].drug, right[ri].drug) === 'exact');
      if (exactR.length !== 1) continue;
      const ri = exactR[0];
      const exactL = lIdxs.filter((cand) => classifyDrugMatch(left[cand].drug, right[ri].drug) === 'exact');
      if (exactL.length !== 1 || exactL[0] !== li || matchedRight.has(ri)) continue;
      result.set(li, ri);
      matchedLeft.add(li);
      matchedRight.add(ri);
    }
    for (const li of lIdxs) {
      if (matchedLeft.has(li)) continue;
      const candR = rIdxs.filter((ri) => isCompat(left[li].drug, right[ri].drug));
      if (candR.length !== 1) continue;
      const ri = candR[0];
      if (matchedRight.has(ri)) continue;
      const candL = lIdxs.filter((cand) => isCompat(left[cand].drug, right[ri].drug));
      if (candL.length !== 1 || candL[0] !== li) continue;
      if (opts?.disambiguate) {
        const evaluatedDrug = opts.disambiguate.side === 'left' ? left[li].drug : right[ri].drug;
        const otherDrug = opts.disambiguate.side === 'left' ? right[ri].drug : left[li].drug;
        if (!passesTableDisambiguation(evaluatedDrug, otherDrug, opts.disambiguate.tableDrugs)) continue;
      }
      result.set(li, ri);
      matchedLeft.add(li);
      matchedRight.add(ri);
    }
  }
  return result;
}

/** exact 일치를 우선 반환하고, 없을 때만 compatible 후보의 동일성 키가 유일한 경우 반환한다. */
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
  const distinctDrugs = new Set(compatible.map((item) => drugIdentityKey(getDrug(item))));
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
