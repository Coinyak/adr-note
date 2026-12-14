import type {
  AdrCase,
  LlmConfig,
  PhiMaskItem,
  PhiMaskResult,
  ProviderKind,
  ProviderStatus,
  StructuredPhiTerm,
} from '../types/adr';
import { isOllamaCloudTag, resolveEffectiveProviderConfig } from './stageEffort';

const GENERIC_NON_NAMES = new Set([
  '미상',
  '불명',
  '없음',
  '환자',
  '성명',
  '이름',
  '익명',
  '해당없음',
  '남성',
  '여성',
  '소아',
  '성인',
  '약사',
  '의사',
  '간호사',
  '전문의',
  '전공의',
  '교수',
  '본인',
  '보호자',
  '의료진',
  '약제부',
  '약제팀',
  '원내',
  '외래',
  '병동',
  '담당약사',
  '담당의',
  '주치의',
  '확인되지',
  '보고서에',
  '기록됨',
  '기재됨',
  '미기재',
  '확인중',
  '미확인',
  '입력됨',
  '미입력',
]);

const GENERIC_NON_NAMES_ASCII = new Set([
  'unknown',
  'none',
  'na',
  'anonymous',
  'patient',
  'reporter',
  'author',
  'pharmacist',
  'physician',
  'doctor',
  'nurse',
  'female',
  'male',
  'adult',
  'child',
  'normal',
  'negative',
  'positive',
  'rash',
  'fever',
  'diagnosis',
]);

export function isGenericNonName(val: string): boolean {
  return GENERIC_NON_NAMES.has(val.trim());
}

function isAutoExtractedNonName(val: string): boolean {
  const trimmed = val.trim();
  return isGenericNonName(trimmed) || GENERIC_NON_NAMES_ASCII.has(trimmed.toLowerCase());
}

const PATIENT_NAME_KEY_RE = /^(?:환자\s*(?:명|성명|이름)?|보호자\s*(?:명|성명|이름)?|성명|이름|patient(?:\s*name)?|name)$/i;

export function collectPatientNames(c: AdrCase, extraText: string): string[] {
  const names = new Set<string>();
  const addIfValid = (raw: string) => {
    const trimmed = raw.trim();
    if (Array.from(trimmed).length >= 2 && !isGenericNonName(trimmed)) {
      names.add(trimmed);
    }
  };
  const addVariants = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const variants = new Set<string>([trimmed]);
    let core = trimmed.replace(/\s*[\(（][^)）]*[\)）]\s*$/, '').trim();
    variants.add(core);
    core = core.replace(/\s*(?:남성|여성|남|여|male|female)?\s*\d{1,3}\s*(?:세|살|y|Y)?\s*$/i, '').trim();
    variants.add(core);
    core = core.replace(/\s*\d{1,3}\s*\/\s*[FM]\s*$/i, '').trim();
    variants.add(core);
    core = core.replace(/\s*(?:남성|여성|남|여|male|female)\s*$/i, '').trim();
    variants.add(core);
    for (const variant of variants) {
      addIfValid(variant);
      const compact = variant.replace(/\s+/g, '');
      if (/[가-힣]/.test(variant) && compact !== variant) addIfValid(compact);
    }
  };
  addVariants(c.patientName);
  for (const m of c.meta) {
    if (PATIENT_NAME_KEY_RE.test(m.k.trim()) && m.v.trim()) {
      addVariants(m.v);
    }
  }
  const combined = `${c.title}\n${c.rawEmr}\n${c.detail}\n${extraText}`;
  const reLabelExplicit = /(?:Patient\s*Name|성명|보호자\s*(?:명|성명|이름)?|Guardian(?:\s*Name)?|환자\s*(?:성명|명|이름))\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Za-z][A-Za-z*]{1,19}(?:[ \t]+[A-Za-z][A-Za-z*]{1,19}){0,2})/gi;
  const reLabelGeneric = /(?:Patient|환자(?:성명|명|이름)?)\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})/g;
  for (const match of combined.matchAll(reLabelExplicit)) {
    if (match[1] && !isAutoExtractedNonName(match[1])) addIfValid(match[1]);
  }
  for (const match of combined.matchAll(reLabelGeneric)) {
    if (match[1] && !isAutoExtractedNonName(match[1])) addIfValid(match[1]);
  }
  const reMask = /([가-힣][OO○*]{2})/g;
  for (const match of combined.matchAll(reMask)) {
    if (match[1]) addIfValid(match[1]);
  }
  return Array.from(names);
}

function isAsciiDigit(ch: string | undefined): boolean {
  return Boolean(ch && ch >= '0' && ch <= '9');
}

function isFullWidthDigit(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 0xff10 && code <= 0xff19;
}

function isDigitLike(ch: string | undefined): boolean {
  return isAsciiDigit(ch) || isFullWidthDigit(ch);
}

/** Normalizes full-width digits for detection while keeping the original text for replacement. */
export function normalizeFullWidthDigits(text: string): string {
  return text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function hasDigitBoundary(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : undefined;
  const next = end < text.length ? text[end] : undefined;
  return !isDigitLike(prev) && !isDigitLike(next);
}

function hasHangulSuffix(text: string, end: number): boolean {
  const next = end < text.length ? text[end] : '';
  return next >= '가' && next <= '힣';
}

function hasAsciiAlphaSuffix(text: string, end: number): boolean {
  const next = end < text.length ? text[end] : '';
  return /[A-Za-z]/.test(next);
}

function isValidRrnYymmdd(s: string): boolean {
  const digits = s.replace(/\D/g, '');
  if (digits.length !== 13) return false;
  const mm = Number(digits.slice(2, 4));
  const dd = Number(digits.slice(4, 6));
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
}

function precededByIssnOrIsbn(text: string, start: number): boolean {
  const before = text.slice(0, start).replace(/[:：\s]+$/, '');
  return /(?:ISSN|ISBN)$/i.test(before);
}

type BoundaryMode = 'digit' | 'ascii-word' | 'exact';

function hasAsciiWordBoundary(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : '';
  const next = end < text.length ? text[end] : '';
  return !/[A-Za-z]/.test(prev) && !/[A-Za-z]/.test(next);
}

function replaceWithMode(
  text: string,
  needle: string,
  replacement: string,
  mode: BoundaryMode,
  filter?: (start: number, end: number) => boolean,
): { next: string; count: number } {
  if (!needle) return { next: text, count: 0 };
  let out = '';
  let last = 0;
  let count = 0;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    const end = idx + needle.length;
    const boundaryOk = mode === 'exact'
      || (mode === 'digit' ? hasDigitBoundary(text, idx, end) : hasAsciiWordBoundary(text, idx, end));
    if (!isProtectedSpan(text, idx, end) && boundaryOk && (!filter || filter(idx, end))) {
      out += text.slice(last, idx) + replacement;
      last = end;
      count += 1;
    }
    idx = text.indexOf(needle, end);
  }
  if (count === 0) return { next: text, count: 0 };
  out += text.slice(last);
  return { next: out, count };
}

const DOB_LABELS = ['생년월일', '생일', '출생일', '출생연월일', '출생', 'DOB', 'D.O.B.', 'D.O.B', 'Birth', 'Birth Date', 'Born', 'Date of Birth'];
const ADDRESS_LABELS = ['주소', '거주지', 'Address'];
const REG_LABELS = ['환자 등록번호', '등록번호', '등록 번호', '병록번호', '차트번호', '차트 번호', '환자번호', '환자 번호', '수진번호', '수진 번호', '접수번호', '접수 번호', '진료번호', '진료 번호', '의무기록번호', '환자ID', '환자 ID', 'MRN', 'Chart No', 'Chart No.', 'Hospital ID', 'Hospital No'];

function precededByAnyLabel(text: string, start: number, labels: string[]): boolean {
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const before = text
    .slice(lineStart, start)
    .trimEnd()
    .replace(/[:：=#]\s*$/, '')
    .trimEnd()
    .toLowerCase();
  return labels.some((label) => before.endsWith(label.toLowerCase()));
}

function isSpecificStructuredAddress(value: string): boolean {
  return Array.from(value).length >= 8 && /[\s\d]/.test(value);
}

function isClinicalOrLiteratureContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 20), start);
  const after = text.slice(end, Math.min(text.length, end + 14));
  if (/(?:PMID|ISSN|ISBN|DOI|로트|Lot)\s*[:：=#]?\s*$/i.test(before)) return true;
  if (/^(?:\s*(?:mg|g|kg|mL|ml|L|IU|unit|units|정|캡슐|tab|밀리그램|그램|밀리리터)(?![\p{L}\p{N}_]))/iu.test(after)) return true;
  if (/^\s*[-./년월]\s*\d/.test(after) || /\d{2,4}\s*[-./년월]\s*$/.test(before)) return true;
  return false;
}

const PROMPT_SPLIT = '<<<ADR_NOTE_PROMPT_SPLIT>>>';
const PHI_TOKEN_RE = /^\[[A-Z]+_\d+\]$/;

/** True when a candidate overlaps an existing token or the prompt role delimiter. */
function isProtectedSpan(text: string, start: number, end: number): boolean {
  const open = text.lastIndexOf('[', end);
  if (open !== -1) {
    const close = text.indexOf(']', open);
    if (
      close !== -1 &&
      open < end &&
      close + 1 > start &&
      PHI_TOKEN_RE.test(text.slice(open, close + 1))
    ) {
      return true;
    }
  }
  const split = text.lastIndexOf(PROMPT_SPLIT, end);
  return split !== -1 && split < end && split + PROMPT_SPLIT.length > start;
}

/**
 * Mirrors `src-tauri/src/clinical/phi.rs` (`mask_phi_with_terms`) for offline browser preview
 * and local fallback testing.
 */
export function previewPhiMaskLocal(
  text: string,
  patientNames: string[],
  extraTerms: string[] = [],
  structuredTerms: StructuredPhiTerm[] = [],
): PhiMaskResult {
  let masked = text;
  const tokens: Record<string, string> = {};
  const items: PhiMaskItem[] = [];
  const prefixCounts: Record<string, number> = {};
  const reservedTokens = new Set<string>();
  const generatedTokens = new Set<string>();
  for (const match of text.matchAll(/\[[A-Z]+_\d+\]/g)) reservedTokens.add(match[0]);

  const tokenCandidate = (prefix: string) => {
    let nextIdx = (prefixCounts[prefix] || 0) + 1;
    let tok = `[${prefix}_${nextIdx}]`;
    while (reservedTokens.has(tok) || generatedTokens.has(tok)) {
      nextIdx += 1;
      tok = `[${prefix}_${nextIdx}]`;
    }
    return { tok, nextIdx };
  };
  const commitToken = (prefix: string, tok: string, nextIdx: number) => {
    prefixCounts[prefix] = nextIdx;
    generatedTokens.add(tok);
  };

  const recordMasked = (
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    val: string,
    digitBoundary: boolean,
    filter?: (start: number, end: number) => boolean,
    modeOverride?: BoundaryMode,
  ): number => {
    if (!val) return 0;
    const { tok, nextIdx } = tokenCandidate(prefix);
    const isAsciiAlphaTerm = /[A-Za-z]/.test(val) && /^[ -~]+$/.test(val);
    const mode: BoundaryMode = modeOverride ?? (digitBoundary
      ? 'digit'
      : isAsciiAlphaTerm ? 'ascii-word' : 'exact');
    const res = replaceWithMode(masked, val, tok, mode, filter);
    if (res.count === 0) return 0;
    masked = res.next;
    commitToken(prefix, tok, nextIdx);
    tokens[tok] = val;
    items.push({ token: tok, category, label, original: val, count: res.count });
    return res.count;
  };

  const applyTokenRanges = (
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    ranges: Array<{ start: number; end: number; original: string }>,
  ): number => {
    if (ranges.length === 0) return 0;
    // Replacing overlapping or duplicate ranges would shift the offsets of the
    // later replacements and corrupt the text (the Rust mirror panics). Keep one
    // non-overlapping range per address value.
    const kept: Array<{ start: number; end: number; original: string }> = [];
    let lastEnd = -1;
    for (const range of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
      if (range.end <= range.start || range.start < lastEnd) continue;
      kept.push(range);
      lastEnd = range.end;
    }
    if (kept.length === 0) return 0;
    const groups = new Map<string, Array<{ start: number; end: number }>>();
    for (const range of kept) {
      const group = groups.get(range.original) ?? [];
      group.push({ start: range.start, end: range.end });
      groups.set(range.original, group);
    }
    const replacements: Array<{ start: number; end: number; token: string }> = [];
    for (const [original, offsets] of groups) {
      const { tok, nextIdx } = tokenCandidate(prefix);
      commitToken(prefix, tok, nextIdx);
      tokens[tok] = original;
      items.push({ token: tok, category, label, original, count: offsets.length });
      for (const offset of offsets) replacements.push({ ...offset, token: tok });
    }
    replacements.sort((a, b) => b.start - a.start);
    for (const replacement of replacements) {
      masked = `${masked.slice(0, replacement.start)}${replacement.token}${masked.slice(replacement.end)}`;
    }
    return kept.length;
  };

  const recordLabeled = (
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    val: string,
    labels: string[],
    requireRightBoundary = false,
  ): number => {
    if (!val) return 0;
    const normalized = normalizeFullWidthDigits(masked);
    const normalizedVal = normalizeFullWidthDigits(val);
    const ranges: Array<{ start: number; end: number; original: string }> = [];
    let idx = normalized.indexOf(normalizedVal);
    while (idx !== -1) {
      const end = idx + normalizedVal.length;
      const next = normalized[end];
      const rightOk = !requireRightBoundary
        || (!isDigitLike(next) && !/[A-Za-z]/.test(next ?? ''));
      if (
        rightOk &&
        precededByAnyLabel(normalized, idx, labels) &&
        !isProtectedSpan(masked, idx, end)
      ) {
        ranges.push({ start: idx, end, original: masked.slice(idx, end) });
      }
      idx = normalized.indexOf(normalizedVal, end);
    }
    return applyTokenRanges(prefix, category, label, ranges);
  };

  const recordMaskedRanges = (
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    ranges: Array<{ start: number; end: number; original: string }>,
  ): number => applyTokenRanges(prefix, category, label, ranges);

  const recordNormalizedOccurrences = (
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    value: string,
    requireRightBoundary: boolean,
    filter: (snapshot: string, start: number, end: number) => boolean,
  ): number => {
    const normalized = normalizeFullWidthDigits(masked);
    const normalizedValue = normalizeFullWidthDigits(value);
    if (!normalizedValue) return 0;
    const ranges: Array<{ start: number; end: number; original: string }> = [];
    let idx = normalized.indexOf(normalizedValue);
    while (idx !== -1) {
      const end = idx + normalizedValue.length;
      const next = normalized[end];
      const rightOk = !requireRightBoundary || (!isDigitLike(next) && !/[A-Za-z]/.test(next ?? ''));
      if (rightOk && !isProtectedSpan(masked, idx, end) && filter(normalized, idx, end)) {
        ranges.push({ start: idx, end, original: masked.slice(idx, end) });
      }
      idx = normalized.indexOf(normalizedValue, end);
    }
    return recordMaskedRanges(prefix, category, label, ranges);
  };

  // A confirmed next field needs evidence beyond a label prefix: a separator or
  // whitespace, then either a colon after the label or a real contact value.
  // This keeps words such as 전화국로, Telegraph Road, and 휴대리 inside the
  // address while still ending before / 투약량:, , 투약량:, and 연락처 010-….
  const addressNextField = new RegExp(
    '(?:[ \\t]*[/,;|][ \\t]*|[ \\t]+)(?:'
      + '(?:연락처|전화|휴대|Phone|Tel|Mobile|이메일|Email|등록번호|환자|비고|Note|투약량|용량|복용량|처방량|Dose|Dosage)[ \\t]*[:：=]'
      + '|'
      + '(?:연락처|전화|휴대|Phone|Tel|Mobile|이메일|Email)[ \\t]+(?:\\[[A-Z]+_\\d+\\]|\\+?\\d|\\(0?\\d|[A-Za-z0-9._%+-]+@)'
      + ')',
    'i',
  );

  // Match only the core label. A Hangul prefix is resolved separately so an
  // address value glued to the label is not mistaken for part of the label.
  const addressLabelRe = /(?:주소|거주지|Address)[ \t]*[:：=][ \t]*/gi;
  const confirmedCompoundAddressLabels = ['배송주소', '도로명주소'];

  // After a clear field separator the whole Hangul run belongs to the label
  // (환자보호자우편물수령주소). Without a separator only a confirmed compound
  // label may claim a prefix; any other preceding Hangul stays in the address
  // value and is masked, so an ambiguous prefix is never left exposed.
  const resolveAddressLabelStart = (text: string, coreStart: number, coreEnd: number): number => {
    let runStart = coreStart;
    while (runStart > 0 && /[가-힣]/.test(text[runStart - 1])) runStart -= 1;
    if (runStart === coreStart) return coreStart;
    const before = text.slice(0, runStart).replace(/[ \t]+$/, '');
    if (/[/,;|]$/.test(before)) return runStart;
    for (const label of confirmedCompoundAddressLabels) {
      const labelStart = coreEnd - label.length;
      if (labelStart >= runStart && text.slice(labelStart, coreEnd) === label) return labelStart;
    }
    return coreStart;
  };

  const maskLabeledAddress = () => {
    const snapshot = masked;
    const normalized = normalizeFullWidthDigits(snapshot);
    // Collect every label against one snapshot before replacing any of them.
    // Replacing per label would shift the offsets of the following ones.
    const labels: Array<{ matchStart: number; valueStart: number }> = [];
    for (const m of normalized.matchAll(addressLabelRe)) {
      const coreStart = m.index ?? 0;
      const coreLabel = m[0].replace(/[ \t]*[:：=][ \t]*$/, '');
      const coreEnd = coreStart + coreLabel.length;
      labels.push({
        matchStart: resolveAddressLabelStart(normalized, coreStart, coreEnd),
        valueStart: coreStart + m[0].length,
      });
    }
    const ranges: Array<{ start: number; end: number; original: string }> = [];
    let lineSearchFrom = 0;
    let nextNewline = normalized.indexOf('\n');
    for (let i = 0; i < labels.length; i += 1) {
      const { valueStart } = labels[i];
      // Labels are ordered, so the next newline only moves forward.
      while (nextNewline !== -1 && nextNewline < valueStart) {
        lineSearchFrom = nextNewline + 1;
        nextNewline = normalized.indexOf('\n', lineSearchFrom);
      }
      const lineLimit = nextNewline === -1 ? normalized.length : nextNewline;
      // The value ends at the next field or at the next address label on the
      // same line, whichever comes first. Both bounds come from the same label
      // positions so consecutive and compound labels agree.
      const nextLabel = labels[i + 1]?.matchStart ?? lineLimit;
      const restLimit = Math.min(lineLimit, nextLabel);
      const rest = normalized.slice(valueStart, restLimit);
      const cut = rest.search(addressNextField);
      const valueEnd = cut >= 0 ? valueStart + cut : restLimit;
      // A trailing separator or whitespace (including CR before LF) introduces
      // the next field or label.
      const trimmed = normalized.slice(valueStart, valueEnd).replace(/[\s/,;|]+$/, '');
      if (Array.from(trimmed).length < 2) continue;
      // The metadata value may already be tokenized. Keep those tokens and mask
      // every remaining address fragment so building/unit details after a known
      // address are not left in the request body.
      let cursor = 0;
      for (const token of trimmed.matchAll(/\[[A-Z]+_\d+\]/g)) {
        pushAddressRange(ranges, snapshot, trimmed, cursor, token.index ?? cursor, valueStart);
        cursor = (token.index ?? 0) + token[0].length;
      }
      pushAddressRange(ranges, snapshot, trimmed, cursor, trimmed.length, valueStart);
    }
    recordMaskedRanges('ADDRESS', 'address', '주소', ranges);
  };

  const pushAddressRange = (
    ranges: Array<{ start: number; end: number; original: string }>,
    snapshot: string,
    address: string,
    from: number,
    to: number,
    base: number,
  ) => {
    const segment = address.slice(from, to);
    const value = segment.trim();
    if (Array.from(value).length < 2) return;
    const leading = segment.length - segment.trimStart().length;
    const start = base + from + leading;
    const end = start + value.length;
    ranges.push({ start, end, original: snapshot.slice(start, end) });
  };

  const maskRegexMatches = (
    re: RegExp,
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    digitBoundary: boolean,
    filter: (snapshot: string, start: number, end: number) => boolean = () => true
  ) => {
    const snapshot = masked;
    const normalized = normalizeFullWidthDigits(snapshot);
    const collected: Array<{ start: number; end: number; original: string }> = [];
    for (const m of normalized.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if ((!digitBoundary || hasDigitBoundary(normalized, start, end)) && filter(normalized, start, end)) {
        collected.push({ start, end, original: snapshot.slice(start, end) });
      }
    }
    recordMaskedRanges(prefix, category, label, collected);
  };

  const maskCaptureMatches = (
    re: RegExp,
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    digitBoundaryFn: (val: string) => boolean,
    filter: (snapshot: string, start: number, end: number, val: string) => boolean,
    positionOnly = false,
  ) => {
    const snapshot = masked;
    const normalized = normalizeFullWidthDigits(snapshot);
    const collected: Array<{ original: string; digitBoundary: boolean; start: number; end: number }> = [];
    for (const m of normalized.matchAll(re)) {
      const val = m[1];
      if (!val) continue;
      const fullStart = m.index ?? 0;
      const rel = m[0].lastIndexOf(val);
      const start = fullStart + (rel >= 0 ? rel : 0);
      const end = start + val.length;
      if (filter(normalized, start, end, val)) {
        collected.push({
          original: snapshot.slice(start, end),
          digitBoundary: digitBoundaryFn(val),
          start,
          end,
        });
      }
    }
    if (positionOnly) {
      recordMaskedRanges(
        prefix,
        category,
        label,
        collected.map((entry) => ({ start: entry.start, end: entry.end, original: entry.original })),
      );
      return;
    }
    for (const entry of collected) {
      recordMasked(prefix, category, label, entry.original, entry.digitBoundary);
    }
  };

  // 1. Explicit patient names (longest first)
  const names = Array.from(
    new Set(
      patientNames
        .map((s) => s.trim())
        .filter((s) => Array.from(s).length >= 2 && !isGenericNonName(s))
    )
  ).sort((a, b) => Array.from(b).length - Array.from(a).length);
  for (const name of names) {
    recordMasked('PATIENT', 'patient', '환자 성명', name, false);
  }

  // 2. Structured identifiers the case already knows. These are kept separate from
  // manual extra words so an attached registration number can be masked exactly,
  // while an ambiguous date/number is only masked at its labeled position.
  const orderedStructuredTerms = [...structuredTerms].sort(
    (a, b) => Array.from(b.value.trim()).length - Array.from(a.value.trim()).length,
  );
  for (const term of orderedStructuredTerms) {
    const value = term.value.trim();
    if (Array.from(value).length < 2) continue;
    if (term.category === 'reg') {
      const numeric = /^\d+$/.test(value);
      const length = Array.from(value).length;
      recordLabeled('REG', 'reg', '등록·병록번호', value, REG_LABELS, true);
      if (numeric && length >= 6) {
        recordNormalizedOccurrences(
          'REG', 'reg', '등록·병록번호', value, true,
          (snapshot, start, end) => !isClinicalOrLiteratureContext(snapshot, start, end),
        );
      } else if (!numeric && length >= 3) {
        recordNormalizedOccurrences(
          'REG', 'reg', '등록·병록번호', value, true,
          (snapshot, start, end) => !isClinicalOrLiteratureContext(snapshot, start, end),
        );
      }
    } else if (term.category === 'dob') {
      recordLabeled('DOB', 'dob', '생년월일', value, DOB_LABELS, true);
    } else if (term.category === 'address') {
      recordLabeled('ADDRESS', 'address', '주소', value, ADDRESS_LABELS);
      if (isSpecificStructuredAddress(value)) {
        recordMasked('ADDRESS', 'address', '주소', value, false, undefined, 'exact');
      }
    } else if (term.category === 'phone') {
      if (value.replace(/\D/g, '').length >= 7) {
        recordMasked('PHONE', 'phone', '연락처', value, true);
      }
    } else if (term.category === 'reporter') {
      recordMasked('REPORTER', 'reporter', '보고자·의료진 성명', value, false);
    }
  }

  maskLabeledAddress();

  // 3. Explicit extra terms (longest first)
  const extras = Array.from(
    new Set(extraTerms.map((s) => s.trim()).filter((s) => Array.from(s).length >= 2))
  ).sort((a, b) => Array.from(b).length - Array.from(a).length);
  for (const term of extras) {
    const digitsOnly = /^\d+$/.test(term);
    recordMasked('MASK', 'custom', '추가 마스킹', term, digitsOnly);
  }

  // 4. Korean RRN & Foreigner Registration Number (full-width digits normalized above)
  maskRegexMatches(
    /\d{6}[-.\s/－]?[1-8]\d{6}/g,
    'RRN',
    'rrn',
    '주민·외국인등록번호',
    true,
    (snapshot, start, end) => isValidRrnYymmdd(snapshot.slice(start, end))
  );

  // 5. Email addresses
  maskRegexMatches(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'EMAIL', 'email', '이메일', false);

  // 6. Mobile, country-code, parenthesized-area, 050 and landline phone numbers
  maskRegexMatches(/01[016789](?:[-.\s]\d{3,4}[-.\s]\d{4}|\d{7,8})/g, 'PHONE', 'phone', '연락처', true);
  maskRegexMatches(/(?:02|0[3-6][1-5]|070)[-.\s]\d{3,4}[-.\s]\d{4}/g, 'PHONE', 'phone', '연락처', true);
  maskRegexMatches(/\+?82[-.\s]?0?1[016789][-.\s]?\d{3,4}[-.\s]?\d{4}/g, 'PHONE', 'phone', '연락처', true);
  maskRegexMatches(/\(0\d{1,2}\)\s*\d{3,4}[-.\s]\d{4}/g, 'PHONE', 'phone', '연락처', true);
  maskRegexMatches(/050[-.\s]?\d{3,4}[-.\s]\d{4}/g, 'PHONE', 'phone', '연락처', true);

  // 7. Labeled Dates of Birth only (never clinical event dates)
  maskCaptureMatches(
    /(?:생년월일|생일|출생일|출생연월일|출생|DOB|D\.O\.B\.?|Birth(?:\s*Date)?|Born|Date\s+of\s+Birth)\s*[:：=]?\s*(\d{2,4}[-./년]\s*\d{1,2}[-./월]\s*\d{1,2}일?|\d{6,8})/gi,
    'DOB',
    'dob',
    '생년월일',
    (val) => /^\d+$/.test(val),
    (snapshot, start, end, val) => !/^\d+$/.test(val) || hasDigitBoundary(snapshot, start, end),
    true,
  );

  // 8a. Labeled MRN / Hospital registration / Chart number variations
  maskCaptureMatches(
    /(?:환자\s*등록번호|등록\s*번호|병록번호|차트\s*번호|환자\s*번호|수진\s*번호|접수\s*번호|진료\s*번호|의무기록번호|환자\s*ID|MRN|Chart\s*(?:No\.?|#)|Hospital\s*(?:ID|No\.?))\s*[:：=#]?\s*([A-Za-z]{1,2}\d{5,10}|[A-Za-z]?\d{2,4}-\d{4,6}|[A-Za-z]?\d{6,10})/gi,
    'REG',
    'reg',
    '등록·병록번호',
    () => true,
    (snapshot, start, end) => hasDigitBoundary(snapshot, start, end),
    true
  );

  // 7b. Standalone legacy 4-4 registration numbers (skipping ISSN / ISBN)
  maskRegexMatches(
    /\d{4}-\d{4}/g,
    'REG',
    'reg',
    '등록·병록번호',
    true,
    (snapshot, start) => !precededByIssnOrIsbn(snapshot, start)
  );

  // 9a. Explicit name labels may use lowercase English names.
  maskCaptureMatches(
    /(?:Patient\s*Name|성명|보호자\s*(?:명|성명|이름)?|Guardian(?:\s*Name)?|환자\s*(?:성명|명|이름))\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Za-z][A-Za-z*]{1,19}(?:[ \t]+[A-Za-z][A-Za-z*]{1,19}){0,2})/gi,
    'PATIENT',
    'patient',
    '환자 성명',
    () => false,
    (snapshot, _start, end, val) =>
      !isAutoExtractedNonName(val) && !hasHangulSuffix(snapshot, end) && !hasAsciiAlphaSuffix(snapshot, end)
  );

  // 9b. A bare Patient/환자 label needs a capitalized English name so a clinical
  // phrase such as "Patient: fever and rash" is not treated as a name.
  maskCaptureMatches(
    /(?:[Pp]atient|환자\s*(?:성명|명|이름)?)\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})/g,
    'PATIENT',
    'patient',
    '환자 성명',
    () => false,
    (snapshot, _start, end, val) =>
      !isAutoExtractedNonName(val) && !hasHangulSuffix(snapshot, end) && !hasAsciiAlphaSuffix(snapshot, end)
  );

  // 10a. Explicit reporter name labels may use lowercase English names.
  maskCaptureMatches(
    /(?:Reporter\s*Name|Author\s*Name|성명|보호자\s*(?:명|성명|이름)?|Guardian(?:\s*Name)?)\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Za-z][A-Za-z*]{1,19}(?:[ \t]+[A-Za-z][A-Za-z*]{1,19}){0,2})/gi,
    'REPORTER',
    'reporter',
    '보고자·의료진 성명',
    () => false,
    (snapshot, _start, end, val) =>
      !isAutoExtractedNonName(val) && !hasHangulSuffix(snapshot, end) && !hasAsciiAlphaSuffix(snapshot, end)
  );

  // 10b. Generic reporter labels keep the capitalized-name rule.
  maskCaptureMatches(
    /(?:[Rr]eporter|[Aa]uthor|[Pp]harmacist|[Pp]hysician|보고자|작성자|평가자|담당자|담당의|주치의|처방의|진료의|담당약사|평가약사|보고약사|간호사|보호자|Guardian)(?:[ \t]*(?:[Nn]ame|성명|이름))?\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})/g,
    'REPORTER',
    'reporter',
    '보고자·의료진 성명',
    () => false,
    (snapshot, _start, end, val) =>
      !isAutoExtractedNonName(val) && !hasHangulSuffix(snapshot, end) && !hasAsciiAlphaSuffix(snapshot, end)
  );

  return { maskedText: masked, tokens, items };
}

const REG_KEY_RE = /(등록\s*번호|병록|차트\s*번호|환자\s*번호|수진\s*번호|접수\s*번호|진료\s*번호|환자\s*ID|MRN|Chart\s*(?:No\.?|#)|Hospital\s*(?:ID|No\.?))/i;
const DOB_KEY_RE = /(생년월일|생일|출생|DOB|D\.O\.B\.?|Birth|Born)/i;
const ADDRESS_KEY_RE = /(주소|거주지|address)/i;
const PHONE_KEY_RE = /(연락처|전화|휴대|phone|tel|mobile)/i;
const REPORTER_KEY_RE = /(보고자|작성자|담당자|보호자|reporter|author|guardian)/i;

/** Collects identifier values the case already knows, keeping them separate from manual extra words. */
export function collectStructuredPhiTerms(c: AdrCase): StructuredPhiTerm[] {
  const found = new Map<string, StructuredPhiTerm>();
  const add = (category: StructuredPhiTerm['category'], raw: string) => {
    const value = raw.trim();
    if (Array.from(value).length < 2 || isGenericNonName(value)) return;
    const key = `${category}\0${value}`;
    if (!found.has(key)) found.set(key, { category, value });
  };
  add('reg', c.regNo);
  for (const field of c.meta) {
    const key = field.k.trim();
    const value = field.v.trim();
    if (!key || !value) continue;
    if (REG_KEY_RE.test(key)) add('reg', value);
    else if (DOB_KEY_RE.test(key)) add('dob', value);
    else if (ADDRESS_KEY_RE.test(key)) add('address', value);
    else if (PHONE_KEY_RE.test(key)) add('phone', value);
    else if (REPORTER_KEY_RE.test(key)) add('reporter', value);
  }
  return Array.from(found.values());
}

export function unmaskPhiLocal(text: string, tokens: Record<string, string>): string {
  let restored = text;
  const entries = Object.entries(tokens).sort((a, b) => b[0].length - a[0].length);
  for (const [token, original] of entries) {
    restored = restored.split(token).join(original);
  }
  return restored;
}

/** Whether the actual recipient needs the pre-send PHI confirmation. */
export function isCloudRecipientNeedingConfirmation(
  config: LlmConfig,
  provider: ProviderKind | 'auto',
  model: string,
  hasImages = false,
): boolean {
  if (!config.maskPhiForCloud) return false;
  if (!config.confirmPhiBeforeSend && !hasImages) return false;
  if (provider === 'ollamaLocal' && !isOllamaCloudTag(model)) return false;
  return true;
}

/** The provider a pre-send approval applies to; undefined when auto is still unresolved. */
export function resolvePhiApprovalProvider(
  config: LlmConfig,
  statuses: ProviderStatus[],
  hasImages = false,
): ProviderKind | undefined {
  return resolvePhiApprovalRecipient(config, statuses, hasImages).provider;
}

/**
 * The actual recipient a pre-send approval covers.
 *
 * The model intentionally comes from the resolved config, not from the modal's
 * display fallback. Callers that later detect a model (Codex/Antigravity CLI with
 * an empty configured model) must let the attempt gate confirm the detected model.
 */
export function resolvePhiApprovalRecipient(
  config: LlmConfig,
  statuses: ProviderStatus[],
  hasImages = false,
): { provider?: ProviderKind; model: string } {
  const effective = config.provider === 'auto'
    ? resolveEffectiveProviderConfig(config, statuses, hasImages)
    : config;
  return {
    provider: effective.provider === 'auto' ? undefined : effective.provider,
    model: effective.model?.trim() || '',
  };
}

export function isCloudPhiConfirmNeeded(config: LlmConfig, statuses: ProviderStatus[], hasImages = false): boolean {
  if (!config.maskPhiForCloud) return false;
  if (!config.confirmPhiBeforeSend && !hasImages) return false;
  const effective = config.provider === 'auto'
    ? resolveEffectiveProviderConfig(config, statuses, hasImages)
    : config;
  // auto가 아직 확정되지 않았으면 실제 전송 시도에서 수신처를 확인한다.
  if (effective.provider === 'auto') return false;
  // Codex/Antigravity CLI는 요청 전에 모델을 탐지한다. 빈 모델로 먼저 확인하면
  // 실제 모델과 다른 대상을 승인하게 되므로 attempt gate가 실제 모델로 확인한다.
  if (
    config.provider !== 'auto' &&
    !effective.model?.trim() &&
    (effective.provider === 'codexCli' || effective.provider === 'antigravityCli')
  ) {
    return false;
  }
  const visibleFirst = (config.visibleModels?.[effective.provider] ?? [])
    .map((model) => model.trim())
    .find(Boolean) ?? '';
  const configuredModel = effective.model?.trim() || visibleFirst;
  return isCloudRecipientNeedingConfirmation(config, effective.provider, configuredModel, hasImages);
}

export function buildCasePhiPreviewText(c: AdrCase): string {
  const parts: string[] = [];
  if (c.title.trim()) parts.push(c.title.trim());
  const metaLines = c.meta
    .filter((m) => m.k.trim() && m.v.trim())
    .map((m) => `${m.k.trim()}: ${m.v.trim()}`);
  if (metaLines.length > 0) parts.push(metaLines.join('\n'));
  const body = (c.detail || c.rawEmr || '').trim();
  if (body) parts.push(body);
  const opinion = (c.opinion || '').trim();
  if (opinion) parts.push(opinion);
  return parts.join('\n\n');
}
