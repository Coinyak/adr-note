import type { EmrPageIndexNode, EmrSpan } from '../../types/emrIndex';

export const EMR_PARSER_VERSION = 'emr-index-v1';

const RE_DATE = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/;
const RE_HEADER_DATE_LABEL = /^(?:(?:작성|기록|진료|보고|검사)일(?:시|자)?|Date)\s*[:：]/i;
const RE_HISTORY_SECTION = /^(?:past\s+(?:medical\s+|surgical\s+)?history|family\s+history|social\s+history|pmhx?|pshx?|fhx|shx|과거(?:병)?력|기왕력|가족력|사회력)(?:\s*[:：]|\s*\([^)]*\)\s*$|$)/i;
const RE_STANDALONE_HEADER_DATE = /^(?:(?:#\s*)?(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})(?:\s+(?:[01]?\d|2[0-3]):[0-5]\d)?|\[(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})(?:\s+(?:[01]?\d|2[0-3]):[0-5]\d)?\])(?:\s*\([^)]*\))?\s*$/;
const RE_HASH_DATE = /^#\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b/;
const RE_TIMESTAMPED_DATE = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s+(?:[01]?\d|2[0-3]):[0-5]\d\b/;
const RE_LEADING_BLOCK_DATE = /^(?:[-*·]\s*)?(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b/;
export const RE_DATE_ALL = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
export const RE_TIME = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/;
const RE_DEPT = /작성과\s*[:：]\s*([^\n(]+)/;

function extractHeaderDate(
  trimmed: string,
  startsDoc: boolean,
  hasDept: boolean,
  startsBlock: boolean,
  inHistorySection: boolean,
): string | null {
  if (startsDoc || hasDept || RE_HEADER_DATE_LABEL.test(trimmed)) {
    const match = trimmed.match(RE_DATE);
    return match ? normalizeDate(match[0]) : null;
  }
  if (inHistorySection) return null;
  const matched = trimmed.match(RE_STANDALONE_HEADER_DATE)
    ?? trimmed.match(RE_HASH_DATE)
    ?? trimmed.match(RE_TIMESTAMPED_DATE)
    ?? (startsBlock ? trimmed.match(RE_LEADING_BLOCK_DATE) : null);
  const dateToken = matched?.[1] ?? matched?.[2];
  return dateToken ? normalizeDate(dateToken) : null;
}

export function normalizeDate(raw: string): string {
  const parts = raw.trim().split(/[-/.]/);
  if (parts.length !== 3) return raw.trim();
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(month) || !Number.isFinite(day)) return raw.trim();
  return `${parts[0]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function detectDocHeader(line: string): string | null {
  const t = line.trim();
  if (!t) return null;
  if (t.includes('퇴원요약') || t.includes('퇴원 요약')) return 'discharge';
  if (t.includes('외래경과')) return 'outpatient';
  if (t.includes('입원경과') || t.includes('입원 기록')) return 'inpatient';
  if (t.includes('초진')) return 'outpatient';
  if (t.includes('응급실')) return 'emergency';
  if (t.includes('간호일지') || t.includes('투약기록') || t.startsWith('MAR')) return 'nursing_mar';
  if (t.includes('협진 회신') || t.includes('협진회신')) return 'consult';
  if (t.includes('검사결과') || t.startsWith('Lab') || t.startsWith('LAB')) return 'lab';
  return null;
}

function detectSection(line: string): string | null {
  const t = line.trim();
  if (!t) return null;
  if (t.startsWith('정규 오더') || t.startsWith('추가 오더') || t.startsWith('오더')) return 'order';
  if (RE_HISTORY_SECTION.test(t)) return 'history';
  if (t.startsWith('Assessment') || t.startsWith('A]')) return 'assessment';
  if (t.startsWith('P]') || t.startsWith('Plan')) return 'plan';
  if (t === '소견' || t.startsWith('Progress note') || t.startsWith('경과')) return 'note';
  if (t.startsWith('검사명') || t === 'Lab' || t.startsWith('LAB')) return 'lab_table';
  if (t.startsWith('ROS') || t.startsWith('Review of Systems')) return 'ros';
  if (t.startsWith('Vital') || t === 'V/S') return 'vital';
  if (t.startsWith('MAR') || t.includes('투약기록')) return 'mar';
  if (t.startsWith('처방')) return 'medication';
  return null;
}

interface LineInfo {
  lineNo: number;
  startChar: number;
  endChar: number;
  docType: string;
  sectionKind: string;
  dept: string | null;
  eventDate: string | null;
  eventTime: string | null;
  startsDoc: boolean;
  startsSection: boolean;
  blank: boolean;
}

function splitLinesWithOffsets(raw: string): Array<{ text: string; start: number; end: number }> {
  const lines: Array<{ text: string; start: number; end: number }> = [];
  let pos = 0;
  while (pos < raw.length) {
    const nl = raw.indexOf('\n', pos);
    const end = nl < 0 ? raw.length : nl + 1;
    lines.push({ text: raw.slice(pos, end), start: pos, end });
    pos = end;
  }
  return lines;
}

function firstLineTitle(text: string, fallback: string): string {
  const first = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? fallback;
  return first.slice(0, 84);
}

export function segmentEmr(
  rawText: string,
  sourceId: string,
  caseId: string,
): { spans: EmrSpan[]; pageIndex: EmrPageIndexNode[]; docCount: number } {
  if (!rawText) return { spans: [], pageIndex: [], docCount: 0 };
  let docType = 'note';
  let sectionKind = 'other';
  let dept: string | null = null;
  let eventDate: string | null = null;
  let eventTime: string | null = null;
  let prevBlank = true;
  const lines: LineInfo[] = splitLinesWithOffsets(rawText).map((line, idx) => {
    const trimmed = line.text.replace(/[\r\n]+$/, '').trim();
    const startsBlock = idx === 0 || prevBlank;
    prevBlank = trimmed.length === 0;
    const docHeader = detectDocHeader(trimmed);
    const sectionHeader = detectSection(trimmed);
    const startsDoc = docHeader !== null;
    const startsSection = startsDoc || sectionHeader !== null;
    if (docHeader) {
      docType = docHeader;
      sectionKind = ['outpatient', 'inpatient', 'discharge'].includes(docHeader) ? 'header' : 'note';
    } else if (sectionHeader) {
      sectionKind = sectionHeader;
    }
    const deptMatch = trimmed.match(RE_DEPT);
    const hasDept = Boolean(deptMatch && deptMatch[1].trim());
    if (hasDept && deptMatch) dept = deptMatch[1].trim();
    const inHistorySection = sectionKind === 'history';
    const headerDate = extractHeaderDate(trimmed, startsDoc, hasDept, startsBlock, inHistorySection);
    if (headerDate) {
      const dateChanged = eventDate !== headerDate;
      eventDate = headerDate;
      const timeMatch = trimmed.match(RE_TIME);
      eventTime = timeMatch ? timeMatch[0] : (startsDoc || dateChanged ? null : eventTime);
    } else if (startsDoc) {
      const timeMatch = trimmed.match(RE_TIME);
      eventTime = timeMatch ? timeMatch[0] : null;
    } else if (!inHistorySection) {
      const clock = trimmed.match(RE_TIME);
      if (clock?.index === 0) eventTime = clock[0];
    }
    return {
      lineNo: idx + 1,
      startChar: line.start,
      endChar: line.end,
      docType,
      sectionKind,
      dept,
      eventDate,
      eventTime,
      startsDoc,
      startsSection,
      blank: trimmed.length === 0,
    };
  });
  const spans: EmrSpan[] = [];
  const docStarts: number[] = [];
  let blockStart = 0;
  let blockChars = 0;
  const flush = (startIdx: number, endIdx: number) => {
    if (startIdx > endIdx || startIdx >= lines.length) return;
    const first = lines[startIdx];
    const last = lines[endIdx];
    const seq = spans.length + 1;
    spans.push({
      spanId: `S${String(seq).padStart(4, '0')}`,
      sourceId,
      caseId,
      seq,
      parentId: null,
      nodeLevel: 0,
      docType: first.docType,
      eventDate: first.eventDate,
      eventTime: first.eventTime,
      dept: first.dept,
      sectionKind: first.sectionKind,
      charStart: first.startChar,
      charEnd: last.endChar,
      lineStart: first.lineNo,
      lineEnd: last.lineNo,
      rawExcerpt: rawText.slice(first.startChar, last.endChar),
      startsDoc: first.startsDoc,
    });
  };
  for (let i = 0; i < lines.length; i += 1) {
    const lineLen = lines[i].endChar - lines[i].startChar;
    const shouldSplit = i > blockStart && (
      lines[i].startsDoc || lines[i].startsSection || lines[i - 1].blank || blockChars + lineLen > 2000
    );
    if (shouldSplit) {
      flush(blockStart, i - 1);
      blockStart = i;
      blockChars = 0;
      if (lines[i].startsDoc) docStarts.push(spans.length);
    } else if (i === 0 && lines[i].startsDoc) {
      docStarts.push(0);
    }
    blockChars += lineLen;
  }
  flush(blockStart, lines.length - 1);
  if (docStarts.length === 0) docStarts.push(0);
  const uniqueDocStarts = [...new Set(docStarts)].sort((a, b) => a - b);
  const pageIndex: EmrPageIndexNode[] = [];
  uniqueDocStarts.forEach((docStart, docIdx) => {
    if (docStart >= spans.length) return;
    const docEnd = Math.min(uniqueDocStarts[docIdx + 1] ?? spans.length, spans.length);
    if (docEnd <= docStart) return;
    const docSpans = spans.slice(docStart, docEnd);
    const children: EmrPageIndexNode[] = [];
    let sectionStart = 0;
    while (sectionStart < docSpans.length) {
      const kind = docSpans[sectionStart].sectionKind;
      let sectionEnd = sectionStart + 1;
      while (sectionEnd < docSpans.length && docSpans[sectionEnd].sectionKind === kind) sectionEnd += 1;
      const slice = docSpans.slice(sectionStart, sectionEnd);
      const leaves = slice.map((span) => ({
        spanId: span.spanId,
        title: firstLineTitle(span.rawExcerpt, span.sectionKind),
        kind: span.sectionKind,
        charStart: span.charStart,
        charEnd: span.charEnd,
        children: [],
      }));
      children.push({
        spanId: slice[0].spanId,
        title: firstLineTitle(slice[0].rawExcerpt, kind),
        kind,
        charStart: slice[0].charStart,
        charEnd: slice[slice.length - 1].charEnd,
        children: leaves,
      });
      sectionStart = sectionEnd;
    }
    pageIndex.push({
      spanId: docSpans[0].spanId,
      title: firstLineTitle(docSpans[0].rawExcerpt, `문서 ${docIdx + 1}`),
      kind: docSpans[0].docType,
      charStart: docSpans[0].charStart,
      charEnd: docSpans[docSpans.length - 1].charEnd,
      children,
    });
  });
  return { spans, pageIndex, docCount: uniqueDocStarts.length };
}

export function concatEmrSpans(spans: readonly Pick<EmrSpan, 'rawExcerpt'>[]): string {
  return spans.map((span) => span.rawExcerpt).join('');
}

export function verifyLosslessSpans(rawText: string, spans: readonly EmrSpan[]): boolean {
  if (concatEmrSpans(spans) !== rawText) return false;
  let cursor = 0;
  for (const span of spans) {
    if (span.charStart !== cursor || span.charEnd <= span.charStart) return false;
    cursor = span.charEnd;
  }
  return cursor === rawText.length;
}
