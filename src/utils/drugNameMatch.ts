import { dateMarkersIn } from '../domain/verification/numericDates';
import {
  buildStrengthSpans,
  canonicalDrugText,
  classifyDrugMatch,
  collapseSpaces,
  compareDrugStrengths,
  createDrugStructureScope,
  drugIdentityKey,
  drugNameMatches,
  drugNameMatchesExactOrParticle,
  isAsciiDigit,
  isBoundaryAfter,
  isCompleteComponentBundle,
  isPlainNumber,
  KOREAN_PARTICLE_PREFIX_RE,
  preferMoreSpecificDrug,
  readDenominatorToken,
  readDrugStructure,
  readWordToken,
  skipSpaces,
  STRENGTH_TOKEN_RE,
  strengthsCompatible,
  stripParentheticalModifiers,
  stripStrengthSpans,
  WORD_CHAR_RE,
  type DrugMatchKind,
  type DrugStructure,
  type DrugStructureScope,
} from './drugStructure';

export {
  classifyDrugMatch,
  compareDrugStrengths,
  drugIdentityKey,
  drugNameMatches,
  drugNameMatchesExactOrParticle,
  preferMoreSpecificDrug,
  strengthsCompatible,
  stripParentheticalModifiers,
  type DrugMatchKind,
};

function matchParenBlockAt(hay: string, pos: number): { inner: string; end: number } | null {
  const open = hay[pos];
  if (open !== '(' && open !== '（') return null;
  const close = open === '(' ? ')' : '）';
  const closeIdx = hay.indexOf(close, pos + 1);
  if (closeIdx < 0) return null;
  return { inner: hay.slice(pos + 1, closeIdx), end: closeIdx + 1 };
}

function leadingDrugAnchor(structure: DrugStructure): { anchor: string; extraWords: Set<string> } {
  const canon = structure.canonical;
  const parenPositions = [canon.indexOf('('), canon.indexOf('（')].filter((i) => i >= 0);
  const firstStrength = buildStrengthSpans(canon)[0];
  const cutPositions = [...parenPositions, ...(firstStrength ? [firstStrength.start] : [])];
  const anchor = (cutPositions.length > 0 ? canon.slice(0, Math.min(...cutPositions)).trim() : '')
    || structure.base
    || canon;
  const extraWords = new Set<string>();
  if (structure.base.startsWith(anchor)) {
    for (const token of collapseSpaces(structure.base.slice(anchor.length)).split(' ')) {
      if (token) extraWords.add(token);
    }
  }
  return { anchor, extraWords };
}

interface CandidateAnchor {
  anchor: string;
  requirePlus: boolean;
  allowInlineScan: boolean;
}

function candidateAnchors(structure: DrugStructure, primaryAnchor: string): CandidateAnchor[] {
  const anchors: CandidateAnchor[] = [{ anchor: primaryAnchor, requirePlus: false, allowInlineScan: false }];
  if (structure.segments.length !== 1 || structure.segments[0].kind !== 'inline_bundles') {
    return anchors;
  }
  const seen = new Set<string>([primaryAnchor]);
  const add = (anchor: string, allowInlineScan: boolean) => {
    if (!anchor || seen.has(anchor)) return;
    seen.add(anchor);
    anchors.push({ anchor, requirePlus: true, allowInlineScan });
  };
  for (const part of structure.segments[0].rawParts.slice(1)) {
    add(stripStrengthSpans(part), false);
  }
  const words = collapseSpaces(primaryAnchor).split(' ').filter(Boolean);
  for (let len = words.length - 1; len >= 1; len -= 1) {
    add(words.slice(0, len).join(' '), true);
  }
  return anchors;
}

function isMentionBoundaryAfter(hay: string, pos: number, strengthEndAt: ReadonlyMap<number, number>): boolean {
  return isBoundaryAfter(hay.slice(pos)) || (strengthEndAt.has(pos) && !isAsciiDigit(hay[pos - 1]));
}

function readPlusContinuation(
  hay: string,
  fromPos: number,
  normTerm: string,
  strengthEndAt: ReadonlyMap<number, number>,
): number {
  let scan = skipSpaces(hay, fromPos);
  while (scan < hay.length) {
    const paren = matchParenBlockAt(hay, scan);
    if (paren) {
      const innerNorm = paren.inner.trim().toLowerCase();
      if (normTerm && innerNorm === normTerm) return -1;
      const afterParen = skipSpaces(hay, paren.end);
      const strengthEnd = strengthEndAt.get(afterParen);
      if (strengthEnd !== undefined) return strengthEnd;
      if (isCompleteComponentBundle(paren.inner)) return paren.end;
      scan = afterParen;
      continue;
    }
    const strengthEnd = strengthEndAt.get(scan);
    if (strengthEnd !== undefined) return strengthEnd;
    const word = readWordToken(hay, scan);
    if (!word.token) return -1;
    if (normTerm && (word.token === normTerm || (word.token.startsWith(normTerm) && KOREAN_PARTICLE_PREFIX_RE.test(word.token.slice(normTerm.length))))) {
      return -1;
    }
    const nextScan = skipSpaces(hay, word.end);
    if (nextScan === word.end && hay[nextScan] !== '(' && hay[nextScan] !== '（') return -1;
    scan = nextScan;
  }
  return -1;
}

function isDateOnlyModifierParen(
  innerNorm: string,
  pairParens: ReadonlySet<string>,
  hasUnmatchedPairParen: boolean,
): boolean {
  if (!innerNorm || buildStrengthSpans(innerNorm).length > 0) return false;
  const markers = dateMarkersIn(innerNorm);
  if (markers.length !== 1) return false;
  const prefix = innerNorm.slice(0, markers[0].start).trim();
  const suffix = innerNorm.slice(markers[0].end).trim();
  if (suffix !== '') return false;
  if (prefix) {
    for (let i = 0; i < prefix.length; i += 1) {
      if (!WORD_CHAR_RE.test(prefix[i])) return false;
    }
    if (hasUnmatchedPairParen) return false;
  }
  for (const p of pairParens) {
    if (p === innerNorm || p.startsWith(`${innerNorm}\u0000`)) return false;
  }
  return true;
}

/** 약물 앵커 직후의 함량·단위·괄호 부기·`+ 성분 함량` 범위만 확장해 문장 내 타 괄호(WHO 한글 병기·검토일)와 분리한다. */
function extendDrugMention(
  hay: string,
  startEnd: number,
  normTerm: string,
  strengthEndAt: ReadonlyMap<number, number>,
  pairExtraWords: ReadonlySet<string>,
  pairParens: ReadonlySet<string>,
  allowInlineScan: boolean,
): number {
  let pos = startEnd;
  let sawStrengthOrParen = false;
  let sawModifierWord = false;
  const seenPairParens = new Set<string>();
  while (pos < hay.length) {
    const nextPos = skipSpaces(hay, pos);
    const hadSpace = nextPos > pos;
    // '/' 단위·복합 함량(예: 8mg/4mg, 10mg/ml) — 분모 뒤 한국어 조사(`의`)는 소비하지 않는다.
    if (hay[nextPos] === '/') {
      const afterSlash = skipSpaces(hay, nextPos + 1);
      if (!hadSpace) {
        const sEnd = strengthEndAt.get(afterSlash);
        if (sEnd !== undefined) {
          pos = sEnd;
          sawStrengthOrParen = true;
          continue;
        }
        const next = readDenominatorToken(hay, afterSlash);
        if (next.token) {
          pos = next.end;
          sawStrengthOrParen = true;
          continue;
        }
      } else {
        const sEnd = strengthEndAt.get(afterSlash);
        if (sEnd !== undefined) {
          pos = sEnd;
          sawStrengthOrParen = true;
          continue;
        }
      }
      break;
    }
    // 공백 유무와 무관한 괄호 블록(이상반응명 괄호 `(발진)` 및 표에 없는 날짜 괄호 `(검토일 2월 1일)`는 제외)
    const paren = matchParenBlockAt(hay, nextPos);
    if (paren) {
      const innerNorm = paren.inner.trim().toLowerCase();
      if (normTerm && innerNorm === normTerm) break;
      const hasUnmatchedPairParen = [...pairParens].some((p) => !seenPairParens.has(p));
      if (isDateOnlyModifierParen(innerNorm, pairParens, hasUnmatchedPairParen)) break;
      for (const p of pairParens) {
        if (p === innerNorm || p.startsWith(`${innerNorm}\u0000`)) seenPairParens.add(p);
      }
      pos = paren.end;
      sawStrengthOrParen = true;
      continue;
    }
    // 함량 토큰(앞 문자가 숫자인 경우에만 단어 경계로 거부)
    const sEnd = strengthEndAt.get(nextPos);
    if (sEnd !== undefined && (hadSpace || !isAsciiDigit(hay[pos - 1]))) {
      pos = sEnd;
      sawStrengthOrParen = true;
      continue;
    }
    // '+' 뒤 성분·함량 연결(고정 단어 수 제한 없음)
    if (hay[nextPos] === '+') {
      const plusEnd = readPlusContinuation(hay, nextPos + 1, normTerm, strengthEndAt);
      if (plusEnd > 0) {
        pos = plusEnd;
        sawStrengthOrParen = true;
        continue;
      }
      break;
    }
    if (hadSpace) {
      // 브랜드 접두 인라인 복합제 역순(`브랜드 성분나 4mg + 성분가 8mg`) 스캔: 반드시 '+'가 이어질 때만 허용한다.
      if (allowInlineScan && !sawStrengthOrParen) {
        const scanEnd = readPlusContinuation(hay, nextPos, normTerm, strengthEndAt);
        if (scanEnd > nextPos) {
          const afterScan = skipSpaces(hay, scanEnd);
          if (hay[afterScan] === '+') {
            pos = scanEnd;
            sawStrengthOrParen = true;
            continue;
          }
        }
      }
      // 대상 표기의 기본 명칭에 포함된 제형 단어(예: `tab` 뒤에 한국어 조사 `의`가 붙는 경우 포함)
      let matchedExtraEnd = -1;
      for (const extra of pairExtraWords) {
        if (hay.startsWith(extra, nextPos) && isBoundaryAfter(hay.slice(nextPos + extra.length))) {
          const candidateEnd = nextPos + extra.length;
          if (candidateEnd > matchedExtraEnd) matchedExtraEnd = candidateEnd;
        }
      }
      if (matchedExtraEnd > nextPos) {
        pos = matchedExtraEnd;
        continue;
      }
      const word = readWordToken(hay, nextPos);
      // 앵커 직후 수식어 뒤에 함량이 붙는 경우(예: `가상제제 모래 서방 8mg`)
      if (word.token && !sawStrengthOrParen && !sawModifierWord && word.token !== normTerm) {
        const afterWord = skipSpaces(hay, word.end);
        const nextStrengthEnd = strengthEndAt.get(afterWord);
        if (nextStrengthEnd !== undefined) {
          pos = nextStrengthEnd;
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

function findMentionAt(
  hay: string,
  index: number,
  candidate: CandidateAnchor,
  pairDrug: string,
  normTerm: string,
  strengthEndAt: ReadonlyMap<number, number>,
  pairExtraWords: ReadonlySet<string>,
  pairParens: ReadonlySet<string>,
): { kind: DrugMatchKind; start: number; end: number } | null {
  const before = hay.slice(0, index).slice(-1);
  if (WORD_CHAR_RE.test(before)) return null;
  if (!isMentionBoundaryAfter(hay, index + candidate.anchor.length, strengthEndAt)) return null;
  const end = extendDrugMention(
    hay,
    index + candidate.anchor.length,
    normTerm,
    strengthEndAt,
    pairExtraWords,
    pairParens,
    candidate.allowInlineScan,
  );
  const mention = hay.slice(index, end);
  if (candidate.requirePlus && !mention.includes('+')) return null;
  return { kind: classifyDrugMatch(mention, pairDrug), start: index, end };
}

/** 문장 전체가 아닌 약물 언급 범위와 위치를 돌려준다. */
export function matchDrugMentionInSentence(
  sentence: string,
  pairDrug: string,
  pairTerm?: string,
): { kind: DrugMatchKind; start?: number; end?: number } {
  const hay = canonicalDrugText(sentence);
  const structure = readDrugStructure(pairDrug);
  if (!hay || !structure.canonical) return { kind: 'none' };
  const { anchor: primaryAnchor, extraWords } = leadingDrugAnchor(structure);
  if (!primaryAnchor) return { kind: 'none' };
  const normTerm = (pairTerm || '').normalize('NFKC').trim().toLowerCase();
  const strengthEndAt = new Map(buildStrengthSpans(hay).map((span) => [span.start, span.end]));
  const pairParens = new Set(structure.parens);
  let best: { kind: DrugMatchKind; start?: number; end?: number } = { kind: 'none' };
  for (const candidate of candidateAnchors(structure, primaryAnchor)) {
    let index = hay.indexOf(candidate.anchor);
    while (index >= 0) {
      const hit = findMentionAt(hay, index, candidate, pairDrug, normTerm, strengthEndAt, extraWords, pairParens);
      if (hit && MATCH_PRIORITY[hit.kind] > MATCH_PRIORITY[best.kind]) {
        best = hit;
        if (best.kind === 'exact') return best;
      }
      index = hay.indexOf(candidate.anchor, index + 1);
    }
  }
  return best;
}

/** 문장 전체가 아닌 약물 언급 범위만 잘라 `classifyDrugMatch`로 판정한다. */
export function matchDrugInSentence(sentence: string, pairDrug: string, pairTerm?: string): DrugMatchKind {
  return matchDrugMentionInSentence(sentence, pairDrug, pairTerm).kind;
}

/** 정규화된 문자열 시작점(0)에서 약물 언급 범위를 판독하고 동일 문자열 기준 잔여 구간을 반환한다. */
export function matchDrugPrefixInText(
  text: string,
  pairDrug: string,
  pairTerm?: string,
): { kind: DrugMatchKind; mention: string; rest: string } | null {
  const hay = canonicalDrugText(text);
  const structure = readDrugStructure(pairDrug);
  if (!hay || !structure.canonical) return null;
  const { anchor: primaryAnchor, extraWords } = leadingDrugAnchor(structure);
  if (!primaryAnchor) return null;
  const normTerm = (pairTerm || '').normalize('NFKC').trim().toLowerCase();
  const strengthEndAt = new Map(buildStrengthSpans(hay).map((span) => [span.start, span.end]));
  const pairParens = new Set(structure.parens);
  let best: { kind: DrugMatchKind; start: number; end: number } | null = null;
  for (const candidate of candidateAnchors(structure, primaryAnchor)) {
    if (!hay.startsWith(candidate.anchor)) continue;
    const hit = findMentionAt(hay, 0, candidate, pairDrug, normTerm, strengthEndAt, extraWords, pairParens);
    if (hit && (!best || MATCH_PRIORITY[hit.kind] > MATCH_PRIORITY[best.kind])) {
      best = hit;
      if (best.kind === 'exact') break;
    }
  }
  if (!best) return null;
  return { kind: best.kind, mention: hay.slice(0, best.end), rest: hay.slice(best.end) };
}

export interface MatchDrugPairsOptions {
  /** 축약(compatible) 매칭 시 평가 측 약명을 표 전체 후보와 대조해 모호한 연결과 충돌 이전을 막는다. */
  disambiguate?: {
    side: 'left' | 'right';
    tableDrugs: readonly string[];
  };
  /** 호출 단위 약물 구조 판독 재사용 범위(전역 캐시 없음). */
  scope?: DrugStructureScope;
}

function passesTableDisambiguation(
  evaluatedDrug: string,
  otherDrug: string,
  tableDrugs: readonly string[],
  scope: DrugStructureScope,
): boolean {
  if (tableDrugs.length === 0) return true;
  if (tableDrugs.some((drug) => scope.classify(drug, evaluatedDrug) === 'exact')) return true;
  const compatible = tableDrugs.filter((drug) => scope.classify(drug, evaluatedDrug) === 'compatible');
  const distinctKeys = new Set(compatible.map((drug) => scope.key(drug)));
  if (distinctKeys.size >= 2) return false;
  if (distinctKeys.size === 1) return scope.classify(compatible[0], otherDrug) !== 'conflict';
  return true;
}

/**
 * 전체 집합 기준·순서 독립적 3단계(원표기 canonical → 구조 exact → compatible) 쌍 매칭.
 * 후속 단계에서도 이미 짝지어진 항목을 후보 검사에서 제외하지 않아 행 순서에 따라 소유자가 바뀌지 않는다.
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
  const scope = opts?.scope ?? createDrugStructureScope();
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
  const isLiteral = (a: string, b: string) => {
    const ca = scope.read(a).canonical;
    return Boolean(ca) && ca === scope.read(b).canonical;
  };
  const isExact = (a: string, b: string) => scope.classify(a, b) === 'exact';
  const isCompat = (a: string, b: string) => {
    const kind = scope.classify(a, b);
    return kind === 'exact' || kind === 'compatible';
  };

  for (const [termKey, lIdxs] of leftGroups) {
    const rIdxs = rightGroups.get(termKey);
    if (!rIdxs?.length) continue;
    const matchPass = (pred: (a: string, b: string) => boolean, disambiguate: boolean) => {
      for (const li of lIdxs) {
        if (matchedLeft.has(li)) continue;
        const candR = rIdxs.filter((ri) => pred(left[li].drug, right[ri].drug));
        if (candR.length !== 1) continue;
        const ri = candR[0];
        if (matchedRight.has(ri)) continue;
        const candL = lIdxs.filter((cand) => pred(left[cand].drug, right[ri].drug));
        if (candL.length !== 1 || candL[0] !== li) continue;
        if (disambiguate && opts?.disambiguate) {
          const evaluatedDrug = opts.disambiguate.side === 'left' ? left[li].drug : right[ri].drug;
          const otherDrug = opts.disambiguate.side === 'left' ? right[ri].drug : left[li].drug;
          if (!passesTableDisambiguation(evaluatedDrug, otherDrug, opts.disambiguate.tableDrugs, scope)) continue;
        }
        result.set(li, ri);
        matchedLeft.add(li);
        matchedRight.add(ri);
      }
    };
    matchPass(isLiteral, false);
    matchPass(isExact, false);
    matchPass(isCompat, true);
  }
  return result;
}

/** 원표기(canonical) → 구조 exact → compatible 순으로 반환하며, 복수 표면 표기가 섞이면 빈 배열을 반환한다. */
export function resolveUniqueDrugMatch<T>(
  items: readonly T[],
  targetDrug: string,
  getDrug: (item: T) => string,
  scope: DrugStructureScope = createDrugStructureScope(),
): T[] {
  if (!targetDrug?.trim()) return [];
  const targetCanon = scope.read(targetDrug).canonical;
  if (targetCanon) {
    const literal = items.filter((item) => scope.read(getDrug(item)).canonical === targetCanon);
    if (literal.length > 0) return literal;
  }
  const exact = items.filter((item) => scope.classify(getDrug(item), targetDrug) === 'exact');
  if (exact.length > 0) {
    const distinctCanons = new Set(exact.map((item) => scope.read(getDrug(item)).canonical));
    return distinctCanons.size === 1 ? exact : [];
  }
  const compatible = items.filter((item) => scope.classify(getDrug(item), targetDrug) === 'compatible');
  if (compatible.length === 0) return [];
  const distinctCanons = new Set(compatible.map((item) => scope.read(getDrug(item)).canonical));
  return distinctCanons.size === 1 ? compatible : [];
}

function nonNumericNameTokens(drug?: string): string[] {
  return stripParentheticalModifiers(drug || '')
    .replace(STRENGTH_TOKEN_RE, ' ')
    .split(/[\s,;/·()[\]+-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 1 && !isPlainNumber(token));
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
      const base = collapseSpaces(stripParentheticalModifiers(drug).replace(STRENGTH_TOKEN_RE, ' '));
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
