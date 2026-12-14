import type { AdrCase, LiteratureItem } from '../types/adr';
import { isPlaceholderText } from '../domain/adrUpdate';

export const BUILTIN_KO_EN_GENERIC_MAP: Array<[readonly string[], string]> = [
  [['알피트', '알피트주사', 'alpit'], 'cimetropium bromide'],
  [['아모프렐', 'amoprel'], 'amlodipine'],
  [['크레스토', '로수바스타틴', 'crestor'], 'rosuvastatin'],
  [['리피토', '아토르바스타틴', 'lipitor'], 'atorvastatin'],
  [['리바로', '피타바스타틴', 'livalo'], 'pitavastatin'],
  [['코자', '로사르탄', 'cozaar'], 'losartan'],
  [['트윈스타', 'twynsta'], 'telmisartan'],
  [['세비카', 'sevikar'], 'olmesartan'],
  [['로수젯', 'rosuzet'], 'rosuvastatin'],
  [['아토젯', 'atozet'], 'atorvastatin'],
  [['프로포폴', '포폴', 'propofol'], 'propofol'],
  [['미다졸람', '도미컴', 'midazolam', 'dormicum'], 'midazolam'],
  [['펜타닐', 'fentanyl'], 'fentanyl'],
  [['모르핀', 'morphine'], 'morphine'],
  [['디오반', '발사르탄', 'diovan'], 'valsartan'],
  [['미카르디스', '텔미사르탄', 'micardis'], 'telmisartan'],
  [['올메텍', '올메사르탄', 'olmetec'], 'olmesartan'],
  [['다잘렉스', 'darzalex'], 'daratumumab'],
  [['벨케이드', 'velcade'], 'bortezomib'],
  [['덱사메타손'], 'dexamethasone'],
  [['노바스크', '암로디핀'], 'amlodipine'],
  [['트리돌', '트라마돌', 'tridol'], 'tramadol'],
  [['울트라세트', '울트라셋', '울트라샛', 'ultracet'], 'tramadol'],
  [['맥페란', '메토클로프라미드', 'macperan'], 'metoclopramide'],
  [['나세아', '라모세트론', 'nasea'], 'ramosetron'],
  [['세파제돈', 'cefazedone'], 'cefazedone'],
  [['네비레트', '네비볼롤', 'nebilet'], 'nebivolol'],
  [['카나브', '피마사르탄', 'kanarb'], 'fimasartan'],
  [['플라빅스', '클로피도그렐', 'plavix'], 'clopidogrel'],
  [['판토라인', '판토프라졸', 'pantoline'], 'pantoprazole'],
  [['에페시나스', '아세클로페낙', 'epesinace'], 'aceclofenac'],
  [['아세트펜', 'acetphen'], 'acetaminophen'],
  [['피라진아미드'], 'pyrazinamide'],
  [['리팜핀', '리팜피신'], 'rifampin'],
  [['마이암부톨', '에탐부톨'], 'ethambutol'],
  [['페치딘', '페티딘', 'pethidine'], 'meperidine'],
  [['나로핀', '로피바카인', 'naropin'], 'ropivacaine'],
  [['이소니아지드', '유한짓'], 'isoniazid'],
  [['아세트아미노펜', '타이레놀', '세토펜', 'tylenol', 'paracetamol'], 'acetaminophen'],
  [['세프트리악손'], 'ceftriaxone'],
  [['반코마이신'], 'vancomycin'],
  [['암포테리신'], 'amphotericin b'],
  [['시프로플록사신'], 'ciprofloxacin'],
  [['레보플록사신'], 'levofloxacin'],
  [['메트포르민'], 'metformin'],
  [['아스피린'], 'aspirin'],
  [['이부프로펜'], 'ibuprofen'],
  [['알로푸리놀'], 'allopurinol'],
  [['카르바마제핀'], 'carbamazepine'],
];

const BRAND_TO_GENERIC_EN: Record<string, string> = {
  alpit: 'cimetropium bromide',
  amoprel: 'amlodipine',
  crestor: 'rosuvastatin',
  lipitor: 'atorvastatin',
  livalo: 'pitavastatin',
  cozaar: 'losartan',
  twynsta: 'telmisartan',
  sevikar: 'olmesartan',
  rosuzet: 'rosuvastatin',
  atozet: 'atorvastatin',
  dormicum: 'midazolam',
  diovan: 'valsartan',
  micardis: 'telmisartan',
  olmetec: 'olmesartan',
  darzalex: 'daratumumab',
  velcade: 'bortezomib',
  tridol: 'tramadol',
  ultracet: 'tramadol',
  macperan: 'metoclopramide',
  nasea: 'ramosetron',
  nebilet: 'nebivolol',
  kanarb: 'fimasartan',
  plavix: 'clopidogrel',
  pantoline: 'pantoprazole',
  epesinace: 'aceclofenac',
  acetphen: 'acetaminophen',
  tylenol: 'acetaminophen',
  naropin: 'ropivacaine',
  pethidine: 'meperidine',
  paracetamol: 'acetaminophen',
};

const NOISE_TOKENS = new Set([
  // Units & strengths
  'mg', 'mcg', 'ug', 'kg', 'ml', 'iu', 'meq', 'mmol', 'hr', 'hrs', 'day', 'days',
  // Routes & dosage forms
  'iv', 'sc', 'sq', 'im', 'po', 'sl', 'pr', 'inh', 'top', 'ophth', 'it', 'ia',
  'tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'capsules',
  'inj', 'injection', 'sol', 'solution', 'susp', 'suspension', 'syr', 'syrup',
  'premix', 'cream', 'oint', 'ointment', 'patch', 'vial', 'amp', 'ampoule', 'prefilled', 'syringe',
  'sr', 'er', 'xr', 'cr', 'dr', 'mr', 'xl', 'la', 'semi', 'jr', 'forte', 'ds',
  'od', 'qd', 'bid', 'tid', 'qid', 'prn',
  // Literature source labels
  'openfda', 'pubmed', 'dailymed', 'kpic', 'mfds', 'fda', 'ema',
  // Common pharmaceutical salts & modifiers
  'hcl', 'hydrochloride', 'sodium', 'potassium', 'calcium', 'magnesium',
  'sulfate', 'sulphate', 'maleate', 'besylate', 'mesylate', 'tartrate',
  'citrate', 'phosphate', 'acetate', 'succinate', 'fumarate', 'nitrate',
  'chloride', 'bromide', 'hydrate', 'monohydrate', 'dihydrate', 'hemihydrate',
  'trihydrate', 'anhydrous', 'liposomal', 'pegylated',
]);

function cleanEnglishIngredient(segment: string): string | undefined {
  const withoutDoses = segment
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|g|kg|ml|l|iu|u|meq|mmol|%)?\b/gi, ' ')
    .replace(/%/g, ' ');
  const rawWords = withoutDoses.match(/[a-zA-Z]+(?:-[a-zA-Z]+)*/g);
  if (!rawWords) return undefined;

  const kept: string[] = [];
  for (const raw of rawWords) {
    const low = raw.toLowerCase();
    if (NOISE_TOKENS.has(low)) continue;
    if (low.length >= 3 || (low === 'b' && kept[kept.length - 1] === 'amphotericin')) {
      kept.push(low);
    }
  }
  if (kept.length === 0 || !kept.some((w) => w.length >= 3)) {
    return undefined;
  }
  return kept.join(' ');
}

function extractAllFromSegments(text: string): string[] {
  const candidates: string[] = [];
  for (const part of text.split(/[·,;/+]/)) {
    const cleaned = cleanEnglishIngredient(part);
    if (cleaned && !candidates.includes(cleaned)) candidates.push(cleaned);
  }
  return candidates;
}

function selectPrimaryFromCandidates(candidates: string[]): string | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length > 1) {
    const nonAcetaminophen = candidates.find((c) => c !== 'acetaminophen' && c !== 'paracetamol');
    if (nonAcetaminophen) return nonAcetaminophen;
  }
  return candidates[0];
}

function extractAllFromText(text: string): string[] {
  if (!text.trim()) return [];
  const parenRe = /\(([^)]*)\)/g;
  const parenSegs: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = parenRe.exec(text)) !== null) {
    for (const seg of extractAllFromSegments(match[1])) {
      if (!parenSegs.includes(seg)) parenSegs.push(seg);
    }
  }
  if (parenSegs.length > 0) {
    const primary = selectPrimaryFromCandidates(parenSegs);
    return primary ? [primary, ...parenSegs.filter((s) => s !== primary)] : parenSegs;
  }
  const outside = text.replace(/\([^)]*\)/g, ' ');
  const outsideSegs = extractAllFromSegments(outside);
  const outsidePrimary = selectPrimaryFromCandidates(outsideSegs);
  return outsidePrimary ? [outsidePrimary, ...outsideSegs.filter((s) => s !== outsidePrimary)] : outsideSegs;
}

function canonicalGenericEn(raw?: string): string | undefined {
  if (!raw) return undefined;
  return BRAND_TO_GENERIC_EN[raw] || raw;
}

/**
 * 복합제 등 약물 표기에서 확인 가능한 모든 영문 성분명을 추출한다(대표 성분 우선).
 */
export function extractEnglishGenerics(drugText: string, kpicQuery?: string): string[] {
  const out: string[] = [];
  const pushCanonical = (raw?: string) => {
    const canon = canonicalGenericEn(raw);
    if (canon && !out.includes(canon)) out.push(canon);
  };
  for (const cand of extractAllFromText(drugText || '')) pushCanonical(cand);
  if (out.length > 0) return out;

  if (kpicQuery && kpicQuery.trim()) {
    for (const cand of extractAllFromText(kpicQuery)) pushCanonical(cand);
    if (out.length > 0) return out;
  }

  const combined = `${drugText || ''} ${kpicQuery || ''}`.toLowerCase();
  for (const [keys, generic] of BUILTIN_KO_EN_GENERIC_MAP) {
    if (keys.some((k) => combined.includes(k))) {
      pushCanonical(generic);
    }
  }
  return out;
}

/**
 * 의심약/병용약 표기에서 OpenFDA·PubMed 조회에 사용할 대표 영문 성분명을 추출한다.
 * 괄호 내 영문 성분명 → 본문 영문명 → kpicQuery → 내장 한글↔영문 매핑 순으로 찾는다.
 */
export function extractEnglishGeneric(drugText: string, kpicQuery?: string): string | undefined {
  return extractEnglishGenerics(drugText, kpicQuery)[0];
}

export interface LiteratureTarget {
  displayDrug: string;
  drugQuery: string;
  genericEn?: string;
  rowIndex?: number;
}

/**
 * SuspectRow에서 화면 진행 표시명(displayDrug), 국내 허가 조회명(drugQuery),
 * 영문 성분명(genericEn)을 분리한다.
 */
export function resolveLiteratureTarget(row: { drug: string; kpicQuery?: string }): LiteratureTarget {
  const displayDrug = (row.drug || '').split(/[+(,]/)[0].trim();
  const drugQuery = row.kpicQuery?.trim() || displayDrug;
  const genericEn = extractEnglishGeneric(row.drug, row.kpicQuery);
  return { displayDrug, drugQuery, genericEn };
}

/** 문헌 조회 대상의 중복·차집합 비교용 정규화 키를 만든다. */
export function buildLiteratureTargetKey(target: LiteratureTarget): string {
  return `${target.drugQuery.toLowerCase()}::${target.genericEn || ''}`;
}

/**
 * 사례의 의심약 표(최대 8종·복합제 보조 성분 포함) 또는 파생 약물명에서 문헌 조회 대상 목록을 추출한다.
 */
export function collectCaseLiteratureTargets(
  target: Pick<AdrCase, 'suspectRows'>,
  fallbackDrug?: string
): LiteratureTarget[] {
  const targetMap = new Map<string, LiteratureTarget>();
  const validRows: Array<{ row: AdrCase['suspectRows'][number]; resolved: LiteratureTarget; rowIndex: number }> = [];
  for (const row of target.suspectRows) {
    if (isPlaceholderText(row.drug)) continue;
    const base = resolveLiteratureTarget(row);
    if (!base.displayDrug) continue;
    const rowIndex = validRows.length;
    const resolved: LiteratureTarget = { ...base, rowIndex };
    validRows.push({ row, resolved, rowIndex });
    const dedupKey = buildLiteratureTargetKey(resolved);
    if (!targetMap.has(dedupKey)) {
      targetMap.set(dedupKey, resolved);
    }
    if (targetMap.size >= 8) break;
  }
  if (targetMap.size < 8) {
    for (const { row, resolved, rowIndex } of validRows) {
      const allGenerics = extractEnglishGenerics(row.drug, row.kpicQuery);
      for (const secondary of allGenerics) {
        if (secondary === resolved.genericEn) continue;
        const secondaryTarget: LiteratureTarget = {
          displayDrug: `${resolved.displayDrug} (${secondary})`,
          drugQuery: resolved.drugQuery,
          genericEn: secondary,
          rowIndex,
        };
        const secKey = buildLiteratureTargetKey(secondaryTarget);
        if (!targetMap.has(secKey)) {
          targetMap.set(secKey, secondaryTarget);
        }
        if (targetMap.size >= 8) break;
      }
      if (targetMap.size >= 8) break;
    }
  }
  if (targetMap.size > 0) {
    return Array.from(targetMap.values());
  }
  const trimmedFallback = (fallbackDrug || '').trim();
  if (!trimmedFallback) {
    return [];
  }
  return [
    {
      displayDrug: trimmedFallback,
      drugQuery: trimmedFallback,
      genericEn: extractEnglishGeneric(trimmedFallback),
    },
  ];
}

const CITATION_IDENTIFIER_RE =
  /(?:https?:\/\/(?:www\.)?pubmed\.ncbi\.nlm\.nih\.gov\/\d{5,9}\b|\bPMID\s*[:#]?\s*\d{5,9}\b|\bPubMed\s+\d{5,9}\b|\b10\.\d{4,9}\/[^\s<>"{}|\\^[\]`]+)/i;

/** 본문·검토의견에 PMID 또는 DOI 식별자가 포함되어 있는지 판별한다. */
export function hasCitationIdentifier(text: string): boolean {
  return Boolean(text && CITATION_IDENTIFIER_RE.test(text));
}

/** 인용 감사 시 문헌 제목과 대조할 사례 의심약·이상반응 키워드 목록을 추출한다. */
export function collectCitationExpectedTerms(
  target: Pick<AdrCase, 'suspectRows' | 'adrRows' | 'suspectedDrug'>
): string[] {
  const terms: string[] = [];
  const pushUnique = (val?: string) => {
    const t = (val || '').trim();
    if (!t || terms.includes(t)) return;
    terms.push(t);
  };
  for (const row of target.suspectRows) {
    if (isPlaceholderText(row.drug)) continue;
    for (const g of extractEnglishGenerics(row.drug, row.kpicQuery)) pushUnique(g);
    pushUnique(row.drug);
  }
  if (target.suspectedDrug && !isPlaceholderText(target.suspectedDrug)) {
    for (const g of extractEnglishGenerics(target.suspectedDrug)) pushUnique(g);
    pushUnique(target.suspectedDrug);
  }
  for (const adr of target.adrRows) {
    if (isPlaceholderText(adr.term)) continue;
    pushUnique(adr.term);
  }
  return terms;
}

export function isLinkOnlyLiteratureItem(item: Pick<LiteratureItem, 'status'>): boolean {
  const status = (item.status || '').trim();
  return (
    status.includes('본문 미추출') ||
    status === '직접 링크 연결됨' ||
    status === '허가사항 직접 확인'
  );
}

export type DrugIdentity = {
  raw: string;
  productStem: string;
  genericEn?: string;
  genericEns?: string[];
  strength?: string;
  form?: string;
  variant?: string;
  company?: string;
  isGenericRef?: boolean;
};

const COMPANY_PREFIXES = [
  '유한', '명문', '종근당', '한미', '대웅', '삼아', '녹십자', '보령', '일동', '동아',
  '제일', '화이자', '얀센', '노바티스', '사노피', '아스트라제네카', '로슈',
  '중외', '광동', '대원', '삼진', '동화', '부광', '환인', '명인', '현대', '일양', '경동', '신풍',
];

function normalizeStrengthUnits(text: string): string {
  return text
    .replace(/밀리그[램람]/g, 'mg')
    .replace(/마이크로그[램람]/g, 'mcg')
    .replace(/밀리리터|미리리터/g, 'ml')
    .replace(/그[램람]/g, 'g')
    .replace(/µg|ug/gi, 'mcg');
}

function extractNormalizedStrength(text: string): string | undefined {
  const normalized = normalizeStrengthUnits(text);
  const ratio = normalized.match(/\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|iu)\s*\/\s*(\d+(?:\.\d+)?\s*)?(ml|l)\b/i);
  if (ratio) {
    const vol = (ratio[3] || '').replace(/\s+/g, '');
    return `${ratio[1]}${ratio[2].toLowerCase()}/${vol}${ratio[4].toLowerCase()}`;
  }
  const single = normalized.match(/\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|%)\b/i);
  if (single) {
    return `${single[1]}${single[2].toLowerCase()}`;
  }
  return undefined;
}

function extractNormalizedForm(text: string): string | undefined {
  const cleaned = text.replace(/\((?:OpenFDA|PubMed|DailyMed|KPIC|MFDS)\)/gi, ' ');
  if (/(?:서방정|서방|이알|\b(?:sr|er|xr|cr)\b)/i.test(cleaned)) return 'er_tab';
  if (/(?:필름코팅정|제피정|정제|정(?![가-힣])|\btab(?:let)?s?\b)/i.test(cleaned)) return 'tab';
  if (/(?:캡슐|캅셀|\bcap(?:sule)?s?\b)/i.test(cleaned)) return 'cap';
  if (/(?:주사액|주사제|주사|주(?:\s|$|[0-9.(])|\b(?:inj(?:ection)?|iv|sc|sq|im)\b)/i.test(cleaned)) return 'inj';
  if (/(?:현탁액|시럽|내복액|액(?:\s|$|[0-9.(])|\b(?:sol(?:ution)?|syr(?:up)?|susp(?:ension)?)\b)/i.test(cleaned)) return 'sol';
  if (/(?:패치|패취|\bpatch\b)/i.test(cleaned)) return 'patch';
  if (/(?:연고|크림|\b(?:oint(?:ment)?|cream)\b)/i.test(cleaned)) return 'oint';
  return undefined;
}

function extractNormalizedVariant(text: string): string | undefined {
  const cleaned = text.replace(/\((?:OpenFDA|PubMed|DailyMed|KPIC|MFDS)\)/gi, ' ');
  if (/(?:세미|\bsemi\b)/i.test(cleaned)) return 'semi';
  if (/(?:주니어|\bjr\b)/i.test(cleaned)) return 'jr';
  if (/(?:포르테|\bforte\b)/i.test(cleaned)) return 'forte';
  if (/\bds\b/i.test(cleaned)) return 'ds';
  return undefined;
}

function extractNormalizedCompany(text: string): string | undefined {
  const parenCorp = text.match(/\(([가-힣A-Za-z0-9]{2,12}(?:제약|약품|양행|바이오|헬스케어|파마))\)/);
  if (parenCorp) {
    const inner = parenCorp[1].replace(/(?:제약|약품|양행|바이오|헬스케어|파마)$/, '');
    if (inner.length >= 2) return inner.toLowerCase();
  }
  const namedCorp = text.match(/([가-힣A-Za-z]{2,8})(?:제약|약품|양행|바이오)/);
  if (namedCorp) {
    return namedCorp[1].toLowerCase();
  }
  const trimmed = text.replace(/\([^)]*\)/g, ' ').trim();
  for (const prefix of COMPANY_PREFIXES) {
    if (trimmed.startsWith(prefix) && trimmed.length > prefix.length + 1) {
      return prefix.toLowerCase();
    }
  }
  return undefined;
}

function buildProductStem(text: string, company?: string): string {
  let s = normalizeStrengthUnits(text)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|l|iu|%)(?:\s*\/\s*\d*(?:\.\d+)?\s*(?:ml|l))?\b/gi, ' ')
    .replace(/(?:염산염|황산염|베실산염|말레산염|나트륨|칼륨|수화물|일수화물|이수화물|무수물)/g, ' ')
    .replace(/(?:제약|약품|양행|바이오|필름코팅정|서방정|제피정|정제|캡슐|캅셀|주사액|주사제|주사|현탁액|시럽|내복액)/g, ' ')
    .replace(/(?:이알|서방|\b(?:sr|er|xr|cr|iv|sc|sq|im|po|tab|tabs|tablet|cap|caps|inj|sol|syr)\b)/gi, ' ');
  s = s.replace(/[·,;/+\-_\s]/g, '').toLowerCase();
  if (company && s.startsWith(company) && s.length > company.length + 1) {
    s = s.slice(company.length);
  }
  s = s.replace(/(?:정|주|액)$/, '');
  return s;
}

/**
 * 제품명, 함량, 제형, 제조사(회사), 영문 성분명을 정규화해 추출한다.
 * 표기 방식("500 밀리그램" vs "500mg")이 달라도 동일 제품 식별이 가능하게 한다.
 */
export function parseDrugIdentity(text: string, kpicQuery?: string): DrugIdentity {
  const raw = (text || '').trim();
  const combined = [raw, kpicQuery?.trim()].filter(Boolean).join(' ');
  const company = extractNormalizedCompany(combined);
  const strength = extractNormalizedStrength(combined);
  const form = extractNormalizedForm(combined);
  const variant = extractNormalizedVariant(combined);
  const genericEn = extractEnglishGeneric(raw, kpicQuery);
  const genericEns = extractEnglishGenerics(raw, kpicQuery);
  const stemFromRaw = buildProductStem(raw, company);
  const stemFromKpic = kpicQuery ? buildProductStem(kpicQuery, company) : '';
  const productStem = stemFromRaw || stemFromKpic || genericEn || raw.toLowerCase();
  const isGenericRef = /\((?:OpenFDA|PubMed|DailyMed)\)\s*$/i.test(raw);
  return { raw, productStem, genericEn, genericEns, strength, form, variant, company, isGenericRef };
}

function hasIdentityConflict(a: DrugIdentity, b: DrugIdentity): boolean {
  if (a.company && b.company && a.company !== b.company) return true;
  if (a.strength && b.strength && a.strength !== b.strength) return true;
  if (a.form && b.form && a.form !== b.form) return true;
  if (!a.isGenericRef && !b.isGenericRef && (a.variant || '') !== (b.variant || '')) return true;
  return false;
}

export type LiteratureGroupMatchKind = 'product' | 'ingredient';

export interface GroupedLiteratureCard {
  key: string;
  displayTitle: string;
  genericEn?: string;
  company?: string;
  strength?: string;
  form?: string;
  variant?: string;
  role: string;
  items: Array<{ item: LiteratureItem; matchKind: LiteratureGroupMatchKind }>;
}

/**
 * 문헌 근거를 "동일 제품(제품명·함량·제형·회사) 우선 → 성분 공통 근거 병합" 규칙으로 약품당 한 카드로 묶는다.
 * 함량·제형·제조사가 서로 다른 제품은 절대 하나로 합치지 않는다.
 */
export function groupLiteratureByDrug(
  evidence: LiteratureItem[],
  caseDrugs: Array<{ drug: string; kpicQuery?: string; isSuspect?: boolean }> = []
): GroupedLiteratureCard[] {
  type Anchor = {
    key: string;
    displayTitle: string;
    identity: DrugIdentity;
    isSuspect: boolean;
  };
  const anchors: Anchor[] = [];
  const seenAnchorKeys = new Set<string>();
  const orderedRows = [
    ...caseDrugs.filter((r) => r.isSuspect !== false),
    ...caseDrugs.filter((r) => r.isSuspect === false),
  ];
  for (const row of orderedRows) {
    if (!row.drug || isPlaceholderText(row.drug)) continue;
    const identity = parseDrugIdentity(row.drug, row.kpicQuery);
    const key = [
      identity.company || '',
      identity.productStem,
      identity.strength || '',
      identity.form || '',
      identity.variant || '',
    ].join('::');
    if (seenAnchorKeys.has(key)) continue;
    seenAnchorKeys.add(key);
    anchors.push({
      key,
      displayTitle: row.drug.trim(),
      identity,
      isSuspect: row.isSuspect !== false,
    });
  }

  const groups: GroupedLiteratureCard[] = [];
  const groupByKey = new Map<string, GroupedLiteratureCard>();

  for (const item of evidence) {
    const itemIdentity = parseDrugIdentity(item.drug);
    let matchedAnchor: Anchor | undefined;
    let matchKind: LiteratureGroupMatchKind = 'product';

    // 1. 동일 제품(제품 stem 일치 + 함량/제형/회사 비충돌) 우선
    const rawCompact = item.drug.toLowerCase().replace(/\s+/g, '');
    matchedAnchor = anchors.find((anchor) => {
      if (hasIdentityConflict(anchor.identity, itemIdentity)) return false;
      if (anchor.identity.productStem && itemIdentity.productStem) {
        if (anchor.identity.productStem === itemIdentity.productStem) return true;
        if (
          anchor.identity.productStem.length >= 2 &&
          (rawCompact.includes(anchor.identity.productStem) ||
            (itemIdentity.productStem.length >= 2 &&
              (anchor.identity.productStem.includes(itemIdentity.productStem) ||
                itemIdentity.productStem.includes(anchor.identity.productStem))))
        ) {
          return true;
        }
      }
      return false;
    });

    // 2. 동일 성분(genericEn 우선 → 복합제 보조 성분 genericEns)으로 제품 카드에 편입
    if (!matchedAnchor && itemIdentity.genericEn) {
      matchedAnchor =
        anchors.find(
          (anchor) =>
            anchor.identity.genericEn === itemIdentity.genericEn &&
            !hasIdentityConflict(anchor.identity, itemIdentity)
        ) ??
        anchors.find(
          (anchor) =>
            Boolean(anchor.identity.genericEns?.includes(itemIdentity.genericEn!)) &&
            !hasIdentityConflict(anchor.identity, itemIdentity)
        );
      if (matchedAnchor) matchKind = 'ingredient';
    }

    let groupKey: string;
    let displayTitle: string;
    let identityForGroup: DrugIdentity;

    if (matchedAnchor) {
      groupKey = `anchor::${matchedAnchor.key}`;
      displayTitle = matchedAnchor.displayTitle;
      identityForGroup = matchedAnchor.identity;
    } else {
      // 보고서 행에 없는 문헌끼리도 함량/제형/회사가 충돌하지 않는 범위에서 제품/성분 기준으로 묶는다.
      const existingCompat = groups.find((grp) => {
          const identityForCard = parseDrugIdentity(grp.displayTitle);
          const grpId: DrugIdentity = {
            ...identityForCard,
            raw: grp.displayTitle,
            genericEn: grp.genericEn,
            strength: grp.strength,
            form: grp.form,
            variant: grp.variant ?? identityForCard.variant,
            company: grp.company,
          };
        if (hasIdentityConflict(grpId, itemIdentity)) return false;
        if (grpId.productStem && itemIdentity.productStem && grpId.productStem === itemIdentity.productStem) {
          return true;
        }
        return Boolean(grp.genericEn && itemIdentity.genericEn && grp.genericEn === itemIdentity.genericEn);
      });
      if (existingCompat) {
        existingCompat.items.push({
          item,
          matchKind: parseDrugIdentity(existingCompat.displayTitle).productStem === itemIdentity.productStem ? 'product' : 'ingredient',
        });
        if (/1순위|의심/.test(item.role) && !/1순위|의심/.test(existingCompat.role)) {
          existingCompat.role = item.role;
        }
        continue;
      }
      groupKey = `lit::${[
        itemIdentity.company || '',
        itemIdentity.productStem || item.drug.trim().toLowerCase(),
        itemIdentity.strength || '',
        itemIdentity.form || '',
        itemIdentity.variant || '',
      ].join('::')}`;
      displayTitle = item.drug.trim() || '의심약';
      identityForGroup = itemIdentity;
    }

    const existing = groupByKey.get(groupKey);
    if (existing) {
      existing.items.push({ item, matchKind });
      if (/1순위|의심/.test(item.role) && !/1순위|의심/.test(existing.role)) {
        existing.role = item.role;
      }
    } else {
      const card: GroupedLiteratureCard = {
        key: groupKey,
        displayTitle,
        genericEn: identityForGroup.genericEn,
        company: identityForGroup.company,
        strength: identityForGroup.strength,
        form: identityForGroup.form,
        variant: identityForGroup.variant,
        role: item.role,
        items: [{ item, matchKind }],
      };
      groupByKey.set(groupKey, card);
      groups.push(card);
    }
  }

  return groups;
}
