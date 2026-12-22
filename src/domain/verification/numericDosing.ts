import {
  findCompoundStrengths,
  findSingleDosages,
  normalizeDosageToken,
} from '../../utils/clinicalInvariantRules.mjs';
import {
  comparatorAround,
  isReferenceNumericContext,
  normalizeDrugName,
  type EvidenceComparator,
} from './numericEvidence';
import { dayKeysAt, dayMarkersIn, resolveDayKey, type DayKey } from './numericDayContext';

const TOTAL_PHRASE_BEFORE_END_RE =
  /(?:(?:1일|하루|일일)\s*총\s*(?:용량|량)|총\s*(?:용량|량)|daily\s+total(?:\s+dose)?|total\s+daily\s+dose)\s*(?:은|는|이|가|을|를|의|:)?\s*$/i;
const DRUG_STOPWORDS = /^(?:복용|투여|주사|경구|정맥|환자|당시|후|전|및|과|와|또는|그리고|총|총량|용량|시작|중지|중단|변경|위해|으로|에서|에는|에|부터|까지|의|가|이|은|는|을|를|로|1일|하루|일일|오늘|금일|당일|어제|전일|작일|내일|명일|daily|total|dose|of|for)$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function drugRegexFor(name: string): RegExp {
  return new RegExp(escapeRegex(name).replace(/\s+/g, '\\s*'), 'gi');
}

export function totalContextAt(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 24), start).trimEnd();
  return TOTAL_PHRASE_BEFORE_END_RE.test(before);
}

export function extractDrugKeyNear(text: string, start: number, knownDrugs: readonly string[]): string {
  const boundary = Math.max(
    text.lastIndexOf('.', start - 1),
    text.lastIndexOf('!', start - 1),
    text.lastIndexOf('?', start - 1),
    text.lastIndexOf('\n', start - 1),
    text.lastIndexOf('。', start - 1),
  );
  const windowStart = Math.max(boundary + 1, start - 48);
  let best: { key: string; distance: number } | null = null;
  for (const name of knownDrugs) {
    const regex = drugRegexFor(name);
    for (const match of text.slice(windowStart, start).matchAll(regex)) {
      const matchStart = windowStart + (match.index ?? 0);
      const matchEnd = matchStart + match[0].length;
      const distance = start - matchEnd;
      if (distance < 0 || distance > 36) continue;
      if (!best || distance < best.distance) best = { key: normalizeDrugName(name), distance };
    }
  }
  let prefix = text.slice(windowStart, start);
  if (totalContextAt(text, start)) {
    prefix = prefix.replace(TOTAL_PHRASE_BEFORE_END_RE, '').replace(/\s*(?:은|는|이|가|을|를|의)?\s*$/, '');
  }
  // '합성약 A 1일 2회 50mg'·'2026-12-20 합성약 A 50mg'처럼 빈도·날짜가 용량 앞에 와도 약명에서 제거한다.
  let withoutFrequency = removeFrequencyPhrases(prefix);
  const prefixMarkers = dayMarkersIn(withoutFrequency);
  for (const marker of [...prefixMarkers].sort((a, b) => b.start - a.start)) {
    withoutFrequency = withoutFrequency.slice(0, marker.start)
      + ' '.repeat(marker.end - marker.start)
      + withoutFrequency.slice(marker.end);
  }
  const tail = withoutFrequency
    .split(/[,;]|(?:[가-힣A-Za-z](?:및|과|와)(?=\s))|(?:\s+(?:및|과|와|그리고|또는)\s+)/)
    .pop() ?? withoutFrequency;
  const words = tail.trim().split(/\s+/).filter(Boolean);
  while (words.length > 0 && DRUG_STOPWORDS.test(words[0])) words.shift();
  while (words.length > 0 && DRUG_STOPWORDS.test(words[words.length - 1])) words.pop();
  if (words.length > 0) {
    // 조사가 붙은 약명('합성약 A를')은 조사를 뗀 같은 약명으로 정규화한다.
    words[words.length - 1] = words[words.length - 1].replace(/([가-힣A-Za-z0-9])(?:을|를|은|는|이|가|의|에서|으로|로|와|과|및|도|만)$/, '$1');
  }
  if (words.length === 0) return best?.key ?? '';
  const phrase = words.slice(-3).join(' ');
  const match = phrase.match(/([가-힣A-Za-z][가-힣A-Za-z0-9-]*(?:\s+[A-Za-z0-9가-힣][가-힣A-Za-z0-9-]*){0,2})$/);
  if (!match) return best?.key ?? '';
  const generic = normalizeDrugName(match[1]);
  if (!best) return generic;
  return generic === best.key || best.distance <= 12 ? best.key : generic;
}

export interface DoseFact {
  kind: 'single' | 'compound';
  normalized: string;
  raw: string;
  start: number;
  end: number;
  comparator: EvidenceComparator;
  key: string;
  reference: boolean;
}

export function extractDoseFacts(text: string): DoseFact[] {
  const facts: DoseFact[] = [];
  const seen = new Set<string>();
  const push = (start: number, end: number, raw: string, token: string, kind: DoseFact['kind']) => {
    const normalized = normalizeDosageToken(token);
    if (!normalized) return;
    const comparator = comparatorAround(text, start, end);
    const key = `${comparator}${normalized}`;
    if (seen.has(`${start}:${kind}:${key}`)) return;
    seen.add(`${start}:${kind}:${key}`);
    facts.push({
      kind,
      normalized,
      raw: raw.trim(),
      start,
      end,
      comparator,
      key,
      reference: isReferenceNumericContext(text, start, end),
    });
  };
  for (const compound of findCompoundStrengths(text)) {
    push(compound.index, compound.end, compound.raw, compound.raw, 'compound');
  }
  for (const single of findSingleDosages(text)) {
    const raw = (single as { raw?: string }).raw || text.slice(single.index, single.end);
    push(single.index, single.end, raw, single.token, 'single');
  }
  return facts.sort((a, b) => a.start - b.start);
}

export interface DoseGrounding {
  knownDrugs: string[];
  doseUnion: Set<string>;
  doseByDrug: Map<string, Set<string>>;
  totalUnion: Set<string>;
  totalByDrug: Map<string, Set<string>>;
  /** 날짜·회차 문맥별 근거. 회차(날짜)를 섞어 다른 날의 총량·용량을 허용하지 않는다. */
  doseUnionDay: Map<string, Set<string>>;
  doseByDrugDay: Map<string, Map<string, Set<string>>>;
  totalUnionDay: Map<string, Set<string>>;
  totalByDrugDay: Map<string, Map<string, Set<string>>>;
  /** 용량·총량 근거가 있는 기준일. 연도 없는 표기를 맞출 때 쓴다. */
  sourceDays: Set<DayKey>;
  hasExplicitFrequency: boolean;
}

function addToken(map: Map<string, Set<string>>, key: string, token: string): void {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key)!.add(token);
}

function addDayToken(
  map: Map<string, Map<string, Set<string>>>,
  key: string,
  day: DayKey,
  token: string,
): void {
  if (!map.has(key)) map.set(key, new Map());
  addToken(map.get(key)!, day, token);
}

// 용량 바로 뒤(또는 앞)에 붙은 빈도만 같은 투약 지시로 본다. 다른 명사·서술어가 끼면
// 증상 횟수·다른 약 빈도일 수 있으므로 총량을 파생하지 않는다.
const FREQ_GAP_RE = /^\s*(?:을|를|씩|으로|로)?\s*$/;
// 용량 뒤에는 투여 경로·'1정씩'·쉼표·여는 괄호까지 같은 지시로 본다. 2정 이상은 1회량이 달라지므로 연결하지 않는다.
const DOSE_TO_FREQ_GAP_RE =
  /^\s*(?:을|를|씩|으로|로)?\s*[,(]?\s*(?:\[?(?:p\.?o\.?|i\.?v\.?|s\.?c\.?|i\.?m\.?)\]?|경구(?:로)?|정맥(?:으로)?|피하(?:로)?|근육(?:으로)?)?\s*(?:1\s*(?:정|캡슐|포|t|c|tabs?|caps?)(?:씩)?)?\s*[,(]?\s*$/i;
const ADMINISTRATION_RE =
  /투여|복용|투약|처방|사용|주사|경구|정맥|유지|시작|증량|감량|중단|\b(?:po|iv|sc|im)\b/i;
const EVENT_AFTER_FREQ_RE = /발생|호소|나타[나났]|있었|관찰|보였|보임|겪/;

/** '50mg 1일 2회 구토 발생'처럼 빈도 뒤에 투약 서술 없이 사건이 오면 증상 횟수일 수 있다. */
function frequencyDescribesEvent(text: string, frequencyEnd: number): boolean {
  const rest = text.slice(frequencyEnd).split(/[,;!?。\n]|\.(?!\d)/)[0] ?? '';
  if (/^\s*(?:로|씩|\))?\s*(?:후|이후|뒤)/.test(rest)) return false;
  const event = EVENT_AFTER_FREQ_RE.exec(rest);
  return Boolean(event) && !ADMINISTRATION_RE.test(rest.slice(0, event?.index ?? 0));
}

const PRN_OR_STOP_RE =
  /(?:필요\s*시|필요할\s*때|\bprn\b|as\s+needed|중지|중단|보류|일시(?:적|로)?|temporar|간헐|격일|매주|주\s*\d*\s*회|weekly|once\s+a\s+week|q\d+\s*[-~]\s*\d+h)/i;

function frequencyHitsIn(text: string): Array<{ start: number; end: number; count: number }> {
  const hits: Array<{ start: number; end: number; count: number }> = [];
  const push = (start: number, end: number, count: number) => {
    if (!Number.isFinite(count) || count < 1 || count > 12) return;
    hits.push({ start, end, count });
  };
  const korean = /(\d+)\s*(?:회|번)\s*(?:\/|per\s*)?\s*(?:일|day)|(?:1일|하루|일)\s*(\d+)\s*(?:회|번)/gi;
  for (const match of text.matchAll(korean)) {
    const start = match.index ?? 0;
    push(start, start + match[0].length, Number(match[1] ?? match[2]));
  }
  const english = /(\d+)\s*times?\s*(?:a|per)\s*day|\b(qd|od|bid|tid|qid)\b|\b(once|twice|three\s+times|four\s+times)\s*(?:a|per)?\s*(?:day|daily)\b|\bq(\d{1,2})h\b|\bevery\s+(\d{1,2})\s*hours?\b|(\d{1,2})\s*시간\s*(?:마다|간격)/gi;
  for (const match of text.matchAll(english)) {
    const start = match.index ?? 0;
    let count = 0;
    if (match[1]) count = Number(match[1]);
    else if (match[2]) count = { qd: 1, od: 1, bid: 2, tid: 3, qid: 4 }[match[2].toLowerCase()] ?? 0;
    else if (match[3]) count = { once: 1, twice: 2, 'three times': 3, 'four times': 4 }[match[3].toLowerCase().replace(/\s+/g, ' ')] ?? 0;
    else {
      const hours = Number(match[4] ?? match[5] ?? match[6]);
      if (hours > 0 && hours <= 24 && 24 % hours === 0) count = 24 / hours;
    }
    push(start, start + match[0].length, count);
  }
  return hits.sort((a, b) => a.start - b.start);
}

function removeFrequencyPhrases(text: string): string {
  const hits = frequencyHitsIn(text);
  if (hits.length === 0) return text;
  let out = text;
  for (const hit of [...hits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, hit.start) + ' '.repeat(hit.end - hit.start) + out.slice(hit.end);
  }
  return out;
}

function computedTotalToken(doseToken: string, count: number): string {
  const match = doseToken.match(/^([\d.]+)([a-z]+)$/);
  if (!match) return '';
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return '';
  return normalizeDosageToken(`${Number((amount * count).toFixed(4))}${match[2]}`);
}

export function buildDoseGrounding(text: string, knownDrugs: readonly string[] = []): DoseGrounding {
  const grounding: DoseGrounding = {
    knownDrugs: [...knownDrugs],
    doseUnion: new Set<string>(),
    doseByDrug: new Map<string, Set<string>>(),
    totalUnion: new Set<string>(),
    totalByDrug: new Map<string, Set<string>>(),
    doseUnionDay: new Map<string, Set<string>>(),
    doseByDrugDay: new Map<string, Map<string, Set<string>>>(),
    totalUnionDay: new Map<string, Set<string>>(),
    totalByDrugDay: new Map<string, Map<string, Set<string>>>(),
    sourceDays: new Set<DayKey>(),
    hasExplicitFrequency: false,
  };
  const markers = dayMarkersIn(text);
  const facts = extractDoseFacts(text);
  for (const fact of facts) {
    if (fact.reference) continue;
    const days = dayKeysAt(text, fact.start, markers);
    days.forEach((day) => grounding.sourceDays.add(day));
    const drug = extractDrugKeyNear(text, fact.start, knownDrugs);
    if (totalContextAt(text, fact.start)) {
      grounding.totalUnion.add(fact.key);
      days.forEach((day) => addToken(grounding.totalUnionDay, day, fact.key));
      if (drug) {
        addToken(grounding.totalByDrug, drug, fact.key);
        days.forEach((day) => addDayToken(grounding.totalByDrugDay, drug, day, fact.key));
      }
      continue;
    }
    grounding.doseUnion.add(fact.key);
    days.forEach((day) => addToken(grounding.doseUnionDay, day, fact.key));
    if (drug) {
      addToken(grounding.doseByDrug, drug, fact.key);
      days.forEach((day) => addDayToken(grounding.doseByDrugDay, drug, day, fact.key));
    }
  }
  const frequencies = frequencyHitsIn(text);
  if (frequencies.length > 0) {
    const isBoundary = (index: number) => {
      const ch = text[index];
      if (ch === ',' || ch === ';' || ch === '!' || ch === '?' || ch === '。' || ch === '\n') return true;
      if (ch !== '.') return false;
      const prev = text[index - 1] ?? '';
      const next = text[index + 1] ?? '';
      return !(/\d/.test(prev) && /\d/.test(next));
    };
    const segmentBounds = (start: number, end: number) => {
      let segStart = 0;
      for (let index = start - 1; index >= 0; index -= 1) {
        if (isBoundary(index)) { segStart = index + 1; break; }
      }
      let segEnd = text.length;
      for (let index = end; index < text.length; index += 1) {
        if (isBoundary(index)) { segEnd = index; break; }
      }
      return { segStart, segEnd };
    };
    const bindings = new Map<number, Array<{ start: number; end: number; count: number }>>();
    for (const hit of frequencies) {
      if (frequencyDescribesEvent(text, hit.end)) continue;
      const hitDay = dayKeysAt(text, hit.start, markers).join('|');
      const adjacent: number[] = [];
      facts.forEach((fact, index) => {
        if (fact.reference || fact.comparator || totalContextAt(text, fact.start)) return;
        const beforeGap = fact.end <= hit.start ? text.slice(fact.end, hit.start) : null;
        const afterGap = hit.end <= fact.start ? text.slice(hit.end, fact.start) : null;
        const adjacentBefore = beforeGap !== null && DOSE_TO_FREQ_GAP_RE.test(beforeGap);
        const adjacentAfter = afterGap !== null && FREQ_GAP_RE.test(afterGap);
        if (!adjacentBefore && !adjacentAfter) return;
        const factDay = dayKeysAt(text, fact.start, markers).join('|');
        if (hitDay && factDay && hitDay !== factDay) return;
        adjacent.push(index);
      });
      // 빈도에 바로 인접한 용량이 정확히 하나일 때만 연결한다(다른 약의 용량으로 차용하지 않는다).
      if (adjacent.length !== 1) continue;
      const index = adjacent[0];
      if (!bindings.has(index)) bindings.set(index, []);
      bindings.get(index)!.push(hit);
    }
    for (const [index, hits] of bindings) {
      if (hits.length !== 1) continue;
      const fact = facts[index];
      const hit = hits[0];
      const { segStart, segEnd } = segmentBounds(Math.min(fact.start, hit.start), Math.max(fact.end, hit.end));
      const localStart = Math.max(segStart, Math.min(fact.start, hit.start) - 14);
      const localEnd = Math.min(segEnd, Math.max(fact.end, hit.end) + 14);
      if (PRN_OR_STOP_RE.test(text.slice(localStart, localEnd))) continue;
      const totalToken = computedTotalToken(fact.normalized, hit.count);
      if (!totalToken) continue;
      const drug = extractDrugKeyNear(text, fact.start, knownDrugs);
      grounding.hasExplicitFrequency = true;
      const days = dayKeysAt(text, fact.start, markers);
      grounding.totalUnion.add(totalToken);
      days.forEach((day) => addToken(grounding.totalUnionDay, day, totalToken));
      if (drug) {
        addToken(grounding.totalByDrug, drug, totalToken);
        days.forEach((day) => addDayToken(grounding.totalByDrugDay, drug, day, totalToken));
      }
    }
  }
  return grounding;
}

export interface DoseViolation {
  fact: DoseFact;
  reason: 'dosage' | 'dosage_pairing';
  message: string;
}

function doseAllowed(fact: DoseFact, grounding: DoseGrounding, drug: string): boolean {
  if (drug) {
    if (grounding.doseByDrug.size > 0) return Boolean(grounding.doseByDrug.get(drug)?.has(fact.key));
    return grounding.doseUnion.has(fact.key);
  }
  return grounding.doseUnion.has(fact.key);
}

function dayAllowsToken(
  map: Map<string, Set<string>> | undefined,
  token: string,
  day: DayKey,
): boolean {
  if (!map || map.size === 0) return false;
  if (day) return Boolean(map.get(day)?.has(token));
  if (map.get('')?.has(token)) return true;
  const sets = [...map.values()].filter((set) => set.size > 0);
  if (sets.length === 0) return false;
  // 날짜 한정이 없는 총량 주장은 근거가 있는 모든 날에 같은 값일 때만 허용한다.
  return sets.every((set) => set.has(token));
}

function doseDayAllows(
  fact: DoseFact,
  grounding: DoseGrounding,
  drug: string,
  day: DayKey,
): boolean | null {
  // null이면 날짜별 근거가 없으므로 기존 전체 판정으로 돌아간다.
  if (!day) return null;
  const byDay = drug ? grounding.doseByDrugDay.get(drug) : grounding.doseUnionDay;
  if (!byDay || byDay.size === 0) return null;
  if (byDay.has(day)) return Boolean(byDay.get(day)?.has(fact.key));
  // 그날의 용량 기록이 따로 없으면 날짜를 적지 않은 처방 용량만 근거로 인정한다.
  return byDay.get('')?.has(fact.key) ? null : false;
}

/** 그날의 용량·총량 기록이 따로 없을 때만 날짜를 적지 않은 처방의 총량을 근거로 인정한다. */
function undatedTotalAllows(
  totals: Map<string, Set<string>> | undefined,
  doses: Map<string, Set<string>> | undefined,
  token: string,
  day: DayKey,
): boolean {
  return !totals?.has(day) && !doses?.has(day) && Boolean(totals?.get('')?.has(token));
}

export function validateDoseText(
  text: string,
  grounding: DoseGrounding,
  opts?: { skipReference?: boolean; rowDrug?: string },
): DoseViolation[] {
  const violations: DoseViolation[] = [];
  const seen = new Set<string>();
  for (const fact of extractDoseFacts(text)) {
    if (opts?.skipReference && fact.reference) continue;
    const claimedDays = dayKeysAt(text, fact.start);
    const day = resolveDayKey(claimedDays[claimedDays.length - 1], grounding.sourceDays);
    if (totalContextAt(text, fact.start)) {
      const drug = opts?.rowDrug
        ? normalizeDrugName(opts.rowDrug)
        : extractDrugKeyNear(text, fact.start, grounding.knownDrugs);
      let allowed = false;
      if (drug) {
        if (day) {
          if (
            grounding.totalByDrugDay.get(drug)?.get(day)?.has(fact.key)
            || undatedTotalAllows(grounding.totalByDrugDay.get(drug), grounding.doseByDrugDay.get(drug), fact.key, day)
          ) {
            allowed = true;
          } else if ((grounding.totalByDrugDay.get(drug)?.size ?? 0) === 0) {
            allowed = doseDayAllows(fact, grounding, drug, day) === true;
          }
        } else if (dayAllowsToken(grounding.totalByDrugDay.get(drug), fact.key, '')) {
          allowed = true;
        } else if ((grounding.totalByDrugDay.get(drug)?.size ?? 0) === 0
          && grounding.doseByDrug.get(drug)?.has(fact.key)) {
          allowed = true;
        }
      } else if (day) {
        if (
          grounding.totalUnionDay.get(day)?.has(fact.key)
          || undatedTotalAllows(grounding.totalUnionDay, grounding.doseUnionDay, fact.key, day)
        ) {
          allowed = true;
        } else if (grounding.totalUnionDay.size === 0
          && grounding.doseUnionDay.get(day)?.has(fact.key)) {
          allowed = true;
        }
      } else if (dayAllowsToken(grounding.totalUnionDay, fact.key, '')) {
        allowed = true;
      } else if (grounding.totalUnionDay.size === 0 && grounding.doseUnion.has(fact.key)) {
        allowed = true;
      }
      if (allowed) continue;
      const id = `total|${fact.key}|${drug}|${day}`;
      if (seen.has(id)) continue;
      seen.add(id);
      violations.push({
        fact,
        reason: 'dosage',
        message: `1일 총용량 표기('${fact.raw}')가 같은 약물·회차의 용량과 투여 빈도 근거와 일치하지 않습니다.`,
      });
      continue;
    }
    const drug = opts?.rowDrug
      ? normalizeDrugName(opts.rowDrug)
      : extractDrugKeyNear(text, fact.start, grounding.knownDrugs);
    const dayResult = doseDayAllows(fact, grounding, drug, day);
    if (dayResult === true) continue;
    if (dayResult === false) {
      const id = `dose|${fact.key}|${drug}|${day}`;
      if (seen.has(id)) continue;
      seen.add(id);
      violations.push({
        fact,
        reason: 'dosage',
        message: `용량·함량 표기('${fact.raw}')가 같은 약물·회차의 원문 인용에 없거나 다릅니다.`,
      });
      continue;
    }
    if (doseAllowed(fact, grounding, drug)) continue;
    const id = `dose|${fact.key}|${drug}`;
    if (seen.has(id)) continue;
    seen.add(id);
    violations.push({
      fact,
      reason: 'dosage',
      message: `용량·함량 표기('${fact.raw}')가 같은 약물·회차의 원문 인용에 없거나 다릅니다.`,
    });
  }
  return violations;
}
