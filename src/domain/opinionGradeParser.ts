const WHO_EN_GRADES = ['Certain', 'Probable', 'Possible', 'Unlikely', 'Conditional', 'Unassessable'] as const;
export type WhoGradeKey = (typeof WHO_EN_GRADES)[number];
const WHO_KO_LOOKUP: ReadonlyArray<[string, WhoGradeKey]> = [
  ['상당히 확실함', 'Probable'], ['가능성 적음', 'Unlikely'], ['평가곤란', 'Conditional'],
  ['평가불가', 'Unassessable'], ['확실함', 'Certain'], ['가능함', 'Possible'], ['조건부', 'Conditional'],
];

export const WHO_KO_TOKEN_SOURCE = WHO_KO_LOOKUP.map(([label]) => label.replace(/\s+/g, '\\s*')).join('|');
export const WHO_EN_TOKEN_SOURCE = WHO_EN_GRADES.map((g) =>
  g === 'Conditional' ? 'Conditional(?:\\s*\\/\\s*Unclassified)?'
    : g === 'Unassessable' ? 'Unassessable(?:\\s*\\/\\s*Unclassifiable)?' : g,
).join('|');

const WHO_EN_EXACT_RE = new RegExp(`^(${WHO_EN_TOKEN_SOURCE})$`, 'i');
const SCALE_GRADE_IN_PAREN_RE = new RegExp(
  `(?:(?<![A-Za-z])(?:${WHO_EN_TOKEN_SOURCE}|Definite|Doubtful)(?![A-Za-z])|${WHO_KO_TOKEN_SOURCE}|가능(?![가-힣])|\\bWHO[-\\s]?UMC\\b|\\bNaranjo\\b|나란조|한국형|\\bK-?ADR\\b|\\bCTCAE\\b)`,
  'i',
);

const KOR_VERSION_SOURCE = '(?:v\\s*\\d+(?:\\.\\d+)?|\\d+\\.\\d+|\\d+\\s*(?:판|버전))(?![\\d.])';
const KOR_SCALE_LABEL_SOURCE = `한국형(?:\\s*(?:${KOR_VERSION_SOURCE}|\\(\\s*${KOR_VERSION_SOURCE}\\s*\\)))?`;
const NARANJO_SCALE_LABEL_SOURCE = '\\bNaranjo\\b|나란조';
export const OTHER_SCALE_ANCHOR_RE = new RegExp(`(?:${NARANJO_SCALE_LABEL_SOURCE}|${KOR_SCALE_LABEL_SOURCE}|\\bK-?ADR\\b|\\bCTCAE\\b)`, 'gi');
export const WHO_SCALE_ANCHOR_RE = /\bWHO[-\s]?UMC\b/gi;
export const ANCHOR_GRADE_CONNECTOR_RE =
  /^(?:\s*(?:(?:기준|등급|판정|평가|척도|알고리즘|체크(?:리스트)?)(?:상|으로|으로는|에\s*따라|에서|에서는|은|는|이|가)?(?![가-힣])|(?:상|은|는|이|가|으로|로)(?![가-힣])|[:：]|['"‘’“”「」『』()\[\]]))*\s*/;

const WHO_PREFIX_SOURCE =
  '\\bWHO[-\\s]?UMC\\s*(?:(?:기준|프로토콜|분류|체계|평가)(?:상|으로|으로는|에서|에서는|에\\s*따라|의)?\\s*)?(?:(?:인과성|등급|판정)?(?:은|는|이|가|으로|로|:|：)?\\s*)?';
const SCALE_SCORE_PART = '(점수\\s*[:：]?\\s*(-?\\d+)(?:\\s*점)?(?![.\\d])|(?<![\\d.])(-?\\d+)\\s*점)(\\s*\\(([^)]+)\\))?';
const SCALE_GRADE_ONLY_TOKEN = `${WHO_EN_TOKEN_SOURCE}|Definite|Doubtful|${WHO_KO_TOKEN_SOURCE}`;
const SCALE_GRADE_ONLY_SUFFIX =
  `\\s*(?:(?:기준|척도|알고리즘|체크(?:리스트)?|평가)(?:상|으로|로는|에서|에서는)?|판정|등급|은|는|:|：)*\\s*(?:점수(?:는|은)?\\s*[:：]?\\s*-?\\d+(?:\\s*점)?\\s*(?:으로|로)?\\s*)?['"‘“]?(${SCALE_GRADE_ONLY_TOKEN})['"’”]?(?:\\s*\\([^)'"’”]+\\))?(?=$|[\\s,.;:!?)/·]|(?:으로|로|등급|인과성|이며|이고))`;
const SCORE_RE: Record<'kor' | 'naranjo', RegExp> = {
  kor: new RegExp(`(${KOR_SCALE_LABEL_SOURCE})(\\s*(?:체크(?:리스트)?|기준|알고리즘|척도|:|：)?\\s*)${SCALE_SCORE_PART}`, 'gi'),
  naranjo: new RegExp(`(${NARANJO_SCALE_LABEL_SOURCE})(\\s*(?:척도|알고리즘|기준|:|：)?\\s*)${SCALE_SCORE_PART}`, 'gi'),
};
const GRADE_ONLY_RE: Record<'kor' | 'naranjo' | 'kadr', RegExp> = {
  kor: new RegExp(`(${KOR_SCALE_LABEL_SOURCE})${SCALE_GRADE_ONLY_SUFFIX}`, 'gi'),
  naranjo: new RegExp(`(${NARANJO_SCALE_LABEL_SOURCE})${SCALE_GRADE_ONLY_SUFFIX}`, 'gi'),
  kadr: new RegExp(`(\\bK-?ADR\\b)${SCALE_GRADE_ONLY_SUFFIX}`, 'gi'),
};
const NON_CTCAE_RE = new RegExp(`(?:${NARANJO_SCALE_LABEL_SOURCE}|${KOR_SCALE_LABEL_SOURCE}|\\bK-?ADR\\b)`, 'gi');
const RESET_OWNER_RE = /(?:\bWHO[-\s]?UMC\b|\bWHO\b|인과성|종합\s*평가|종합하면|CTCAE)/gi;
const SHARED_LINK_RE = /^[\s,/·]*(?:(?:및|와|과|모두|기준|함께|에|따라|에서|으로는|으로|로|상|인과성|등급|은|는)[\s,/·]*)*$/;

export function koreanWhoKey(content: string): WhoGradeKey | null {
  const n = content.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return WHO_KO_LOOKUP.find(([label]) => n === label)?.[1] ?? null;
}

/** WHO 등급 토큰을 전체 문자열 완전 일치로만 정규화한다. 접두사 일치(`Probable, ...`)는 거부한다. */
export function normalizeWhoGradeToken(token: string): WhoGradeKey | null {
  const clean = token.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const m = clean.match(WHO_EN_EXACT_RE);
  if (m) {
    const base = m[1].split(/\s*\/\s*/)[0];
    return WHO_EN_GRADES.find((g) => g.toLowerCase() === base.toLowerCase()) ?? null;
  }
  return koreanWhoKey(clean);
}

/** 한국형·Naranjo·WHO 공통 등급 토큰을 전체 문자열 완전 일치로 정규화한다(Definite→Certain, Doubtful→Unlikely). */
export function normalizeScaleGradeKey(label: string): WhoGradeKey | null {
  const lower = label.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (lower === 'definite') return 'Certain';
  if (lower === 'doubtful') return 'Unlikely';
  return normalizeWhoGradeToken(label);
}

export type ParenKind = 'pure_grade' | 'mixed' | 'clinical_note';
export function classifyParenContent(content: string, mode: 'who' | 'scale'): ParenKind {
  const isPure = mode === 'who' ? koreanWhoKey(content) !== null : normalizeScaleGradeKey(content) !== null;
  if (isPure) return 'pure_grade';
  return SCALE_GRADE_IN_PAREN_RE.test(content.normalize('NFKC')) ? 'mixed' : 'clinical_note';
}

export interface ParenPart { content: string; contentStart: number; contentEnd: number; kind: ParenKind; }
export interface WhoTextPart { text: string; start: number; end: number; key: WhoGradeKey; }
export interface WhoMention {
  start: number; end: number; grade: string;
  unitStart: number; unitEnd: number;
  enPart?: WhoTextPart; koPart?: WhoTextPart; clinicalParen?: ParenPart;
  internalMismatch: boolean; anchored: boolean; sharedWithOtherScale: boolean;
  canonicalKey: WhoGradeKey | null; displayFound: string;
}
export interface ScaleMentionParen {
  content: string; contentStart: number; contentEnd: number;
  kind: ParenKind; gradeKey: WhoGradeKey | null;
}
export interface ScaleMention {
  start: number; end: number; label: string; valueStart: number;
  score: string; grade?: string; paren?: ScaleMentionParen;
}
export interface ScaleGradeOnlyMention { start: number; end: number; grade: string; key: WhoGradeKey; }
export interface ParsedOpinionMentions {
  kor: ScaleMention[]; naranjo: ScaleMention[];
  korGradeOnly: ScaleGradeOnlyMention[]; naranjoGradeOnly: ScaleGradeOnlyMention[];
  who: WhoMention[];
}

const overlaps = (s: number, e: number, spans: ReadonlyArray<{ start: number; end: number }>) =>
  spans.some((item) => s < item.end && e > item.start);

function sentenceBefore(text: string, at: number): string {
  const raw = text.slice(0, at);
  const split = [...raw.matchAll(/(?:[.!?。]+(?=\s)|\n+|;)/g)].pop();
  return raw.slice(split ? (split.index ?? 0) + split[0].length : 0);
}

/** `WHO-UMC와 Naranjo 모두 Probable` / `WHO-UMC/한국형 기준 Probable` 같은 양방향 공유 나열인지 확인한다. */
function isSharedWithWhoBefore(text: string, otherStart: number, otherEnd: number, gradeStart: number): boolean {
  const before = sentenceBefore(text, otherStart);
  const who = [...before.matchAll(new RegExp(WHO_SCALE_ANCHOR_RE.source, WHO_SCALE_ANCHOR_RE.flags))].pop();
  if (!who || who.index === undefined) return false;
  return SHARED_LINK_RE.test(before.slice(who.index + who[0].length))
    && SHARED_LINK_RE.test(text.slice(otherEnd, gradeStart));
}

function isSharedScaleAt(text: string, at: number): boolean {
  const before = sentenceBefore(text, at);
  const lastOther = [...before.matchAll(new RegExp(NON_CTCAE_RE.source, NON_CTCAE_RE.flags))].pop();
  if (!lastOther || lastOther.index === undefined) return false;
  const afterOther = before.slice(lastOther.index + lastOther[0].length);
  const whoAfter = [...afterOther.matchAll(new RegExp(WHO_SCALE_ANCHOR_RE.source, WHO_SCALE_ANCHOR_RE.flags))][0];
  if (whoAfter && whoAfter.index !== undefined) {
    const between = afterOther.slice(0, whoAfter.index);
    const hasOwn = new RegExp(`${WHO_EN_TOKEN_SOURCE}|${WHO_KO_TOKEN_SOURCE}|Definite|Doubtful`, 'i').test(between);
    return !hasOwn && !/[,;]|(?:이며|이고|이나|이지만|반면)|\d+\s*점/.test(between);
  }
  const beforeOther = before.slice(0, lastOther.index);
  const whoBefore = [...beforeOther.matchAll(new RegExp(WHO_SCALE_ANCHOR_RE.source, WHO_SCALE_ANCHOR_RE.flags))].pop();
  return Boolean(
    whoBefore && whoBefore.index !== undefined
    && SHARED_LINK_RE.test(beforeOther.slice(whoBefore.index + whoBefore[0].length))
    && SHARED_LINK_RE.test(afterOther),
  );
}

function isOwnedByOtherScale(text: string, at: number): boolean {
  const before = sentenceBefore(text, at);
  const lastOther = [...before.matchAll(new RegExp(NON_CTCAE_RE.source, NON_CTCAE_RE.flags))].pop();
  if (!lastOther || lastOther.index === undefined) return false;
  const afterOther = before.slice(lastOther.index + lastOther[0].length);
  if (new RegExp(RESET_OWNER_RE.source, RESET_OWNER_RE.flags).test(afterOther)) return false;
  return !isSharedScaleAt(text, at);
}

function parseScoreMentions(text: string, field: 'kor' | 'naranjo'): ScaleMention[] {
  const out: ScaleMention[] = [];
  for (const m of text.matchAll(new RegExp(SCORE_RE[field].source, SCORE_RE[field].flags))) {
    const start = m.index ?? 0;
    const score = m[4] ?? m[5];
    if (score === undefined) continue;
    const valueStart = start + m[1].length + m[2].length;
    let paren: ScaleMentionParen | undefined;
    if (m[6]) {
      const rawStart = valueStart + m[3].length;
      const contentStart = rawStart + m[6].indexOf('(') + 1;
      const contentEnd = rawStart + m[6].lastIndexOf(')');
      const content = text.slice(contentStart, contentEnd);
      const kind = classifyParenContent(content, 'scale');
      paren = { content, contentStart, contentEnd, kind, gradeKey: kind === 'pure_grade' ? normalizeScaleGradeKey(content) : null };
    }
    out.push({ start, end: start + m[0].length, label: m[1], valueStart, score, ...(paren ? { grade: paren.content, paren } : {}) });
  }
  return out.sort((a, b) => a.start - b.start);
}

function parseGradeOnly(text: string, pattern: RegExp, excluded: ReadonlyArray<{ start: number; end: number }>): ScaleGradeOnlyMention[] {
  const out: ScaleGradeOnlyMention[] = [];
  for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const gradeOffset = m[0].indexOf(m[2], m[1].length);
    if (overlaps(start, end, excluded) || isSharedWithWhoBefore(text, start, start + m[1].length, start + gradeOffset)) continue;
    const key = normalizeScaleGradeKey(m[2]);
    if (key) out.push({ start, end, grade: m[2], key });
  }
  return out.sort((a, b) => a.start - b.start);
}

function buildWho(text: string, base: Omit<WhoMention, 'internalMismatch' | 'sharedWithOtherScale' | 'canonicalKey' | 'displayFound'>): WhoMention {
  const internalMismatch = Boolean(base.enPart && base.koPart && base.enPart.key !== base.koPart.key);
  const canonicalKey = internalMismatch || base.clinicalParen?.kind === 'mixed' ? null : (base.enPart?.key ?? base.koPart?.key ?? null);
  const displayFound = base.clinicalParen ? `${text.slice(base.unitStart, base.unitEnd)} (${base.clinicalParen.content.trim()})` : text.slice(base.unitStart, base.unitEnd);
  return { ...base, internalMismatch, sharedWithOtherScale: isSharedScaleAt(text, base.unitStart), canonicalKey, displayFound };
}

function trailingParen(text: string, at: number): { rawEnd: number; paren: ParenPart } | null {
  const m = text.slice(at).match(/^(\s*\(([^)'"’”]+)\))/);
  if (!m) return null;
  const contentStart = at + m[1].indexOf('(') + 1;
  const contentEnd = at + m[1].lastIndexOf(')');
  const content = text.slice(contentStart, contentEnd);
  return { rawEnd: at + m[1].length, paren: { content, contentStart, contentEnd, kind: classifyParenContent(content, 'who') } };
}

function buildEnWho(text: string, start: number, fullEnd: number, enRaw: string, enStart: number, parenRaw: string | undefined, anchored: boolean): WhoMention | null {
  const enKey = normalizeWhoGradeToken(enRaw);
  if (!enKey) return null;
  const enEnd = enStart + enRaw.length;
  let koPart: WhoTextPart | undefined; let clinicalParen: ParenPart | undefined; let unitEnd = enEnd;
  if (parenRaw) {
    const off = text.indexOf(parenRaw, enEnd);
    const open = parenRaw.indexOf('('); const close = parenRaw.lastIndexOf(')');
    if (off >= 0 && close > open) {
      const contentStart = off + open + 1; const contentEnd = off + close;
      const content = text.slice(contentStart, contentEnd);
      const kind = classifyParenContent(content, 'who');
      if (kind === 'pure_grade') {
        const l = content.match(/^\s*/)?.[0].length ?? 0; const r = content.match(/\s*$/)?.[0].length ?? 0;
        koPart = { text: content.slice(l, content.length - r), start: contentStart + l, end: contentEnd - r, key: koreanWhoKey(content)! };
        unitEnd = off + close + 1;
      } else {
        clinicalParen = { content, contentStart, contentEnd, kind };
      }
    }
  }
  return buildWho(text, { start, end: fullEnd, grade: enRaw, unitStart: enStart, unitEnd, enPart: { text: enRaw, start: enStart, end: enEnd, key: enKey }, anchored, ...(koPart ? { koPart } : {}), ...(clinicalParen ? { clinicalParen } : {}) });
}

function buildKoEnWho(text: string, start: number, fullEnd: number, koRaw: string, koStart: number, enRaw: string, enStart: number, closeEnd: number, anchored: boolean): WhoMention | null {
  const koKey = koreanWhoKey(koRaw); const enKey = normalizeWhoGradeToken(enRaw);
  if (!koKey || !enKey) return null;
  const tr = trailingParen(text, closeEnd);
  const clinicalParen = tr && tr.paren.kind !== 'pure_grade' ? tr.paren : undefined;
  return buildWho(text, {
    start, end: clinicalParen ? tr!.rawEnd : fullEnd, grade: enRaw,
    unitStart: koStart, unitEnd: closeEnd, koPart: { text: koRaw, start: koStart, end: koStart + koRaw.length, key: koKey },
    enPart: { text: enRaw, start: enStart, end: enStart + enRaw.length, key: enKey }, anchored, ...(clinicalParen ? { clinicalParen } : {}),
  });
}

function extractWho(text: string, excluded: ReadonlyArray<{ start: number; end: number }>): WhoMention[] {
  const out: WhoMention[] = [];
  const rules: Array<{ re: RegExp; unanchored?: boolean; make: (m: RegExpMatchArray, s: number, e: number) => WhoMention | null }> = [
    {
      re: new RegExp(`${WHO_PREFIX_SOURCE}['"‘“]?(${WHO_KO_TOKEN_SOURCE})\\s*\\(\\s*(${WHO_EN_TOKEN_SOURCE})\\s*\\)['"’”]?`, 'gi'),
      make: (m, s, e) => { const k = m[0].lastIndexOf(m[1]); const n = m[0].indexOf(m[2], k + m[1].length); return buildKoEnWho(text, s, e, m[1], s + k, m[2], s + n, s + m[0].indexOf(')', n + m[2].length) + 1, true); },
    },
    {
      re: new RegExp(`${WHO_PREFIX_SOURCE}['"‘“]?(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])(\\s*\\([^)'"’”]+\\))?['"’”]?`, 'gi'),
      make: (m, s, e) => buildEnWho(text, s, e, m[1], s + m[0].lastIndexOf(m[1], m[0].length - (m[2]?.length ?? 0)), m[2], true),
    },
    {
      re: new RegExp(`${WHO_PREFIX_SOURCE}['"‘“]?(${WHO_KO_TOKEN_SOURCE})['"’”]?(?=$|[\\s,.)/·]|(?:으로|로|등급|인과성|수준|범주|분류|평가|판정|소견|입니다|이다|이며|이고))`, 'gi'),
      make: (m, s, e) => {
        const key = koreanWhoKey(m[1]); if (!key) return null;
        const ks = s + m[0].lastIndexOf(m[1]); const tr = trailingParen(text, e);
        const cp = tr && tr.paren.kind !== 'pure_grade' ? tr.paren : undefined;
        return buildWho(text, { start: s, end: cp ? tr!.rawEnd : e, grade: m[1], unitStart: ks, unitEnd: ks + m[1].length, koPart: { text: m[1], start: ks, end: ks + m[1].length, key }, anchored: true, ...(cp ? { clinicalParen: cp } : {}) });
      },
    },
    {
      re: new RegExp(`(${WHO_KO_TOKEN_SOURCE})\\s*\\(\\s*(${WHO_EN_TOKEN_SOURCE})\\s*\\)`, 'gi'), unanchored: true,
      make: (m, s, e) => buildKoEnWho(text, s, e, m[1], s + m[0].indexOf(m[1]), m[2], s + m[0].indexOf(m[2], m[1].length), e, false),
    },
    {
      re: new RegExp(`(?<![A-Za-z])(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])(\\s*\\([^)'"’”]+\\))?['"’”]?(?=\\s*(?:로|으로|등급|인과성|수준|가능성|범주|분류|평가|판정|소견|입니다|이다|이며|이고|[.,;!?]|$))`, 'gi'), unanchored: true,
      make: (m, s, e) => buildEnWho(text, s, e, m[1], s + m[0].indexOf(m[1]), m[2], false),
    },
  ];
  for (const rule of rules) {
    for (const m of text.matchAll(rule.re)) {
      const s = m.index ?? 0; const e = s + m[0].length;
      if (overlaps(s, e, [...excluded, ...out]) || (rule.unanchored && isOwnedByOtherScale(text, s))) continue;
      const item = rule.make(m, s, e);
      if (item) out.push(item);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 단일 패스 척도 귀속 파서: 한국형·Naranjo·K-ADR 구간을 먼저 소유시킨 뒤 나머지를 WHO로 해석한다. */
export function parseOpinionScaleMentions(text: string): ParsedOpinionMentions {
  const kor = parseScoreMentions(text, 'kor');
  const naranjo = parseScoreMentions(text, 'naranjo');
  const scores = [...kor, ...naranjo];
  const korGradeOnly = parseGradeOnly(text, GRADE_ONLY_RE.kor, scores);
  const naranjoGradeOnly = parseGradeOnly(text, GRADE_ONLY_RE.naranjo, scores);
  const kAdrGradeOnly = parseGradeOnly(text, GRADE_ONLY_RE.kadr, scores);
  return { kor, naranjo, korGradeOnly, naranjoGradeOnly, who: extractWho(text, [...scores, ...korGradeOnly, ...naranjoGradeOnly, ...kAdrGradeOnly]) };
}

/** 원문에서 WHO-UMC 언급을 구조화된 단일 단위로 추출한다(NFKC 미변환, UTF-16 오프셋 보존). */
export function extractWhoMentions(text: string, excludedSpans: ReadonlyArray<{ start: number; end: number }> = []): WhoMention[] {
  return excludedSpans.length > 0 ? extractWho(text, excludedSpans) : parseOpinionScaleMentions(text).who;
}

/** 평가표와 대조할 언급을 고른다. 평가표와 같은 값이 있으면 그것을 쓰고, 없으면 마지막 언급을 쓴다. */
export const comparedMention = <T>(mentions: readonly T[], matches: (m: T) => boolean): T | undefined =>
  mentions.find(matches) ?? mentions[mentions.length - 1];

/** 평가표와 같은 값 외에 다른 등급·점수도 적혀 있을 때의 참고 안내(정규화 키 기준으로 중복 비교). */
export function otherValuesNotice(label: string, entries: ReadonlyArray<{ key: string | null; display: string }>, expectedKey: string): string | null {
  const expectedLower = expectedKey.toLowerCase();
  const others = entries.filter((e) => (e.key ?? e.display).toLowerCase() !== expectedLower);
  return others.length > 0 && others.length < entries.length
    ? `검토의견에 평가표(${label} ${expectedKey})와 다른 값(${[...new Set(others.map((o) => o.display))].join(', ')})도 적혀 있습니다. 결론이 맞는지 참고하세요.`
    : null;
}
