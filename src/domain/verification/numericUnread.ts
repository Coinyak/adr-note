import { drugIdentityKey, type DrugIdentityIndex } from './drugIdentity';
import { ALL_UNIT_TAIL_RE, analyteAcceptsUnit, entryValueCandidates, extractAnalyteEntriesWithSuppressed, findAnalyteNameSpans, NUM_SRC, RELATIVE_TAIL_RE, SPACE_THOUSANDS_RE } from './numericAnalytes';
import { dateMarkersIn, intervalLengthAt } from './numericDates';
import { acceptedDoseRangesIn } from './numericDosing';
import { isClockNumberSpan, isReferenceNumericContext, normalizeAnalyteUnit, normalizeComparator, normalizeNumberToken, patientMeasureRangesIn, RANGE_VALUE_RE, rangeBoundsAt } from './numericEvidence';
import { VALUE_END_SOURCE } from './numericLabelDates';
import { splitLinesWithOffsets, type TextLine } from './numericLabTableCells';

/** 원문에 같은 숫자가 있으나 어떤 값인지 확정해 읽지 못했을 때 쓰는 안내 문장. */
export const unreadNumericMessage = (fieldLabel: string, valueLabel: string): string =>
  `${fieldLabel}의 수치(${valueLabel})와 같은 숫자가 원문에 있으나 어떤 값인지 확실히 읽지 못했습니다. 원문을 확인해 주세요.`;

export interface UnreadNumericIndex {
  hasAnalyteNumber(analyte: string, candidates: readonly string[], unit?: string): boolean;
  hasAnalyteRangeBound(analyte: string, value: string, unit?: string): boolean;
  /** 모르는 단위가 바로 붙어(`2~3tab`) 이 검사의 값인지 확실하지 않은 숫자인가. */
  hasUncertainRangeBound(analyte: string, value: string, unit?: string): boolean;
  /** 같은 검사·단위의 동일한 참고범위 쌍(`a~b`)으로 읽혔는가. 끝점을 섞어 만든 조합은 제외한다. */
  hasReferenceRangePair(analyte: string, bounds: readonly [string, string], unit?: string): boolean;
  hasDrugNumber(drug: string | undefined, amounts: readonly number[], rawUnit: string, identity?: DrugIdentityIndex): boolean;
}

type AnalyteUnitMap = Map<string, Map<string, Set<string>>>;

const addKeyUnit = (targetMap: AnalyteUnitMap, analyte: string, key: string, unit: string) => {
  if (!targetMap.has(analyte)) targetMap.set(analyte, new Map());
  const byKey = targetMap.get(analyte)!;
  if (!byKey.has(key)) byKey.set(key, new Set());
  byKey.get(key)!.add(unit);
};

const hasKeyUnit = (targetMap: AnalyteUnitMap, analyte: string, key: string, unit: string): boolean => {
  const units = targetMap.get(analyte)?.get(key);
  return Boolean(units && (!unit || units.has('') || units.has(unit)));
};

const addAnalyteUnits = (targetMap: AnalyteUnitMap, analyte: string, values: readonly string[], unit: string) => {
  for (const rawValue of values) addKeyUnit(targetMap, analyte, normalizeNumberToken(rawValue), unit);
};

const hasAnalyteUnit = (targetMap: AnalyteUnitMap, analyte: string, value: string, unit: string): boolean =>
  hasKeyUnit(targetMap, analyte, normalizeNumberToken(value), unit);

const rangePairKey = (bounds: readonly [string, string]): string =>
  `${normalizeNumberToken(bounds[0])}~${normalizeNumberToken(bounds[1])}`;

interface Range {
  start: number;
  end: number;
}

interface NumberSpan extends Range {
  candidates: string[];
  unread: boolean;
  excluded: boolean;
  reference: boolean;
  inRange: boolean;
  /** 범위(`a~b`)의 양 끝이 모두 유효할 때 오른쪽 끝점의 경계·단위와 원래 쌍 정보. */
  rangeTail?: { valueEnded: boolean; foreignUnit: boolean; rawUnit: string; reference: boolean; bounds: readonly [string, string] };
  /** 숫자에 바로 붙은 글자는 단위다(`2회`, `60cc`). */
  unitAttached: boolean;
  /** 검사값으로 끝나는 자리(`VALUE_END_SOURCE`)인지 여부. */
  valueEnded: boolean;
  /** 한글이 아닌 글자가 바로 붙었다(`12.4bcf`, `2tab`). 이 검사의 값일 수도 있어 막지 않고 확인 표시를 남긴다. */
  foreignUnit: boolean;
  /** 숫자 뒤에 붙은 검사 단위 원본 표기(없으면 빈 문자열). */
  rawUnit: string;
}

interface NameMention extends Range {
  kind: 'analyte' | 'drug';
  name: string;
}

const NUM_TOKEN_RE = new RegExp(NUM_SRC, 'g');
const SYM_RUN_BEFORE_RE = /([^\s\p{L}\p{N}]+)\s*$/u;
const POWER_OF_TEN_BEFORE_RE = /(?<![\d.,])10\^$/;
const ANALYTE_VALUE_END_RE = new RegExp(`^${VALUE_END_SOURCE}`, 'iu');

/** 겹치거나 맞닿은 구간을 합쳐 시작 순서로 돌려준다. */
const mergeRanges = (ranges: readonly Range[]): Range[] => {
  const out: Range[] = [];
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else out.push({ start, end });
  }
  return out;
};

const overlaps = (start: number, end: number, ranges: readonly Range[]) =>
  ranges.some((range) => start < range.end && end > range.start);

const lowerBound = (spans: readonly Range[], pos: number): number => {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid].start < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** `mergeRanges`로 합친 구간과 겹치는지 이분 탐색으로 확인한다. */
const overlapsMerged = (start: number, end: number, merged: readonly Range[]): boolean => {
  const idx = lowerBound(merged, end) - 1;
  return idx >= 0 && merged[idx].end > start;
};

const lineIndexFor = (pos: number, lines: readonly TextLine[], hint: { idx: number }): number => {
  while (hint.idx + 1 < lines.length && pos > lines[hint.idx].end) hint.idx += 1;
  return hint.idx;
};

function findDrugNameSpans(text: string, knownDrugs: readonly string[]): Array<{ name: string; start: number; end: number }> {
  const unique = [...new Set(knownDrugs.map((d) => d.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const found: Array<{ name: string; start: number; end: number }> = [];
  for (const name of unique) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    const prefix = /^[A-Za-z0-9]/.test(name) ? '(?<![A-Za-z0-9])' : '';
    for (const match of text.matchAll(new RegExp(`${prefix}${escaped}`, 'giu'))) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (overlaps(start, end, found)) continue;
      found.push({ name, start, end });
    }
  }
  return found;
}

/** 시각(`08:30`), 범위(`12.0~16.0`), `10^9`의 지수, 단독 비교 기호 한계값(`<40`)은 단독 숫자 토큰에서 제외한다. */
function isNonStandaloneToken(text: string, start: number, end: number, isRange: boolean): boolean {
  if (isClockNumberSpan(text, start, end) || isRange || POWER_OF_TEN_BEFORE_RE.test(text.slice(Math.max(0, start - 4), start))) return true;
  const symRun = text.slice(Math.max(0, start - 16), start).match(SYM_RUN_BEFORE_RE)?.[1] ?? '';
  return Boolean(symRun && normalizeComparator(symRun));
}

/** 1) 읽힌 범위 모으기: 기존 판독기가 실제로 인정한 검사·표·용량·날짜·측정 범위. */
function collectConsumedRanges(text: string, knownDrugs: readonly string[]): {
  all: Range[];
  dateRanges: Range[];
  analyteValues: AnalyteUnitMap;
  referenceRangePairs: AnalyteUnitMap;
} {
  const { entries, tableSuppressedRanges } = extractAnalyteEntriesWithSuppressed(text, true);
  const all: Range[] = [...tableSuppressedRanges, ...acceptedDoseRangesIn(text, knownDrugs)];
  const analyteValues: AnalyteUnitMap = new Map();
  const referenceRangePairs: AnalyteUnitMap = new Map();
  for (const [analyte, list] of entries) {
    for (const entry of list) {
      all.push({ start: entry.start, end: entry.end });
      if (isReferenceNumericContext(text, entry.start, entry.end)) {
        if (entry.rangeBounds) addKeyUnit(referenceRangePairs, analyte, rangePairKey(entry.rangeBounds), entry.unit);
      } else {
        addAnalyteUnits(analyteValues, analyte, entryValueCandidates(entry), entry.unit);
      }
    }
  }
  const dateRanges = dateMarkersIn(text).map((marker) => ({ start: marker.start, end: marker.end }));
  all.push(...dateRanges, ...patientMeasureRangesIn(text));
  return { all, dateRanges, analyteValues, referenceRangePairs };
}

/** 2) 읽지 못한 숫자 찾기: 읽힌 범위와 비단독·배수·기간·참고 문맥을 뺀 숫자 토큰과 범위 끝 숫자. */
function findUnreadNumbers(text: string, consumedRanges: readonly Range[], dates: readonly Range[], lines: readonly TextLine[]) {
  const consumed = mergeRanges(consumedRanges);
  const dateRanges = mergeRanges(dates);
  const numHint = { idx: 0 };
  const allNumbers: NumberSpan[] = [];
  const spanLines: number[] = [];
  const lineHasAnyNumber = new Set<number>();
  const bareUnreadValues = new Set<string>();
  const spansByLine = new Map<number, NumberSpan[]>();

  for (const match of text.matchAll(NUM_TOKEN_RE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const end = start + raw.length;
    const line = lineIndexFor(start, lines, numHint);
    lineHasAnyNumber.add(line);
    const inRange = !overlapsMerged(start, end, dateRanges) && !isClockNumberSpan(text, start, end) && rangeBoundsAt(text, start, end) !== null;
    const excluded = overlapsMerged(start, end, consumed)
      || isClockNumberSpan(text, start, end)
      || RELATIVE_TAIL_RE.test(text.slice(end, end + 16))
      || intervalLengthAt(text.slice(start, start + 24)) > 0;
    const reference = isReferenceNumericContext(text, start, end);
    const taken = excluded || reference || isNonStandaloneToken(text, start, end, inRange);
    const candidates = SPACE_THOUSANDS_RE.test(raw)
      ? [normalizeNumberToken(raw), normalizeNumberToken(raw.split(/[ \u00A0]/)[0])]
      : [normalizeNumberToken(raw)];
    const tail = text.slice(end, end + 28);
    const unitAttached = /^\p{L}/u.test(tail.slice(0, 1));
    const valueEnded = ANALYTE_VALUE_END_RE.test(tail.slice(0, 16)) || /^[^\S\n]*\/[^\S\n]*\d/.test(tail);
    const foreignUnit = /^\/?(?!\p{Script=Hangul})\p{L}/u.test(tail);
    const rawUnit = tail.match(ALL_UNIT_TAIL_RE)?.[1] ?? '';
    const span: NumberSpan = { start, end, candidates, unread: !taken, excluded, reference, inRange, unitAttached, valueEnded, foreignUnit, rawUnit };
    allNumbers.push(span);
    spanLines.push(line);
    if (!taken && !unitAttached) {
      for (const value of candidates) bareUnreadValues.add(value);
    }
  }
  for (let i = 0; i < allNumbers.length; ) {
    let j = i;
    while (j + 1 < allNumbers.length && RANGE_VALUE_RE.test(text.slice(allNumbers[j].end - 1, allNumbers[j + 1].start + 1))) j += 1;
    if (j > i) {
      const members = allNumbers.slice(i, j + 1);
      if (members.length === 2 && members.every((member) => member.inRange && !member.excluded)) {
        const bounds = rangeBoundsAt(text, members[0].start, members[0].end);
        if (bounds) {
          const rangeTail = {
            valueEnded: members[1].valueEnded,
            foreignUnit: members[1].foreignUnit,
            rawUnit: members[1].rawUnit,
            // `12~16 g/dL 참고범위`처럼 단위 뒤에 적힌 기준 문구도 본다.
            reference: members.some((member) => member.reference)
              || isReferenceNumericContext(text, members[1].start, members[1].end + (text.slice(members[1].end, members[1].end + 28).match(ALL_UNIT_TAIL_RE)?.[0].length ?? 0)),
            bounds,
          };
          members[0].rangeTail = rangeTail;
          members[1].rangeTail = rangeTail;
        }
      }
    }
    i = j + 1;
  }
  for (let i = 0; i < allNumbers.length; i += 1) {
    const span = allNumbers[i];
    if (!span.unread && !span.rangeTail) continue;
    const line = spanLines[i];
    if (!spansByLine.has(line)) spansByLine.set(line, []);
    spansByLine.get(line)!.push(span);
  }
  return { allNumbers, lineHasAnyNumber, bareUnreadValues, spansByLine };
}

/** 3) 이름에 연결하기: 같은 줄 앞선 이름과 공유 이름 구간, 세로 붙여넣기 표의 연속 숫자 줄을 묶는다. */
function linkNumbersToMentions(
  text: string,
  knownDrugs: readonly string[],
  lines: readonly TextLine[],
  allNumbers: readonly NumberSpan[],
  lineHasAnyNumber: ReadonlySet<number>,
  spansByLine: ReadonlyMap<number, NumberSpan[]>,
  referenceRangePairs: AnalyteUnitMap,
) {
  const mentionsRaw: NameMention[] = [
    ...findAnalyteNameSpans(text).map((item) => ({ kind: 'analyte' as const, name: item.analyte, start: item.start, end: item.end })),
    ...findDrugNameSpans(text, knownDrugs).map((item) => ({ kind: 'drug' as const, name: item.name, start: item.start, end: item.end })),
  ].sort((a, b) => a.start - b.start);

  const mentionHint = { idx: 0 };
  const mentionsByLine = new Map<number, NameMention[]>();
  for (const item of mentionsRaw) {
    const line = lineIndexFor(item.start, lines, mentionHint);
    if (!mentionsByLine.has(line)) mentionsByLine.set(line, []);
    mentionsByLine.get(line)!.push(item);
  }

  const byAnalyte: AnalyteUnitMap = new Map();
  const byAnalyteRange: AnalyteUnitMap = new Map();
  const byUncertainRange: AnalyteUnitMap = new Map();
  const byDrug = new Map<string, Set<string>>();
  const addValues = (targetMap: Map<string, Set<string>>, key: string, values: readonly string[]) => {
    if (!targetMap.has(key)) targetMap.set(key, new Set());
    const set = targetMap.get(key)!;
    for (const value of values) set.add(value);
  };
  const addSpans = (mention: NameMention, spans: readonly NumberSpan[]) => {
    // 약 이름 바로 다음 숫자만 모르는 단위(`60cc/hr`)를 용량으로 볼 수 있다. 그 뒤의 `1일 2회`는 다른 단위의 값이다.
    const first = mention.kind === 'drug' ? allNumbers[lowerBound(allNumbers, mention.end)] : undefined;
    for (const span of spans) {
      if (mention.kind === 'analyte') {
        const unit = analyteAcceptsUnit(mention.name, span.rawUnit) ? normalizeAnalyteUnit(span.rawUnit) : '';
        const owned = span.valueEnded || Boolean(unit);
        const target = span.rangeTail;
        const rangeUnit = target && analyteAcceptsUnit(mention.name, target.rawUnit) ? normalizeAnalyteUnit(target.rawUnit) : '';
        const rangeOwned = Boolean(target && (target.valueEnded || rangeUnit));
        if (span.unread && (owned || span.foreignUnit)) {
          addAnalyteUnits(byAnalyte, mention.name, span.candidates, unit);
          addAnalyteUnits(owned ? byAnalyteRange : byUncertainRange, mention.name, span.candidates, unit);
        } else if (target && (rangeOwned || target.foreignUnit)) {
          if (target.reference) addKeyUnit(referenceRangePairs, mention.name, rangePairKey(target.bounds), rangeUnit);
          else addAnalyteUnits(rangeOwned ? byAnalyteRange : byUncertainRange, mention.name, span.candidates, rangeUnit);
        }
      } else if (span.unread && (!span.unitAttached || span === first)) {
        addValues(byDrug, mention.name, span.candidates);
      }
    }
  };
  const hasAnyNumberBetween = (from: number, to: number) => {
    const idx = lowerBound(allNumbers, from);
    return idx < allNumbers.length && allNumbers[idx].start < to;
  };

  const addUniqueMentions = (group: readonly NameMention[], groupSpans: readonly NumberSpan[]) => {
    const seen = new Set<string>();
    for (const mention of group) {
      const key = `${mention.kind}:${mention.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      addSpans(mention, groupSpans);
    }
  };

  for (const [lineIdx, mentions] of mentionsByLine) {
    if (!lineHasAnyNumber.has(lineIdx)) {
      // 이름만 있는 줄 다음의 연속된 숫자 시작 줄은 이름이 다시 나오기 전까지 모두 그 이름에 속한다.
      for (let next = lineIdx + 1; next < lines.length; next += 1) {
        if ((mentionsByLine.get(next)?.length ?? 0) > 0) break;
        if (!/^\s*\d/.test(lines[next].text)) break;
        addUniqueMentions(mentions, spansByLine.get(next) ?? []);
      }
      continue;
    }
    const lineSpans = spansByLine.get(lineIdx) ?? [];
    if (lineSpans.length === 0) continue;
    const lineInfo = lines[lineIdx];
    for (let i = 0; i < mentions.length; ) {
      let j = i;
      let groupEnd = mentions[i].end;
      while (j + 1 < mentions.length && !hasAnyNumberBetween(groupEnd, mentions[j + 1].start)) {
        j += 1;
        groupEnd = Math.max(groupEnd, mentions[j].end);
      }
      let segEnd = j + 1 < mentions.length ? mentions[j + 1].start : lineInfo.end;
      const nextLabelCell = text.slice(groupEnd, segEnd).match(/[\t|]\s*[A-Za-z가-힣]/);
      if (nextLabelCell?.index !== undefined) segEnd = groupEnd + nextLabelCell.index;
      const startIdx = lowerBound(lineSpans, groupEnd);
      let endIdx = startIdx;
      while (endIdx < lineSpans.length && lineSpans[endIdx].start < segEnd) endIdx += 1;
      if (endIdx > startIdx) addUniqueMentions(mentions.slice(i, j + 1), lineSpans.slice(startIdx, endIdx));
      i = j + 1;
    }
  }
  return { byAnalyte, byAnalyteRange, byUncertainRange, byDrug };
}

/**
 * 원문에서 기존 판독기가 가져가지 않은 숫자 토큰(및 범위 비교용 끝 숫자)을 앞선 검사·약물 이름에 연결해 모은다.
 * 새 단어·기호 목록 없이 범위 계산만으로 동작한다.
 */
export function buildUnreadNumericIndex(
  text: string,
  knownDrugs: readonly string[] = [],
): UnreadNumericIndex {
  const empty: UnreadNumericIndex = {
    hasAnalyteNumber: () => false,
    hasAnalyteRangeBound: () => false,
    hasUncertainRangeBound: () => false,
    hasReferenceRangePair: () => false,
    hasDrugNumber: () => false,
  };
  if (!text.trim()) return empty;

  const lines = splitLinesWithOffsets(text);
  const { all, dateRanges, analyteValues, referenceRangePairs } = collectConsumedRanges(text, knownDrugs);
  const { allNumbers, lineHasAnyNumber, bareUnreadValues, spansByLine } = findUnreadNumbers(text, all, dateRanges, lines);
  if (bareUnreadValues.size === 0 && spansByLine.size === 0 && analyteValues.size === 0 && referenceRangePairs.size === 0) return empty;
  const { byAnalyte, byAnalyteRange, byUncertainRange, byDrug } = spansByLine.size > 0
    ? linkNumbersToMentions(text, knownDrugs, lines, allNumbers, lineHasAnyNumber, spansByLine, referenceRangePairs)
    : {
      byAnalyte: new Map() as AnalyteUnitMap,
      byAnalyteRange: new Map() as AnalyteUnitMap,
      byUncertainRange: new Map() as AnalyteUnitMap,
      byDrug: new Map<string, Set<string>>(),
    };

  return {
    hasAnalyteNumber: (analyte, candidates, unit = '') =>
      candidates.some((value) => hasAnalyteUnit(byAnalyte, analyte, value, unit)),
    hasAnalyteRangeBound: (analyte, value, unit = '') =>
      hasAnalyteUnit(analyteValues, analyte, value, unit) || hasAnalyteUnit(byAnalyteRange, analyte, value, unit),
    hasUncertainRangeBound: (analyte, value, unit = '') => hasAnalyteUnit(byUncertainRange, analyte, value, unit),
    hasReferenceRangePair: (analyte, bounds, unit = '') =>
      hasKeyUnit(referenceRangePairs, analyte, rangePairKey(bounds), unit),
    hasDrugNumber: (drug, amounts, rawUnit, identity) => {
      const numKeys = amounts.map((amount) => normalizeNumberToken(String(amount)));
      // 미귀속 용량은 (가) 글자가 바로 붙지 않은 읽지 못한 숫자, (나) 해당 단위를 쓸 수 있는 검사값과만 비교한다.
      if (!drug) {
        if (numKeys.length === 0) return false;
        if (numKeys.every((key) => bareUnreadValues.has(key))) return true;
        return [...analyteValues].some(([analyte, set]) => (
          analyteAcceptsUnit(analyte, rawUnit) && numKeys.every((key) => set.has(key))
        ));
      }
      for (const [owner, set] of byDrug) {
        const same = identity
          ? identity.sameDrug(owner, drug)
          : Boolean(drugIdentityKey(owner) && drugIdentityKey(owner) === drugIdentityKey(drug));
        if (same && numKeys.every((key) => set.has(key))) return true;
      }
      return false;
    },
  };
}
