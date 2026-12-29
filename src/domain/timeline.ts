import type { AdrCase, TimelineEvent } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { isValidIsoDate, normalizeKoreanDateToIso } from '../utils/dateValidation';

function parseIsoTimestamp(raw: string): number | null {
  const source = (raw || '').trim();
  const clockMatch = source.match(/^(.+?)\s+(\d{1,2}:\d{2})$/);
  const normalized = clockMatch
    ? `${normalizeKoreanDateToIso(clockMatch[1]) ?? clockMatch[1]} ${clockMatch[2]}`
    : (normalizeKoreanDateToIso(source) ?? source);
  const m = normalized.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  // 월 단위 부분 날짜는 그 달 1일로 배치하되 표시 문자열은 원문을 유지한다.
  const date = m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}-01`;
  const hh = m[4] ? m[4].padStart(2, '0') : '00';
  const mm = m[5] || '00';
  const ts = Date.parse(`${date}T${hh}:${mm}:00Z`);
  return Number.isFinite(ts) ? ts : null;
}

/**
 * 타임라인 정렬 키는 `날짜_시각_역할_라벨` 형태다. ISO/한글 연도·월 날짜는
 * 날짜·시각 순으로 비교하고, 연도를 알 수 없는 `6월` 같은 표기는 억지로
 * 연도 사이에 끼워 넣지 않고 원래 순서를 유지한 채 뒤에 둔다.
 */
function compareTimelineSortKeys(a: string, b: string): number {
  const split = (key: string) => {
    const parts = key.split('_');
    const date = parts[0] || '';
    const clock = parts[1] || '';
    const normalized = normalizeKoreanDateToIso(date);
    const iso = normalized ?? (/^\d{4}(?:-\d{2}){0,2}$/.test(date) ? date : '');
    return { iso, clock, sortable: Boolean(iso) };
  };
  const left = split(a);
  const right = split(b);
  if (left.sortable && right.sortable) {
    if (left.iso !== right.iso) return left.iso < right.iso ? -1 : 1;
    return left.clock.localeCompare(right.clock);
  }
  if (left.sortable !== right.sortable) return left.sortable ? -1 : 1;
  return 0;
}

const SYMPTOM_TIMELINE_ALIASES: Array<[string[], string[]]> = [
  [['오심', '구역'], ['오심', '구역', '울렁', 'nausea']],
  [['구토'], ['구토', 'vomit', 'emesis']],
  [['어지러움', '어지럼'], ['어지러움', '어지럼', '현기증', 'dizziness', 'dizzy']],
  [['발한', '식은땀'], ['발한', '식은땀', 'diaphoresis', 'sweat']],
  [['저혈압'], ['저혈압', 'hypotension', 'sbp']],
  [['발진'], ['발진', '홍반', 'rash', 'erythema']],
  [['두드러기'], ['두드러기', 'urticaria']],
  [['발열'], ['발열', '열감', 'fever']],
  [['오한'], ['오한', 'chills', 'rigor']],
  [['호흡곤란'], ['호흡곤란', 'dyspnea']],
];

function padClockTime(hhmm: string): string | undefined {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

function buildDrugMatchGroups(drug: string, kpicQuery?: string): string[][] {
  const base = drug.split('(')[0].trim();
  const baseTokens = base
    .split(/[\s/+,]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3 && !/^(tab|tabs|inj|cap|sol|premix|semi|mg|ml|mcg)$/i.test(t));
  const primary = [
    base.toLowerCase(),
    (kpicQuery || '').trim().toLowerCase(),
    baseTokens[0] || '',
  ].filter((t) => t.length >= 2);
  const paren = drug.match(/\(([^)]+)\)/)?.[1] || '';
  const secondary = paren
    .split(/[/,;+·]/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3);
  return [Array.from(new Set(primary)), Array.from(new Set(secondary))].filter((g) => g.length > 0);
}

function buildSymptomKeywords(term: string): string[] {
  const clean = term.trim().toLowerCase();
  const out = new Set<string>();
  if (clean.length >= 2) out.add(clean);
  for (const part of clean.split(/[()/,·\s]+/)) {
    if (part.length >= 2) out.add(part);
  }
  for (const [triggers, aliases] of SYMPTOM_TIMELINE_ALIASES) {
    if (triggers.some((t) => clean.includes(t))) {
      for (const a of aliases) out.add(a);
    }
  }
  return Array.from(out);
}

function isNonAdministeredOrUncertain(text: string): boolean {
  const denied = /미\s*(?:투여|투약|복용|주입)|(?:투여|투약|복용|주입)(?:\s*\([^)]*\))?\s*(?:안\s*(?:함|했|하|됨)|하지\s*않|못\s*(?:함|했|하))/;
  const uncertain = /(?:투여|투약|복용|주입)\s*(?:예정|여부)/;
  const completed = /(?:투여|투약|복용|주입)\s*(?:함|했|하였|하였습니다|완료|됨)/;
  return denied.test(text) || /거부|누락|보류|미기록|미확인|확인\s*필요|기록\s*없음/.test(text) || (uncertain.test(text) && !completed.test(text));
}

function hasPerformedAdministration(text: string): boolean {
  return /(?:투여|투약|복용|주입)(?:\s*(?:함|했|하였|완료|됨|개시|시작)|\s*\(\d{1,2}:\d{2}\)|\s*:\s*\d{1,2}:\d{2}|(?=\s*[.!]?\s*$))/.test(text);
}

const UNIT_CLOCK_RE = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;
const NON_EVENT_CLOCK_CTX_RE = /(?:NRS|SBP|DBP|비율|체중)/i;
const ADR_ONSET_RE = /(?:발현|발생|호소|관찰(?:됨|되어|되었|되(?:고|며))|나타(?:남|났|나(?:고|며|서))|생김|생겼)/;
const RECOVERY_RE = /(?:없음|소실|호전|회복|감소|완화|종료|괜찮|좋아졌|나아졌)/;
const RECOVERY_EVENT_RE = /(?:소실|호전|회복|감소|완화|괜찮|좋아졌|나아졌)/;
const CESSATION_RE = /중단|중지|종료|보류/;

function unitEventPhases(text: string): string[] {
  const out: string[] = [];
  if (hasPerformedAdministration(text) && !CESSATION_RE.test(text)) out.push('drugStart');
  if (CESSATION_RE.test(text)) out.push('drugEnd');
  if (ADR_ONSET_RE.test(text) && !RECOVERY_RE.test(text)) out.push('adrOnset');
  if (RECOVERY_EVENT_RE.test(text)) out.push('adrEnd');
  return out;
}

function extractUniqueUnitClock(text: string): string | undefined {
  if (NON_EVENT_CLOCK_CTX_RE.test(text)) return undefined;
  const clocks = new Set<string>();
  for (const m of text.matchAll(UNIT_CLOCK_RE)) {
    const padded = padClockTime(`${m[1]}:${m[2]}`);
    if (padded) clocks.add(padded);
  }
  return clocks.size === 1 ? [...clocks][0] : undefined;
}

function splitTimelineUnits(line: string): Array<{ text: string; historical: boolean }> {
  const sentences = line
    .split(/(?<=[.!?。])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return sentences.flatMap((sentence) => {
    const historical = /^\s*(?:과거력|병력)\s*[:：]/.test(sentence);
    const hasMultipleClocks = [...sentence.matchAll(UNIT_CLOCK_RE)].length >= 2;
    const merged: string[] = [];
    for (const part of sentence.split(/,\s+/).map((p) => p.trim()).filter(Boolean)) {
      const prev = merged[merged.length - 1];
      // 약명과 용량 사이의 쉼표는 지킨다. 새 시각이나 앞의 완결된 사건이 경계다.
      const breakHere = prev && (extractUniqueUnitClock(part) || unitEventPhases(prev).length > 0);
      if (breakHere) merged.push(part);
      else if (prev) merged[merged.length - 1] = `${prev}, ${part}`;
      else merged.push(part);
    }
    const clauses = hasMultipleClocks
      ? merged.flatMap((c) => c.split(/(?<=으며|하고|하여|되었으며|하였으며)\s+/).map((p) => p.trim()).filter(Boolean))
      : merged;
    return (clauses.length > 0 ? clauses : [sentence]).map((text) => ({ text, historical }));
  });
}

function extractClockTimeFromCase(
  c: AdrCase,
  rawDate: string,
  keywordGroups: string[][],
  noteHint: string | undefined,
  mode: 'drugStart' | 'drugEnd' | 'adrOnset' | 'adrEnd',
  fullDrugName?: string,
): { date: string; clockTime?: string } {
  const trimmedDate = rawDate.trim();
  const inlineMatch = trimmedDate.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?/);
  const date = inlineMatch ? inlineMatch[1] : trimmedDate;
  if (inlineMatch?.[2]) {
    const padded = padClockTime(inlineMatch[2]);
    if (padded) return { date, clockTime: padded };
  }

  if (noteHint) {
    const hint = noteHint.trim();
    const contextual =
      mode === 'drugEnd'
        ? hint.match(/(?:중단|중지|종료|보류)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) || hint.match(/(\d{1,2}:\d{2})\s*(?:중단|중지|종료|보류)/)
        : mode === 'drugStart'
          ? hint.match(/(?:투여|투약|복용|주입|개시|시작)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) ||
            hint.match(/(\d{1,2}:\d{2})\s*(?:투여|투약|복용|주입)/)
          : mode === 'adrOnset'
            ? hint.match(/(?:발현|발생|호소)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) ||
              hint.match(/(\d{1,2}:\d{2})\s*(?:발현|발생|호소)/)
            : hint.match(/(?:회복|소실|종료|없음)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) ||
              hint.match(/(\d{1,2}:\d{2})\s*(?:회복|소실|종료|없음)/);
    if (contextual?.[1] && !(mode === 'drugStart' && (isNonAdministeredOrUncertain(hint) || !hasPerformedAdministration(hint)))) {
      const padded = padClockTime(contextual[1]);
      if (padded) return { date, clockTime: padded };
    }
    if (mode !== 'drugEnd' && mode !== 'adrEnd' && !(mode === 'adrOnset' && /없음|소실|호전|회복|감소|완화|종료|괜찮/.test(hint)) && (mode !== 'drugStart' || (/^\d{1,2}:\d{2}$/.test(hint) && !isNonAdministeredOrUncertain(hint)))) {
      const anyTime = hint.match(/\b(\d{1,2}:\d{2})\b/);
      if (anyTime?.[1]) {
        const padded = padClockTime(anyTime[1]);
        if (padded) return { date, clockTime: padded };
      }
    }
  }

  const lines = [c.detail, c.rawEmr].filter(Boolean).join('\n\u0000\n').split(/\r?\n/);
  const hasAnyDateHeader = lines.some((l) => /(?:^#\s*|^\s*)(?:20)?\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/.test(l));
  const reportYear = date.slice(0, 4) || c.dateSort.slice(0, 4);
  const recoveryRe = RECOVERY_RE;
  const resolvedRe = /(?:없음|소실|사라짐|사라졌|관찰되지\s*않)/;
  const phase = mode === 'drugStart' ? /투여|투약|복용|주입/ : mode === 'drugEnd' ? CESSATION_RE : mode === 'adrEnd' ? recoveryRe : ADR_ONSET_RE;

  const scanForGroup = (keywords: string[]): string | undefined => {
    if (keywords.length === 0) return undefined;
    let currentDate: string | undefined;
    let currentTime: string | undefined;
    const hits = new Set<string>();
    const resolvedHits = new Set<string>();
    for (const line of lines) {
      if (line === '\u0000') {
        currentDate = undefined;
        currentTime = undefined;
        continue;
      }
      const headerMatch = line.match(/^\s*#?\s*(?:(20\d{2})|(\d{2}))[-/.](\d{1,2})[-/.](\d{1,2})\b/);
      if (headerMatch) {
        const y = headerMatch[1] || `${reportYear.slice(0, 2)}${headerMatch[2]}`;
        currentDate = `${y}-${headerMatch[3].padStart(2, '0')}-${headerMatch[4].padStart(2, '0')}`;
        const headerClock = line.slice(headerMatch[0].length).match(/^\s+(\d{1,2}:\d{2})\b/);
        currentTime = headerClock ? padClockTime(headerClock[1]) : undefined;
      }
      const standaloneDate = line.match(/^\s*(\d{4}-\d{2}-\d{2})\b/);
      if (standaloneDate) {
        currentDate = standaloneDate[1];
        const datedClock = line.slice(standaloneDate[0].length).match(/^\s+(\d{1,2}:\d{2})\b/);
        currentTime = datedClock ? padClockTime(datedClock[1]) : undefined;
      }
      const matchUnit = (unit: string, unitTime: string | undefined, historical = false) => {
        const dateMatches = !hasAnyDateHeader || !currentDate || currentDate === date;
        if (!dateMatches || !unitTime) return;

        const lowLine = unit.toLowerCase();
        if (!keywords.some((kw) => lowLine.includes(kw))) return;
        const cessation = CESSATION_RE.test(unit);
        if (mode === 'drugStart') {
          const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
          const bareItem = unit.match(/^\s*[-*·]\s*(.+?)\s*$/)?.[1];
          const exactItem = !!bareItem && !!fullDrugName && normalize(bareItem) === normalize(fullDrugName);
          const name = normalize((fullDrugName?.split('(')[0] || '').replace(/\s+(?:po|iv|im|sc)$/i, ''));
          const normalizedLine = normalize(unit);
          const nameIndex = name ? normalizedLine.indexOf(name) : -1;
          const nameBoundary = nameIndex >= 0 && (nameIndex === 0 || /[\s*·-]/.test(normalizedLine[nameIndex - 1])) && /[\s을를이가은는,.:]/.test(normalizedLine[nameIndex + name.length] || '');
          const fullIdentityMatches = !/[()]/.test(fullDrugName || '') || normalizedLine.includes(normalize(fullDrugName || ''));
          const chartDose = fullIdentityMatches && nameBoundary && /\b\d+(?:\.\d+)?\s*(?:정|tab(?:let)?s?|t|mg|mcg|g|ml|병|vial|via|amp(?:oule)?)(?=\s|\[|$)/i.test(unit) && /\[(?:p\.?o\.?|miv|iv(?:\s+(?:bolus|over\s+\d+\s*min(?:utes?)?))?|im|sc)\]/i.test(unit) && !/예정|처방|지시|계획|병력|알레르기|과거력/.test(unit) && !isNonAdministeredOrUncertain(unit);
          const positive = fullIdentityMatches && nameBoundary && hasPerformedAdministration(unit) && !/병력|알레르기|과거력/.test(unit) && !isNonAdministeredOrUncertain(unit);
          if (cessation || (!exactItem && !positive && !chartDose)) return;
        }
        if (mode === 'drugEnd' && !cessation) return;

        if (mode === 'adrEnd') {
          if (recoveryRe.test(unit) || resolvedRe.test(unit)) hits.add(unitTime);
          if (resolvedRe.test(unit)) resolvedHits.add(unitTime);
          return;
        }
        if (mode === 'adrOnset') {
          const nonOnsetEdu = /예방|교육|안내|설명|자료|수령|상담/.test(unit) && !ADR_ONSET_RE.test(unit);
          if (historical || nonOnsetEdu || recoveryRe.test(unit) || /과거력|병력|부인|관찰되지\s*않|발생하지\s*않|호소하지\s*않|나타나지\s*않|(?:발현|발생|호소)\s*(?:여부|미확인|의심)/.test(unit)) return;
        }
        hits.add(unitTime);
      };

      const units = splitTimelineUnits(line);
      const lineTimeMatch = line.match(/^\s*(?:[-*·]\s*)?(\d{1,2}:\d{2})(?:경)?\b/);
      if (units.length > 1) {
        const leadingClock = headerMatch || standaloneDate
          ? currentTime
          : (lineTimeMatch ? padClockTime(lineTimeMatch[1]) : undefined);
        const lineClocks = NON_EVENT_CLOCK_CTX_RE.test(line)
          ? new Set<string>()
          : new Set(Array.from(line.matchAll(UNIT_CLOCK_RE), (m) => padClockTime(`${m[1]}:${m[2]}`)).filter(Boolean));
        const isChildLine = /^\s*[-*·]/.test(line) || /^\s+\S/.test(line);
        const sharedLineClock = leadingClock && lineClocks.size === 1
          ? leadingClock
          : (isChildLine && lineClocks.size === 0 && !NON_EVENT_CLOCK_CTX_RE.test(line) ? currentTime : undefined);
        const priorPhases = new Set<string>();
        for (const unit of units) {
          const unitDateMatch = unit.text.match(/^\s*#?\s*(?:(20\d{2})|(\d{2}))[-/.](\d{1,2})[-/.](\d{1,2})\b/);
          if (unitDateMatch) {
            const y = unitDateMatch[1] || `${reportYear.slice(0, 2)}${unitDateMatch[2]}`;
            currentDate = `${y}-${unitDateMatch[3].padStart(2, '0')}-${unitDateMatch[4].padStart(2, '0')}`;
          }
          const unitPhases = unitEventPhases(unit.text);
          const hasPhaseConflict = unitPhases.some((p) => [...priorPhases].some((prev) => prev !== p));
          const explicitClock = extractUniqueUnitClock(unit.text);
          const inheritsClock = !hasPhaseConflict && (priorPhases.size === 0 || isChildLine);
          const unitTime = explicitClock ?? (inheritsClock ? sharedLineClock : undefined);
          for (const p of unitPhases) priorPhases.add(p);
          // 문장에 시각이 등장한다는 이유만으로 해당 증상의 발현 시각으로 쓰지 않는다.
          if (mode === 'adrOnset' && !phase.test(unit.text)) continue;
          matchUnit(unit.text, unitTime, unit.historical);
        }
        currentTime = priorPhases.size > 1 ? undefined : sharedLineClock;
        continue;
      }

      if (lineTimeMatch) {
        currentTime = padClockTime(lineTimeMatch[1]);
      } else if (!/^\s*[-*·]/.test(line) && !/^\s+\S/.test(line) && line.trim() !== '') {
        if (!headerMatch && !standaloneDate) {
          const inline = line.match(/\b(\d{1,2}:\d{2})(?:에|경)?\b/);
          const matchesSubject = keywords.some((kw) => line.toLowerCase().includes(kw));
          currentTime = inline && matchesSubject && phase.test(line) && !NON_EVENT_CLOCK_CTX_RE.test(line)
            ? padClockTime(inline[1])
            : undefined;
        }
      }

      matchUnit(line, currentTime, units[0]?.historical ?? false);
    }
    if (mode === 'adrEnd' && resolvedHits.size === 1) {
      const resolved = [...resolvedHits][0];
      if ([...hits].every((hit) => hit <= resolved)) return resolved;
    }
    return hits.size === 1 ? [...hits][0] : undefined;
  };

  for (const group of keywordGroups) {
    const hit = scanForGroup(group);
    if (hit) return { date, clockTime: hit };
  }
  return { date };
}

/**
 * Builds chronologically ordered timeline events with extracted clock times and
 * relative chart percentages from structured suspect/concomitant/ADR rows.
 */
export function buildTimelineFromCase(c: AdrCase): TimelineEvent[] {
  interface RawNode {
    sortKey: string;
    role: 'suspect' | 'concom' | 'adr';
    time: string;
    endTime?: string;
    label: string;
    tag: string;
    adr: boolean;
    detail: string;
  }
  const raw: RawNode[] = [];

  for (const s of c.suspectRows) {
    if (isPlaceholderText(s.drug)) continue;
    const drugLabel = s.drug.split('(')[0].trim() || s.drug;
    const rawStart = s.startDate.trim();
    const rawEnd = s.endDate.trim();
    const startWithClock = rawStart && s.startTime && !rawStart.includes(':') ? `${rawStart} ${s.startTime}` : rawStart;
    const endWithClock = rawEnd && s.endTime && !rawEnd.includes(':') ? `${rawEnd} ${s.endTime}` : rawEnd;
    const drugMatchGroups = buildDrugMatchGroups(s.drug, s.kpicQuery);
    const endInfo = rawEnd
      ? extractClockTimeFromCase(c, endWithClock, drugMatchGroups, s.action, 'drugEnd')
      : undefined;
    const endDisplay = endInfo
      ? endInfo.clockTime
        ? `${endInfo.date} ${endInfo.clockTime}`
        : endInfo.date
      : '';
    if (rawStart) {
      const startInfo = extractClockTimeFromCase(
        c,
        startWithClock,
        drugMatchGroups,
        s.doseNote,
        'drugStart',
        s.drug,
      );
      const timeDisplay = startInfo.clockTime ? `${startInfo.date} ${startInfo.clockTime}` : startInfo.date;
      const clockSort = startInfo.clockTime || '00:00';
      raw.push({
        sortKey: `${startInfo.date}_${clockSort}_0_${drugLabel}`,
        role: 'suspect',
        time: timeDisplay,
        endTime: endDisplay && endDisplay !== timeDisplay ? endDisplay : undefined,
        label: drugLabel,
        tag: '의심약 · 투약 개시',
        adr: false,
        detail: [rawEnd ? `${startInfo.date} ~ ${endInfo?.date || rawEnd}` : '', s.dose ? `용량 ${s.dose}` : '', s.indication]
          .filter(Boolean)
          .join(' · ') || '의심약 투여 시작',
      });
    }
    if (endInfo) {
      const clockSort = endInfo.clockTime || '23:59';
      raw.push({
        sortKey: `${endInfo.date}_${clockSort}_3_${drugLabel}`,
        role: 'suspect',
        time: endDisplay,
        label: drugLabel,
        tag: s.action && s.action !== '알 수 없음' ? `의심약 · ${s.action}` : '의심약 · 투여 종료',
        adr: false,
        detail: s.rechallenge || '투약 종료/조치',
      });
    }
  }

  for (const cm of c.concomRows) {
    if (isPlaceholderText(cm.drug)) continue;
    const drugLabel = cm.drug.split('(')[0].trim() || cm.drug;
    const rawStart = cm.startDate.trim();
    const rawEnd = cm.endDate.trim();
    const startWithClock = rawStart && cm.startTime && !rawStart.includes(':') ? `${rawStart} ${cm.startTime}` : rawStart;
    const endWithClock = rawEnd && cm.endTime && !rawEnd.includes(':') ? `${rawEnd} ${cm.endTime}` : rawEnd;
    if (rawStart) {
      const startInfo = extractClockTimeFromCase(
        c,
        startWithClock,
        buildDrugMatchGroups(cm.drug, cm.kpicQuery),
        cm.note,
        'drugStart',
        cm.drug,
      );
      const timeDisplay = startInfo.clockTime ? `${startInfo.date} ${startInfo.clockTime}` : startInfo.date;
      const clockSort = startInfo.clockTime || '00:00';
      raw.push({
        sortKey: `${startInfo.date}_${clockSort}_1_${drugLabel}`,
        role: 'concom',
        time: timeDisplay,
        endTime: rawEnd && endWithClock !== timeDisplay ? endWithClock : undefined,
        label: drugLabel,
        tag: '병용',
        adr: false,
        detail: [rawEnd ? `${rawStart} ~ ${rawEnd}` : '', cm.doseNote || cm.dose, cm.note || cm.action]
          .filter(Boolean)
          .join(' · ') || '병용약 투여',
      });
    }
  }

  for (const a of c.adrRows) {
    if (isPlaceholderText(a.term)) continue;
    const rawStart = a.startDate.trim();
    const rawEnd = a.endDate.trim();
    const endWithClock = rawEnd && a.endTime && !rawEnd.includes(':') ? `${rawEnd} ${a.endTime}` : rawEnd;
    const symptomKw = [buildSymptomKeywords(a.term)];
    const endInfo = rawEnd ? extractClockTimeFromCase(c, endWithClock, symptomKw, a.timeNote, 'adrEnd') : undefined;
    const endDisplay = endInfo
      ? endInfo.clockTime
        ? `${endInfo.date} ${endInfo.clockTime}`
        : endInfo.date
      : '';
    if (rawStart) {
      const onsetInfo = extractClockTimeFromCase(c, rawStart, symptomKw, a.timeNote, 'adrOnset');
      const timeDisplay = onsetInfo.clockTime ? `${onsetInfo.date} ${onsetInfo.clockTime}` : onsetInfo.date;
      const clockSort = onsetInfo.clockTime || '00:00';
      raw.push({
        sortKey: `${onsetInfo.date}_${clockSort}_2_${a.term}`,
        role: 'adr',
        time: timeDisplay,
        endTime: endDisplay && endDisplay !== timeDisplay ? endDisplay : undefined,
        label: a.term,
        tag: '이상반응 발현',
        adr: true,
        detail: [rawEnd ? `${onsetInfo.date} ~ ${endInfo?.date || rawEnd}` : '', a.sae, a.action].filter(Boolean).join(' · ') || '이상반응 발생',
      });
    }
    if (endInfo) {
      const clockSort = endInfo.clockTime || '23:59';
      raw.push({
        sortKey: `${endInfo.date}_${clockSort}_4_${a.term}`,
        role: 'adr',
        time: endDisplay,
        label: a.term,
        tag: a.outcome || '경과 추적',
        adr: true,
        detail: '증상 회복/종료 시점',
      });
    }
  }

  raw.sort((a, b) => compareTimelineSortKeys(a.sortKey, b.sortKey));
  if (raw.length === 0) return c.timeline;

  const timestamps = raw
    .flatMap((ev) => [parseIsoTimestamp(ev.time), ev.endTime ? parseIsoTimestamp(ev.endTime) : null])
    .filter((v): v is number => v !== null);
  const minTs = timestamps.length > 0 ? Math.min(...timestamps) : null;
  const maxTs = timestamps.length > 0 ? Math.max(...timestamps) : null;
  const spanTs = minTs !== null && maxTs !== null && maxTs > minTs ? maxTs - minTs : 0;

  return raw.map((ev) => {
    const startTs = parseIsoTimestamp(ev.time);
    const endTs = ev.endTime ? parseIsoTimestamp(ev.endTime) : null;
    // 동일 시각(또는 날짜만 있는 단일 일자) 사건은 인위적으로 엇갈리게 퍼뜨리지 않고 같은 위치에 정렬한다.
    const pct =
      spanTs > 0 && startTs !== null
        ? Math.round(6 + ((startTs - (minTs as number)) / spanTs) * 84)
        : 50;
    let endPct: number | undefined;
    if (ev.endTime) {
      if (spanTs > 0 && endTs !== null && endTs > (startTs ?? -1)) {
        endPct = Math.min(95, Math.max(pct + 8, Math.round(6 + ((endTs - (minTs as number)) / spanTs) * 84)));
      } else {
        endPct = Math.min(95, pct + 18);
      }
    }
    return {
      time: ev.time,
      role: ev.role,
      label: ev.label,
      tag: ev.tag,
      pct,
      endPct,
      single: !endPct,
      adr: ev.adr,
      detail: ev.detail,
    };
  });
}

/**
 * Parses `YYYY-MM-DD` (with optional validated `HH:MM`) timeline timestamps.
 */
export function parseTimelineTime(value: string): { date: string; clock?: string } | null {
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?$/);
  if (!match || !isValidIsoDate(match[1])) return null;
  const clock = match[2] ? padClockTime(match[2]) : undefined;
  return match[2] && !clock ? null : { date: match[1], clock };
}

/**
 * Groups simultaneous non-ADR drug administrations sharing the exact date and clock time.
 */
export function groupTimelineEvents(events: TimelineEvent[]): Array<{ time: string; items: TimelineEvent[] }> {
  const groups: Array<{ time: string; items: TimelineEvent[] }> = [];
  const isAdministration = (event: TimelineEvent) => !event.adr && /^(?:의심약 · )?투약 개시$|^병용$/.test(event.tag);
  for (const item of events) {
    const parsed = parseTimelineTime(item.time);
    const group = parsed?.clock && isAdministration(item)
      ? groups.find((candidate) => parseTimelineTime(candidate.time)?.date === parsed.date &&
          parseTimelineTime(candidate.time)?.clock === parsed.clock && candidate.items.every((event) =>
            isAdministration(event) && event.label.trim().toLowerCase() !== item.label.trim().toLowerCase()))
      : undefined;
    if (group) group.items.push(item);
    else groups.push({ time: item.time, items: [item] });
  }
  return groups;
}

/**
 * Preserves saved and manual timeline events while filling a missing clock from
 * a single unambiguous structured match and sorting timed events within each date.
 */
export function timelineForDisplay(c: AdrCase): TimelineEvent[] {
  const saved = c.timeline || [];
  if (!saved.length) return saved;
  const generated = buildTimelineFromCase(c);
  const resolved = saved.map((event) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(event.time)) return event;
    const candidates = generated.filter((item) => item.label === event.label && item.tag === event.tag &&
      item.time.startsWith(`${event.time} `) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(item.time));
    return candidates.length === 1 ? { ...event, time: candidates[0].time } : event;
  });
  const dates = new Set(resolved.map((event) => parseTimelineTime(event.time)?.date).filter(Boolean));
  for (const date of dates) {
    const positions = resolved.flatMap((event, index) => parseTimelineTime(event.time)?.date === date ? [index] : []);
    const ordered = positions.map((index) => resolved[index]).sort((a, b) => {
      const left = parseTimelineTime(a.time)?.clock;
      const right = parseTimelineTime(b.time)?.clock;
      return left && right ? left.localeCompare(right) : left ? -1 : right ? 1 : 0;
    });
    positions.forEach((position, index) => {
      resolved[position] = ordered[index];
    });
  }
  return resolved;
}
