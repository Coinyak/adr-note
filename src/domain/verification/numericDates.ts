const RELATIVE_DATE_RE = /(\d+)\s*(초|분|시간|일|주|개월|년)\s*(후|뒤|만에|전|이내|경)/g;
const SOURCE_RELATIVE_DATE_RE = /(\d+)\s*(초|분|시간|일|주|개월|년)\s*(후|뒤|만에|전|이내|경|째)/g;
const RELATIVE_UNIT_CANONICAL: Record<string, { unit: string; factor: number }> = {
  초: { unit: '시간', factor: 1 / 3600 },
  분: { unit: '시간', factor: 1 / 60 },
  시간: { unit: '시간', factor: 1 },
  일: { unit: '일', factor: 1 },
  주: { unit: '일', factor: 7 },
  개월: { unit: '개월', factor: 1 },
  년: { unit: '년', factor: 1 },
};

/** 상대 기간의 동의어(뒤/만에/째)와 주·일 단위 차이를 같은 표기로 맞춘다. */
export function canonicalRelativeDate(amount: number, unit: string, suffix: string): string {
  const spec = RELATIVE_UNIT_CANONICAL[unit] ?? { unit, factor: 1 };
  const direction = suffix === '전' || suffix === '이내' || suffix === '경' ? suffix : '후';
  return `${Number((amount * spec.factor).toFixed(4))}${spec.unit}${direction}`;
}

export interface RelativeDateEntry {
  value: string;
  index: number;
  end: number;
}

export function relativeDateEntries(text: string, includeOrdinal = false): RelativeDateEntry[] {
  const pattern = includeOrdinal ? SOURCE_RELATIVE_DATE_RE : RELATIVE_DATE_RE;
  return Array.from(text.matchAll(pattern), (match) => ({
    value: canonicalRelativeDate(Number(match[1]), match[2], match[3]),
    index: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

export function normalizedRelativeDates(text: string, includeOrdinal = false): string[] {
  return relativeDateEntries(text, includeOrdinal).map((entry) => entry.value);
}

function splitSentenceSpans(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') {
      let end = i + 1;
      while (end < text.length && text[end] === '\n') end += 1;
      out.push(text.slice(start, end));
      start = end;
      i = end - 1;
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?' || ch === '。') {
      const prev = text[i - 1] ?? '';
      const next = text[i + 1] ?? '';
      // 2026.03.01 같은 점 구분 날짜 내부의 점은 문장 경계로 보지 않는다.
      if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) continue;
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

const DATE_CONTEXT_STOP_PREFIX_RE =
  /^(?:발생|발현|확인|시작|시행|관찰|기재|진행|투여|투약|복용|중단|환자|합성|약물|정도|이후|이전|관련|가능|경과|상태|당시|현재|예정)/;

function meaningfulTokens(text: string): string[] {
  const tokens = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  for (const token of tokens) {
    if (token.length < 2 || /^\d+$/.test(token)) continue;
    if (DATE_CONTEXT_STOP_PREFIX_RE.test(token)) continue;
    out.add(token);
  }
  return Array.from(out);
}

interface DatedEvent {
  time: number;
  tokens: string[];
}

function datedEventsIn(sentence: string): DatedEvent[] {
  const tokens = meaningfulTokens(sentence);
  return Array.from(sentence.matchAll(ISO_DATE_RE), (match) => ({
    time: Date.parse(`${normalizeDate(match[1], match[2], match[3])}T00:00:00Z`),
    tokens,
  })).filter((event) => Number.isFinite(event.time));
}

interface DatePairEvidence {
  durationKey: string;
  laterTokens: string[];
}

function datePairEvidence(sourceText: string): DatePairEvidence[] {
  const out: DatePairEvidence[] = [];
  const sentences = splitSentenceSpans(sourceText);
  const datesBySentence = sentences.map(datedEventsIn);
  const addPairs = (left: DatedEvent[], right: DatedEvent[]) => {
    for (const first of left) {
      for (const second of right) {
        if (first === second || first.time === second.time) continue;
        const days = Math.round(Math.abs(second.time - first.time) / 86_400_000);
        if (days <= 0) continue;
        const later = first.time < second.time ? second : first;
        out.push({
          durationKey: canonicalRelativeDate(days, '일', '후').slice(0, -1),
          laterTokens: later.tokens,
        });
      }
    }
  };
  for (let i = 0; i < datesBySentence.length; i += 1) {
    const current = datesBySentence[i];
    if (current.length > 1) addPairs(current, current);
    if (i + 1 < datesBySentence.length) addPairs(current, datesBySentence[i + 1]);
  }
  return out;
}

/**
 * 절대 날짜 쌍의 기간은 '후' 방향이면서 상대 표현 뒤의 사건 표현이
 * 뒤 날짜 문맥과 실제로 겹칠 때만 근거로 인정한다.
 */
export function datePairSupportsRelative(sourceText: string, relative: string, followingText: string): boolean {
  if (!relative.endsWith('후')) return false;
  const durationKey = relative.slice(0, -1);
  const candidates = datePairEvidence(sourceText).filter((item) => item.durationKey === durationKey);
  if (candidates.length === 0) return false;
  const outputTokens = meaningfulTokens(followingText);
  if (outputTokens.length === 0) return false;
  return candidates.some((item) =>
    outputTokens.some((token) =>
      item.laterTokens.some((sourceToken) => token === sourceToken || token.includes(sourceToken) || sourceToken.includes(token))));
}

function addRelativeDays(iso: string, amount: number, unit: string, direction: 'after' | 'before'): string | null {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return null;
  const base = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(base.getTime())) return null;
  const sign = direction === 'after' ? 1 : -1;
  let date: Date;
  if (unit === '초' || unit === '분' || unit === '시간') {
    const unitMs = unit === '초' ? 1000 : unit === '분' ? 60_000 : 3_600_000;
    date = new Date(base.getTime() + sign * amount * unitMs);
  } else {
    date = new Date(base.getTime());
    if (unit === '일') date.setUTCDate(date.getUTCDate() + sign * amount);
    else if (unit === '주') date.setUTCDate(date.getUTCDate() + sign * amount * 7);
    else if (unit === '개월') date.setUTCMonth(date.getUTCMonth() + sign * amount);
    else date.setUTCFullYear(date.getUTCFullYear() + sign * amount);
  }
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** 원문에 명시된 절대 날짜와 상대 간격이 모두 있을 때만, 상대 표현 직전 기준일에 연결해 파생 날짜를 허용한다. */
export function deriveAnchoredDates(sourceText: string): Set<string> {
  const out = new Set<string>();
  const dateRe = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
  const blocks = sourceText.split(/\n\s*\n/);
  for (const block of blocks) {
    const anchors = Array.from(block.matchAll(dateRe), (m) => ({
      index: m.index ?? 0,
      iso: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`,
    }));
    if (anchors.length === 0) continue;
    for (const match of block.matchAll(SOURCE_RELATIVE_DATE_RE)) {
      const amount = Number(match[1]);
      const unit = match[2];
      const direction = match[3] === '전' ? 'before' : 'after';
      if (!Number.isFinite(amount)) continue;
      const matchIndex = match.index ?? 0;
      const anchor = [...anchors].reverse().find((item) => item.index < matchIndex);
      if (!anchor) continue;
      const derived = addRelativeDays(anchor.iso, amount, unit, direction);
      if (derived) out.add(derived);
    }
  }
  return out;
}

export function normalizeDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

const ISO_DATE_RE = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
export function normalizedDatesIn(text: string): string[] {
  return Array.from(text.matchAll(ISO_DATE_RE), (m) => normalizeDate(m[1], m[2], m[3]));
}

