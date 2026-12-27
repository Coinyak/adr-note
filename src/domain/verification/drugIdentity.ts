import { BUILTIN_KO_EN_GENERIC_MAP } from '../../utils/drugQuery';
import { drugNameMatches } from '../../utils/drugNameMatch';
import { normalizeDrugName } from './numericEvidence';

const STRENGTH_RE =
  /\d+(?:[.,/]\d+)*\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|u(?![A-Za-z0-9_]))(?:\/(?:\d+(?:[.,]\d+)?\s*)?[A-Za-z]+)?/gi;
const FORM_RE =
  /(?:(?<=^|\s)(?:vials?|amp(?:ule|oule)?s?|tab(?:let)?s?|cap(?:sule)?s?|inj(?:ection)?|syr(?:inge)?s?|pens?|bags?|bottles?|sol(?:ution)?|susp(?:ension)?|prefilled|바이알|앰플|시린지|프리필드|주사(?:제|액)?|캡슐|정제?|주)(?=\s|$)|(?<=[가-힣]{2})(?:서방정|서방|정|캡슐|주사제|주사액|주사|주|액|시럽)$)/gi;
const ROUTE_RE = /\b(?:PO|IV|IM|SC|SQ|PR|oral)\b|(?:경구|정맥|피하|근육|주입)\s*(?:투여|주사)?/gi;
const MODIFIER_RE = /\b(?:ER|SR|XR|CR|SEMI|JR|FORTE)\b|(?<=^|[\s-])(?:서방정?|이알|세미|주니어|포르테)(?=$|[\s-]|정|(?:서방정?)$)|(?<=[가-힣]{2})(?:서방정?|이알|세미|주니어|포르테)(?=$|\s|정|(?:서방정?)$)/gi;
const TRAILING_PAREN_LEFT_RE = /([\p{L}][\p{L}\p{N}\s-]{1,36}?)\s*$/u;

/** 제형·함량 접미사를 정규화한다. 한쪽에만 있어도 별도 허가 품목으로 구분한다. */
export function canonicalModifiers(raw: string): string[] {
  const mods = new Set<string>();
  for (const match of String(raw || '').matchAll(MODIFIER_RE)) {
    const low = match[0].toLowerCase();
    if (low === '서방' || low === '서방정' || low === '이알' || low === 'er' || low === 'sr' || low === 'xr' || low === 'cr') mods.add('er');
    else if (low === '세미' || low === 'semi') mods.add('semi');
    else if (low === '주니어' || low === 'jr') mods.add('jr');
    else if (low === '포르테' || low === 'forte') mods.add('forte');
  }
  return Array.from(mods).sort();
}

function stripToBaseName(raw: string): string {
  const outside = String(raw || '').normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ');
  const cleaned = outside
    .replace(STRENGTH_RE, ' ')
    .replace(ROUTE_RE, ' ')
    .replace(MODIFIER_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(FORM_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const norm = normalizeDrugName(cleaned);
  return norm.length >= 2 && !/^\d+$/.test(norm) ? norm : '';
}

/** 제형 접미사(ER/SEMI 등)를 보존하는 약물 식별 키(`alpha#er` vs `alpha`). */
export function drugIdentityKey(raw: string): string {
  const base = stripToBaseName(raw);
  if (!base) return '';
  const mods = canonicalModifiers(String(raw || '').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' '));
  return mods.length > 0 ? `${base}#${mods.join(',')}` : base;
}

/**
 * 기존 `BUILTIN_KO_EN_GENERIC_MAP`에서 1-hop 직접 별칭 쌍만 만든다.
 * 같은 영문 성분명이 여러 행에 걸쳐 있으면(단일제·복합제 공존 등) 성분을 합치지 않고,
 * 추이 합병(Union-Find)도 쓰지 않는다.
 */
function buildDirectBuiltinPairs(): {
  directLinks: Map<string, Set<string>>;
  genericKeys: Set<string>;
  genericsByTerm: Map<string, Set<string>>;
  termsByGeneric: Map<string, Set<string>>;
  displayByNorm: Map<string, string>;
} {
  const directLinks = new Map<string, Set<string>>();
  const genericKeys = new Set<string>();
  const genericsByTerm = new Map<string, Set<string>>();
  const termsByGeneric = new Map<string, Set<string>>();
  const displayByNorm = new Map<string, string>();
  const genericCount = new Map<string, number>();

  for (const [, genericEn] of BUILTIN_KO_EN_GENERIC_MAP) {
    const key = normalizeDrugName(genericEn);
    genericKeys.add(key);
    genericCount.set(key, (genericCount.get(key) ?? 0) + 1);
  }
  const link = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    if (!directLinks.has(a)) directLinks.set(a, new Set());
    if (!directLinks.has(b)) directLinks.set(b, new Set());
    directLinks.get(a)!.add(b);
    directLinks.get(b)!.add(a);
  };
  const registerGeneric = (term: string, genericKey: string) => {
    if (!term || !genericKey) return;
    if (!genericsByTerm.has(term)) genericsByTerm.set(term, new Set());
    genericsByTerm.get(term)!.add(genericKey);
    if (!termsByGeneric.has(genericKey)) termsByGeneric.set(genericKey, new Set());
    termsByGeneric.get(genericKey)!.add(term);
  };
  const record = (raw: string) => {
    const norm = normalizeDrugName(raw);
    if (norm && !displayByNorm.has(norm)) displayByNorm.set(norm, raw.trim());
  };

  for (const [aliases, genericEn] of BUILTIN_KO_EN_GENERIC_MAP) {
    const genericKey = normalizeDrugName(genericEn);
    record(genericEn);
    registerGeneric(genericKey, genericKey);
    const members = aliases.map((alias) => {
      record(alias);
      return stripToBaseName(alias) || normalizeDrugName(alias);
    }).filter(Boolean);
    for (const member of members) registerGeneric(member, genericKey);
    if (genericCount.get(genericKey) === 1) members.push(genericKey);
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) link(members[i], members[j]);
    }
  }
  return { directLinks, genericKeys, genericsByTerm, termsByGeneric, displayByNorm };
}

const BUILTIN = buildDirectBuiltinPairs();

interface SourcePairsCache {
  sourceText: string;
  compactSource: string;
  pairs: Array<[string, string]>;
  displays: Map<string, string>;
}

let lastSourcePairsCache: SourcePairsCache | null = null;

/**
 * 원문 EMR(`sourceText`)에만 직접 적힌 1-hop 괄호 별칭 쌍을 읽는다.
 * - AI가 작성한 행(`rowDrugs`)의 괄호는 동일성 증거로 절대 쓰지 않는다.
 * - 같은 왼쪽 이름이 서로 다른 오른쪽 이름 2개 이상에 연결되면(예: `항생제(Cefazolin)`, `항생제(Vancomycin)`) 계열명으로 보고 폐기한다.
 */
function scanSourceDirectPairs(sourceText: string): SourcePairsCache {
  const text = String(sourceText || '');
  if (lastSourcePairsCache && lastSourcePairsCache.sourceText === text) {
    return lastSourcePairsCache;
  }
  const byLeft = new Map<string, Set<string>>();
  const displays = new Map<string, string>();
  // 100K+ EMR에서 Unicode 정규식 역추적을 피하도록 괄호 위치만 선형 스캔한다.
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '(' && ch !== '\uff08') continue;
    let closeIdx = -1;
    const limit = Math.min(text.length, i + 42);
    for (let j = i + 1; j < limit; j += 1) {
      const inner = text[j];
      if (inner === '(' || inner === '\uff08') break;
      if (inner === ')' || inner === '\uff09') {
        closeIdx = j;
        break;
      }
    }
    if (closeIdx < 0) continue;
    const innerLen = closeIdx - i - 1;
    if (innerLen < 2 || innerLen > 40) continue;
    const leftWindow = text.slice(Math.max(0, i - 48), i);
    const leftMatch = leftWindow.match(TRAILING_PAREN_LEFT_RE);
    if (!leftMatch) continue;
    const leftRaw = leftMatch[1].trim();
    const rightRaw = text.slice(i + 1, closeIdx).trim();
    i = closeIdx;
    if (/[+/]/.test(leftRaw.replace(STRENGTH_RE, '')) || /[+/]/.test(rightRaw.replace(STRENGTH_RE, ''))) continue;
    if (canonicalModifiers(leftRaw).join(',') !== canonicalModifiers(rightRaw).join(',')) continue;
    const left = stripToBaseName(leftRaw);
    const right = stripToBaseName(rightRaw);
    if (!left || !right || left === right) continue;
    if (!/^[a-z][a-z0-9-]{2,}$/.test(right) && !/^[a-z][a-z0-9-]{2,}$/.test(left)) continue;
    if (!byLeft.has(left)) byLeft.set(left, new Set());
    byLeft.get(left)!.add(right);
    if (!displays.has(left)) displays.set(left, leftRaw.replace(STRENGTH_RE, '').replace(/\s+/g, ' ').trim());
    if (!displays.has(right)) displays.set(right, rightRaw.replace(STRENGTH_RE, '').replace(/\s+/g, ' ').trim());
  }
  const pairs: Array<[string, string]> = [];
  for (const [left, rights] of byLeft) {
    if (rights.size === 1) pairs.push([left, [...rights][0]]);
  }
  const cached: SourcePairsCache = {
    sourceText: text,
    compactSource: normalizeDrugName(text),
    pairs,
    displays,
  };
  lastSourcePairsCache = cached;
  return cached;
}

export type DrugRelation = 'same' | 'uncertain' | 'different';
export type ModifierRelation = 'none' | 'invented' | 'omitted' | 'mismatch';

export interface DrugIdentityIndex {
  sameDrug(left: string, right: string): boolean;
  /** 중복 genericEn 행(타이레놀↔acetaminophen 등)을 'confirmed different'로 오판해 정상 용량을 지우지 않도록 구분한다. */
  relationOf(left: string, right: string): DrugRelation;
  /** 출처 문맥과 함께 단독 별칭·제형 생략을 판정한다(이름 하드코딩·매핑 증설 없음). */
  contextualRelation(sourceDrug: string, candidateDrug: string, candidateHasOwnDose: boolean): DrugRelation;
  knownMatchTerms: string[];
}

export function buildDrugIdentityIndex(params: {
  sourceText: string;
  knownDrugs: readonly string[];
  rowDrugs?: readonly string[];
}): DrugIdentityIndex {
  const sourcePairs = scanSourceDirectPairs(params.sourceText);
  const sourceWithoutParens = String(params.sourceText || '').normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ');
  const rowBaseKeys = new Set((params.rowDrugs ?? []).map((s) => stripToBaseName(String(s ?? ''))).filter(Boolean));
  const rawBaseByKey = new Map<string, Set<string>>();
  for (const raw of [...params.knownDrugs, ...(params.rowDrugs ?? [])]) {
    const clean = String(raw ?? '').normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ').replace(STRENGTH_RE, ' ').replace(ROUTE_RE, ' ').replace(/\s+/g, ' ').trim();
    const key = stripToBaseName(clean);
    if (!clean || !key) continue;
    if (!rawBaseByKey.has(key)) rawBaseByKey.set(key, new Set());
    rawBaseByKey.get(key)!.add(clean);
  }
  const hasStandaloneMention = (key: string): boolean => {
    const names = rawBaseByKey.get(key);
    if (!names) return false;
    for (const name of names) {
      if (drugNameMatches(sourceWithoutParens, name)) return true;
    }
    return false;
  };
  const direct = new Map<string, Set<string>>();
  const addLink = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    if (!direct.has(a)) direct.set(a, new Set());
    if (!direct.has(b)) direct.set(b, new Set());
    direct.get(a)!.add(b);
    direct.get(b)!.add(a);
  };
  for (const [a, b] of sourcePairs.pairs) addLink(a, b);

  const isDirectlyLinked = (baseA: string, baseB: string): boolean => (
    baseA === baseB
    || Boolean(BUILTIN.directLinks.get(baseA)?.has(baseB))
    || Boolean(direct.get(baseA)?.has(baseB))
  );

  const candidateTerms = new Set<string>();
  const compactSource = sourcePairs.compactSource;
  const allInputs = [...params.knownDrugs, ...(params.rowDrugs ?? [])].map((s) => s.trim()).filter(Boolean);

  for (const raw of allInputs) {
    const baseRaw = raw.replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ').replace(STRENGTH_RE, ' ').replace(ROUTE_RE, ' ').replace(/\s+/g, ' ').trim();
    if (baseRaw) candidateTerms.add(baseRaw);
    const baseKey = stripToBaseName(raw);
    if (!baseKey) continue;
    const mods = canonicalModifiers(raw.replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' '));
    const modSuffix = mods.length ? ` ${mods[0]}` : '';
    const neighbors = new Set([
      ...(BUILTIN.directLinks.get(baseKey) ?? []),
      ...(direct.get(baseKey) ?? []),
    ]);
    for (const genericKey of BUILTIN.genericsByTerm.get(baseKey) ?? []) {
      for (const peer of BUILTIN.termsByGeneric.get(genericKey) ?? []) {
        if (peer !== baseKey) neighbors.add(peer);
      }
    }
    for (const neighbor of neighbors) {
      if (!compactSource.includes(neighbor)) continue;
      const display = sourcePairs.displays.get(neighbor) ?? BUILTIN.displayByNorm.get(neighbor) ?? neighbor;
      candidateTerms.add(`${display}${modSuffix}`.trim());
    }
  }

  const sharesBuiltinGeneric = (baseA: string, baseB: string): boolean => {
    const gensA = BUILTIN.genericsByTerm.get(baseA);
    const gensB = BUILTIN.genericsByTerm.get(baseB);
    if (!gensA || !gensB) return false;
    for (const g of gensA) {
      if (gensB.has(g)) return true;
    }
    return false;
  };

  const modifierRelation = (sourceRaw: string, candidateRaw: string): ModifierRelation => {
    const src = canonicalModifiers(sourceRaw);
    const cand = canonicalModifiers(candidateRaw);
    if (src.join(',') === cand.join(',')) return 'none';
    if (src.length === 0 && cand.length > 0) return 'invented';
    if (src.length > 0 && cand.length === 0) return 'omitted';
    return 'mismatch';
  };

  const isHangulOnly = (s: string) => /[가-힣]/.test(s) && !/[a-z]/i.test(s);
  const isLatinOnly = (s: string) => /[a-z]/i.test(s) && !/[가-힣]/.test(s);

  const relationOf = (left: string, right: string): DrugRelation => {
    if (!left || !right) return 'different';
    const leftClean = String(left).normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ');
    const rightClean = String(right).normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ');
    if (/[+/]/.test(leftClean.replace(STRENGTH_RE, '')) !== /[+/]/.test(rightClean.replace(STRENGTH_RE, ''))) {
      return 'different';
    }
    if (canonicalModifiers(leftClean).join(',') !== canonicalModifiers(rightClean).join(',')) {
      return 'different';
    }
    const baseL = stripToBaseName(left);
    const baseR = stripToBaseName(right);
    if (!baseL || !baseR) return 'different';
    if (isDirectlyLinked(baseL, baseR)) return 'same';
    // 두 서로 다른 상품명 행(예: 로수젯 vs 크레스토)의 성분 일부 공유는 동일 품목 근거가 아니므로 different로 둔다.
    // 한쪽이 정식 성분명(genericKey)인 상품↔성분/한영 쌍(예: 타이레놀 ↔ acetaminophen)만 uncertain으로 보존한다.
    if (sharesBuiltinGeneric(baseL, baseR) && (BUILTIN.genericKeys.has(baseL) || BUILTIN.genericKeys.has(baseR))) {
      return 'uncertain';
    }
    return 'different';
  };

  const contextualRelation = (sourceDrug: string, candidateDrug: string, candidateHasOwnDose: boolean): DrugRelation => {
    const baseRel = relationOf(sourceDrug, candidateDrug);
    if (baseRel === 'same') return 'same';
    if (!sourceDrug || !candidateDrug) return 'different';
    const srcClean = String(sourceDrug).normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ');
    const candClean = String(candidateDrug).normalize('NFKC').replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ');
    if (/[+/]/.test(srcClean.replace(STRENGTH_RE, '')) !== /[+/]/.test(candClean.replace(STRENGTH_RE, ''))) {
      return 'different';
    }
    // 원문에 별도 품목으로 서로 직접 용량이 연결된 근거가 있으면 동일성 미확정이 아닌 별개 품목이다.
    if (candidateHasOwnDose) return 'different';
    const modRel = modifierRelation(srcClean, candClean);
    // 없는 ER 생성(invented)이나 상충 접미사(mismatch)는 차단한다.
    if (modRel === 'invented' || modRel === 'mismatch') return 'different';
    const baseS = stripToBaseName(sourceDrug);
    const baseC = stripToBaseName(candidateDrug);
    if (!baseS || !baseC) return 'different';
    // 원문(괄호 밖)에 서로 독립된 두 약이 모두 등장하고 공유 성분·직접 별칭이 없으면 별개 약물이다(1약 표 포함).
    if (
      !sharesBuiltinGeneric(baseS, baseC)
      && hasStandaloneMention(baseS)
      && hasStandaloneMention(baseC)
      && (rowBaseKeys.has(baseS) || rowBaseKeys.has(baseC))
    ) {
      return 'different';
    }
    // 단독 ER 생략(타이레놀이알서방정 → 타이레놀)은 일반정이 별도로 공존하지 않으면 확인 경고로 보존한다.
    if (modRel === 'omitted') {
      return isDirectlyLinked(baseS, baseC) || sharesBuiltinGeneric(baseS, baseC) ? 'uncertain' : 'different';
    }
    if (baseRel === 'uncertain') return 'uncertain';
    const regS = BUILTIN.genericsByTerm.has(baseS);
    const regC = BUILTIN.genericsByTerm.has(baseC);
    // 양쪽 모두 사전에 등록되고 공유 성분이 없는 경우(아스피린↔이부프로펜 등)는 확정 다른 성분이다.
    if (regS && regC && !sharesBuiltinGeneric(baseS, baseC)) return 'different';
    // 같은 성분을 공유하는 단일 표기 변이(아세트펜↔아세트아미노펜, 아모프렐↔암로디핀)는 원문에 별도 용량이 공존하지 않을 때만 확인 경고로 남긴다.
    if (sharesBuiltinGeneric(baseS, baseC)) return 'uncertain';
    // 미등록 한영 표기 차이(가상론↔Fictolon) 또는 사전 등록 1건+미등록 1건(Airtal↔aceclofenac)의 단독 별칭은 값 유지+확인으로 남긴다.
    const crossScript = (isHangulOnly(baseS) && isLatinOnly(baseC)) || (isLatinOnly(baseS) && isHangulOnly(baseC));
    if (crossScript || regS !== regC) return 'uncertain';
    return 'different';
  };

  const sameDrug = (left: string, right: string): boolean => relationOf(left, right) === 'same';

  return {
    sameDrug,
    relationOf,
    contextualRelation,
    knownMatchTerms: Array.from(candidateTerms).filter(Boolean).sort((a, b) => b.length - a.length),
  };
}
