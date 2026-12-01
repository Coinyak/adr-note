import type { AdrCase } from '../types/adr';
import { isPlaceholderText } from './adrUpdate';

const BUILTIN_KO_EN_GENERIC_MAP: Array<[readonly string[], string]> = [
  [['다잘렉스', 'darzalex'], 'daratumumab'],
  [['벨케이드', 'velcade'], 'bortezomib'],
  [['덱사메타손'], 'dexamethasone'],
  [['노바스크', '암로디핀'], 'amlodipine'],
  [['피라진아미드'], 'pyrazinamide'],
  [['리팜핀', '리팜피신'], 'rifampin'],
  [['마이암부톨', '에탐부톨'], 'ethambutol'],
  [['페치딘', '페티딘', 'pethidine'], 'meperidine'],
  [['나로핀', '로피바카인', 'naropin'], 'ropivacaine'],
  [['이소니아지드', '유한짓'], 'isoniazid'],
  [['아세트아미노펜', '타이레놀', 'paracetamol'], 'acetaminophen'],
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

const NOISE_TOKENS = new Set([
  // Units & strengths
  'mg', 'mcg', 'ug', 'kg', 'ml', 'iu', 'meq', 'mmol', 'hr', 'hrs', 'day', 'days',
  // Routes & dosage forms
  'iv', 'sc', 'sq', 'im', 'po', 'sl', 'pr', 'inh', 'top', 'ophth', 'it', 'ia',
  'tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'capsules',
  'inj', 'injection', 'sol', 'solution', 'susp', 'suspension', 'syr', 'syrup',
  'cream', 'oint', 'ointment', 'patch', 'vial', 'amp', 'ampoule', 'prefilled', 'syringe',
  'sr', 'er', 'xr', 'cr', 'dr', 'mr', 'xl', 'la', 'od', 'qd', 'bid', 'tid', 'qid', 'prn',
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

function extractFromSegments(text: string): string | undefined {
  for (const part of text.split(/[·,;/+]/)) {
    const cleaned = cleanEnglishIngredient(part);
    if (cleaned) return cleaned;
  }
  return undefined;
}

function extractFromTextPriority(text: string): string | undefined {
  if (!text.trim()) return undefined;
  const parenRe = /\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = parenRe.exec(text)) !== null) {
    const found = extractFromSegments(match[1]);
    if (found) return found;
  }
  const outside = text.replace(/\([^)]*\)/g, ' ');
  return extractFromSegments(outside);
}

/**
 * 의심약/병용약 표기에서 OpenFDA·PubMed 조회에 사용할 영문 성분명을 추출한다.
 * 괄호 내 영문 성분명 → 본문 영문명 → kpicQuery → 내장 한글↔영문 매핑 순으로 찾는다.
 */
export function extractEnglishGeneric(drugText: string, kpicQuery?: string): string | undefined {
  const fromDrug = extractFromTextPriority(drugText || '');
  if (fromDrug) return fromDrug;

  if (kpicQuery && kpicQuery.trim()) {
    const fromKpic = extractFromTextPriority(kpicQuery);
    if (fromKpic) return fromKpic;
  }

  const combined = `${drugText || ''} ${kpicQuery || ''}`.toLowerCase();
  for (const [keys, generic] of BUILTIN_KO_EN_GENERIC_MAP) {
    if (keys.some((k) => combined.includes(k))) {
      return generic;
    }
  }
  return undefined;
}

export interface LiteratureTarget {
  displayDrug: string;
  drugQuery: string;
  genericEn?: string;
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
 * 사례의 의심약 표(최대 4종) 또는 파생 약물명에서 문헌 조회 대상 목록을 추출한다.
 */
export function collectCaseLiteratureTargets(
  target: Pick<AdrCase, 'suspectRows'>,
  fallbackDrug?: string
): LiteratureTarget[] {
  const targetMap = new Map<string, LiteratureTarget>();
  for (const row of target.suspectRows) {
    if (isPlaceholderText(row.drug)) continue;
    const resolved = resolveLiteratureTarget(row);
    if (!resolved.displayDrug) continue;
    const dedupKey = buildLiteratureTargetKey(resolved);
    if (!targetMap.has(dedupKey)) {
      targetMap.set(dedupKey, resolved);
    }
    if (targetMap.size >= 4) break;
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
    pushUnique(extractEnglishGeneric(row.drug, row.kpicQuery));
    pushUnique(row.drug);
  }
  if (target.suspectedDrug && !isPlaceholderText(target.suspectedDrug)) {
    pushUnique(extractEnglishGeneric(target.suspectedDrug));
    pushUnique(target.suspectedDrug);
  }
  for (const adr of target.adrRows) {
    if (isPlaceholderText(adr.term)) continue;
    pushUnique(adr.term);
  }
  return terms;
}
