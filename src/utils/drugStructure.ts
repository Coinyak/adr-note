export const KOREAN_PARTICLE_PREFIX_RE =
  /^(?:은|는|이|가|을|를|에|에서|에게|께|로|으로|와|과|도|만|의|부터|까지|보다|처럼|하고|이나|나)(?![가-힣])/;
export const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const PAREN_BLOCK_RE = /[\(（]([^)）]*)[\)）]/g;
const WHITESPACE_RE = /\s+/g;
export const STRENGTH_TOKEN_RE = /\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|%)\b/g;

export type DrugStrengthRelation = 'exact' | 'only_a' | 'only_b' | 'both_unspecified' | 'conflict';
export type DrugMatchKind = 'exact' | 'compatible' | 'conflict' | 'none';

export type DrugSegment =
  | { kind: 'text'; text: string }
  | { kind: 'paren'; text: string }
  | { kind: 'bundles'; items: string[] }
  | { kind: 'inline_bundles'; items: string[]; rawParts: string[] };

export interface DrugStructure {
  canonical: string;
  segments: DrugSegment[];
  outside: string;
  base: string;
  strengths: string[];
  parens: string[];
}

export function collapseSpaces(value: string): string {
  return value.replace(WHITESPACE_RE, ' ').trim();
}

export function stripSpaces(value: string): string {
  return value.replace(WHITESPACE_RE, '');
}

export function isAsciiDigit(ch: string): boolean {
  return Boolean(ch && ch >= '0' && ch <= '9');
}

export function isPlainNumber(token: string): boolean {
  if (!token) return false;
  let sawDot = false;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '.') {
      if (sawDot || i === 0 || i === token.length - 1) return false;
      sawDot = true;
    } else if (!isAsciiDigit(ch)) {
      return false;
    }
  }
  return true;
}

/** 약물명 뒤에 붙은 한국어 조사는 이름 경계로 인정한다. */
export function isBoundaryAfter(rest: string): boolean {
  if (!rest) return true;
  if (!WORD_CHAR_RE.test(rest[0])) return true;
  return KOREAN_PARTICLE_PREFIX_RE.test(rest);
}

export function skipSpaces(hay: string, pos: number): number {
  let i = pos;
  while (i < hay.length && (hay[i] === ' ' || hay[i] === '\t')) i += 1;
  return i;
}

export function readWordToken(hay: string, pos: number): { token: string; end: number } {
  let i = pos;
  while (i < hay.length && (WORD_CHAR_RE.test(hay[i]) || hay[i] === '.' || hay[i] === '-')) i += 1;
  return { token: hay.slice(pos, i), end: i };
}

/** 분모 단위 토큰을 읽되 끝에 붙은 한국어 조사(`10mg/ml의`, `10mg/포의`, `10mg/μL의`)는 소비하지 않는다. */
export function readDenominatorToken(hay: string, pos: number): { token: string; end: number } {
  const raw = readWordToken(hay, pos);
  if (!raw.token) return raw;
  for (let i = pos + 1; i < raw.end; i += 1) {
    const suffix = hay.slice(i, raw.end);
    if (suffix.match(KOREAN_PARTICLE_PREFIX_RE)?.[0] === suffix) {
      return { token: hay.slice(pos, i), end: i };
    }
  }
  return raw;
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

export function stripParentheticalModifiers(value: string): string {
  return collapseSpaces((value || '')
    .normalize('NFKC')
    .replace(PAREN_BLOCK_RE, ' ')
    .replace(/\*/g, ''))
    .toLowerCase();
}

export function buildStrengthSpans(text: string): Array<{ start: number; end: number; token: string }> {
  const raw = Array.from(text.matchAll(STRENGTH_TOKEN_RE), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
    compact: stripSpaces(match[0]),
  }));
  const rawStarts = new Set(raw.map((span) => span.start));
  return raw.map((span) => {
    if (text[span.end] === '/' && !rawStarts.has(span.end + 1)) {
      const denom = readDenominatorToken(text, span.end + 1);
      if (denom.token && !isPlainNumber(denom.token)) {
        return { start: span.start, end: denom.end, token: `${span.compact}/${denom.token}` };
      }
    }
    return { start: span.start, end: span.end, token: span.compact };
  });
}

export function stripStrengthSpans(text: string): string {
  const spans = buildStrengthSpans(text);
  if (spans.length === 0) return collapseSpaces(text);
  let out = '';
  let last = 0;
  for (const span of spans) {
    out += `${text.slice(last, span.start)} `;
    last = span.end;
  }
  return collapseSpaces(`${out}${text.slice(last)}`);
}

/** 함량 토큰 내부 공백(`8 mg` → `8mg`)과 앞 단어 경계 공백(`하늘8mg` → `하늘 8mg`)을 통일한다. */
export function canonicalDrugText(value: string): string {
  return collapseSpaces((value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(STRENGTH_TOKEN_RE, (token, offset: number, str: string) => {
      const compact = stripSpaces(token);
      return offset > 0 && WORD_CHAR_RE.test(str[offset - 1]) && !isAsciiDigit(str[offset - 1])
        ? ` ${compact}`
        : compact;
    }));
}

export function isCompleteComponentBundle(item: string): boolean {
  const spans = buildStrengthSpans(item);
  return spans.length > 0 && WORD_CHAR_RE.test(stripStrengthSpans(item));
}

function canonicalBundle(item: string): string {
  const spans = buildStrengthSpans(item);
  if (spans.length === 1) return `${stripStrengthSpans(item)}\u0000${spans[0].token}`;
  return item;
}

function isPlainIngredientParen(inner: string): boolean {
  return buildStrengthSpans(inner).length === 0 && WORD_CHAR_RE.test(inner);
}

function pushBundleSegment(segments: DrugSegment[], items: string[]): void {
  const prev = segments[segments.length - 1];
  if (prev?.kind === 'bundles') {
    prev.items.push(...items);
    prev.items.sort();
    return;
  }
  const beforePlus = segments[segments.length - 2];
  if (prev?.kind === 'text' && prev.text === '+' && beforePlus?.kind === 'bundles') {
    segments.pop();
    beforePlus.items.push(...items);
    beforePlus.items.sort();
    return;
  }
  segments.push({ kind: 'bundles', items: [...items].sort() });
}

function tryBindPrecedingStrength(segments: DrugSegment[], ingredient: string): boolean {
  const prev = segments[segments.length - 1];
  if (prev?.kind !== 'text') return false;
  const spans = buildStrengthSpans(prev.text);
  const lastSpan = spans[spans.length - 1];
  if (!lastSpan || lastSpan.end !== prev.text.length) return false;
  const charBefore = lastSpan.start > 0 ? prev.text[lastSpan.start - 1] : '';
  if (charBefore === '/' || (charBefore && WORD_CHAR_RE.test(charBefore))) return false;
  const before = prev.text.slice(0, lastSpan.start).trim();
  if (before) prev.text = before;
  else segments.pop();
  pushBundleSegment(segments, [`${ingredient}\u0000${lastSpan.token}`]);
  return true;
}

export function readDrugStructure(value: string): DrugStructure {
  const normalized = (value || '').normalize('NFKC').toLowerCase().replace(/\*/g, '');
  const rawTokens: Array<{ kind: 'text' | 'paren'; text: string }> = [];
  let cursor = 0;
  while (cursor < normalized.length) {
    const openIdx = normalized.indexOf('(', cursor);
    if (openIdx < 0) {
      const tail = canonicalDrugText(normalized.slice(cursor));
      if (tail) rawTokens.push({ kind: 'text', text: tail });
      break;
    }
    const closeIdx = normalized.indexOf(')', openIdx + 1);
    if (closeIdx < 0) {
      const tail = canonicalDrugText(normalized.slice(cursor));
      if (tail) rawTokens.push({ kind: 'text', text: tail });
      break;
    }
    const before = canonicalDrugText(normalized.slice(cursor, openIdx));
    if (before) rawTokens.push({ kind: 'text', text: before });
    const inner = canonicalDrugText(normalized.slice(openIdx + 1, closeIdx));
    if (inner) rawTokens.push({ kind: 'paren', text: inner });
    cursor = closeIdx + 1;
  }

  const segments: DrugSegment[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];
    if (tok.kind === 'text') {
      if (tok.text) segments.push({ kind: 'text', text: tok.text });
      continue;
    }
    const inner = tok.text;
    if (isPlainIngredientParen(inner)) {
      // post(`8mg (성분가) 4mg (성분나)`)를 pre보다 먼저 확인해 앞 함량에 정확히 결합한다.
      if (tryBindPrecedingStrength(segments, inner)) continue;
      const next = rawTokens[i + 1];
      if (next?.kind === 'text') {
        const firstSpan = buildStrengthSpans(next.text)[0];
        if (firstSpan && firstSpan.start === 0 && next.text[firstSpan.end] !== '/') {
          next.text = next.text.slice(firstSpan.end).trim();
          pushBundleSegment(segments, [`${inner}\u0000${firstSpan.token}`]);
          continue;
        }
      }
      segments.push({ kind: 'paren', text: inner });
      continue;
    }
    if (inner.includes('+')) {
      const parts = inner.split('+').map((part) => part.trim()).filter(Boolean);
      if (parts.length >= 2 && parts.every(isCompleteComponentBundle)) {
        pushBundleSegment(segments, parts.map(canonicalBundle));
      } else {
        segments.push({ kind: 'paren', text: inner });
      }
    } else if (isCompleteComponentBundle(inner)) {
      pushBundleSegment(segments, [canonicalBundle(inner)]);
    } else {
      segments.push({ kind: 'paren', text: inner });
    }
  }
  if (segments.length === 1 && segments[0].kind === 'text' && segments[0].text.includes('+')) {
    const parts = segments[0].text.split('+').map((part) => part.trim()).filter(Boolean);
    if (parts.length >= 2 && parts.every(isCompleteComponentBundle)) {
      segments[0] = { kind: 'inline_bundles', rawParts: parts, items: [...parts].sort() };
    }
  }
  const outside = canonicalDrugText(stripParentheticalModifiers(value));
  const parens: string[] = [];
  for (const seg of segments) {
    if (seg.kind === 'bundles') parens.push(...seg.items);
    else if (seg.kind === 'paren') parens.push(seg.text);
  }
  return {
    canonical: canonicalDrugText(value),
    segments,
    outside,
    base: stripStrengthSpans(outside),
    strengths: buildStrengthSpans(normalized).map((span) => span.token).sort(),
    parens,
  };
}

function compareStringLists(sA: readonly string[], sB: readonly string[]): DrugStrengthRelation {
  if (sA.length === 0 && sB.length === 0) return 'both_unspecified';
  if (sA.length === 0) return 'only_b';
  if (sB.length === 0) return 'only_a';
  if (sA.length === sB.length && sA.every((item, index) => item === sB[index])) return 'exact';
  return 'conflict';
}

function stripTrailingBundle(first: string, bundle: string): string | null {
  if (!first.endsWith(bundle)) return null;
  const prefixRaw = first.slice(0, first.length - bundle.length);
  if (prefixRaw && WORD_CHAR_RE.test(prefixRaw[prefixRaw.length - 1])) return null;
  return prefixRaw.trim();
}

function isBrandPrefixedInlineReorder(partsA: readonly string[], partsB: readonly string[]): boolean {
  if (partsA.length < 2 || partsA.length !== partsB.length) return false;
  const restA = partsA.slice(1);
  const restB = [...partsB.slice(1)];
  const remA: string[] = [];
  for (const item of restA) {
    const matchIdx = restB.indexOf(item);
    if (matchIdx >= 0) restB.splice(matchIdx, 1);
    else remA.push(item);
  }
  if (remA.length !== 1 || restB.length !== 1) return false;
  const prefixA = stripTrailingBundle(partsA[0], restB[0]);
  const prefixB = stripTrailingBundle(partsB[0], remA[0]);
  return Boolean(prefixA && prefixB && prefixA === prefixB);
}

export function identityKeyOf(structure: DrugStructure): string {
  if (structure.segments.length === 0) return structure.canonical;
  return JSON.stringify(structure.segments.map((seg) => {
    if (seg.kind === 'bundles') return ['B', seg.items];
    if (seg.kind === 'inline_bundles') return ['I', seg.items];
    return [seg.kind === 'paren' ? 'P' : 'T', seg.text];
  }));
}

export interface DrugStructureScope {
  read(raw: string): DrugStructure;
  key(raw: string): string;
  classify(a: string, b: string): DrugMatchKind;
}

/** 단일 계산/병합 호출 안에서만 원문별 구조 분석을 재사용한다(전역 캐시 없음). */
export function createDrugStructureScope(): DrugStructureScope {
  const cache = new Map<string, DrugStructure>();
  const read = (raw: string): DrugStructure => {
    const hit = cache.get(raw);
    if (hit) return hit;
    const parsed = readDrugStructure(raw);
    cache.set(raw, parsed);
    return parsed;
  };
  return {
    read,
    key: (raw) => identityKeyOf(read(raw)),
    classify: (a, b) => classifyDrugStructures(read(a), read(b)),
  };
}

/** 두 약물 표기의 명시 함량(중복·단위 분모 보존) 관계를 판별한다. */
export function compareDrugStrengths(a: string, b: string): DrugStrengthRelation {
  return compareStringLists(readDrugStructure(a).strengths, readDrugStructure(b).strengths);
}

/** 공백 변형·동일 괄호 위치·완전한 성분-함량 묶음 순서만 흡수하는 구조적 동일성 키. */
export function drugIdentityKey(value: string): string {
  return identityKeyOf(readDrugStructure(value));
}

/** 이미 판독된 두 약물 구조의 동일성·호환·충돌·무관 관계를 판별한다. */
export function classifyDrugStructures(sA: DrugStructure, sB: DrugStructure): DrugMatchKind {
  if (!sA.canonical || !sB.canonical) return 'none';
  if (sA.canonical === sB.canonical || identityKeyOf(sA) === identityKeyOf(sB)) return 'exact';
  const strengthRel = compareStringLists(sA.strengths, sB.strengths);
  if (strengthRel === 'conflict') return 'conflict';
  const parenRel = compareStringLists(sA.parens, sB.parens);
  if (parenRel === 'conflict') return 'conflict';
  // 양쪽 모두 함량을 명시한 경우, 바깥 표기가 같고 한쪽에만 괄호 부기가 있는 단일 제품 또는
  // 양방향 역검증이 통과한 브랜드 접두 인라인 복합제 순서 변경만 호환으로 본다.
  if (strengthRel === 'exact') {
    if (sA.outside === sB.outside && (parenRel === 'only_a' || parenRel === 'only_b')) return 'compatible';
    if (
      sA.segments.length === 1 && sB.segments.length === 1
      && sA.segments[0].kind === 'inline_bundles' && sB.segments[0].kind === 'inline_bundles'
      && isBrandPrefixedInlineReorder(sA.segments[0].rawParts, sB.segments[0].rawParts)
    ) {
      return 'compatible';
    }
    return 'conflict';
  }
  if (!sA.base || !sB.base) return 'none';
  if (sA.base === sB.base) return 'compatible';
  const aInB = drugNameMatches(sB.base, sA.base);
  const bInA = drugNameMatches(sA.base, sB.base);
  if (!aInB && !bInA) return 'none';
  // 한쪽에만 함량을 명시했는데 다른 쪽에 추가 기본 명칭이 있으면(예: 8mg vs 서방) 순수 축약이 아니므로 충돌로 본다.
  if ((aInB && strengthRel === 'only_a') || (bInA && strengthRel === 'only_b')) {
    return 'conflict';
  }
  return 'compatible';
}

/** 동일성(exact), 한쪽 정보 생략 호환(compatible), 명시 정보 충돌(conflict), 무관(none)을 구분한다. */
export function classifyDrugMatch(a: string, b: string): DrugMatchKind {
  return classifyDrugStructures(readDrugStructure(a), readDrugStructure(b));
}

/** 문자열 길이 대신 구조적 명시 정보(함량·괄호·포함 관계)로 더 구체적인 표기를 선택한다. */
export function preferMoreSpecificDrug(a: string, b: string): string {
  const sA = readDrugStructure(a);
  const sB = readDrugStructure(b);
  const strengthRel = compareStringLists(sA.strengths, sB.strengths);
  if (strengthRel === 'only_a') return a;
  if (strengthRel === 'only_b') return b;
  const parenRel = compareStringLists(sA.parens, sB.parens);
  if (parenRel === 'only_a') return a;
  if (parenRel === 'only_b') return b;
  if (sA.base && sB.base && sA.base !== sB.base) {
    if (drugNameMatches(sA.base, sB.base) && !drugNameMatches(sB.base, sA.base)) return a;
    if (drugNameMatches(sB.base, sA.base) && !drugNameMatches(sA.base, sB.base)) return b;
  }
  return a;
}

export function strengthsCompatible(a: string, b: string): boolean {
  const sA = readDrugStructure(a).strengths;
  const sB = readDrugStructure(b).strengths;
  if (sA.length === 0 || sB.length === 0) return true;
  return sA.some((item) => sB.includes(item));
}
