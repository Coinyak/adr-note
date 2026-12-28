import type { EmrSpan } from '../../types/emrIndex';
import { drugNameMatches } from '../../utils/drugNameMatch';
import { judgeMention, tagEmrSpan } from '../emrIndex/contextTagger';
import { administrationMarks, isOnlyMarkedNotGiven } from './administrationMarks';
import { deriveKnownDrugs } from './numericEvidence';
import type {
  AnnotationLike,
  RowWithSpans,
  SpanLike,
  SpanRefLike,
  VerificationResult,
  VerificationViolation,
} from './types';

export function spanIdOf(span: SpanLike): string {
  return String(span.spanId ?? span.span_id ?? '');
}

export function spanText(span: SpanLike): string {
  return String(span.rawExcerpt ?? span.raw_excerpt ?? '');
}

function annotationMap(annotations: readonly AnnotationLike[] = []): Map<string, AnnotationLike> {
  const map = new Map<string, AnnotationLike>();
  for (const annotation of annotations) {
    const id = String(annotation.spanId ?? annotation.span_id ?? '');
    if (id) map.set(id, annotation);
  }
  return map;
}

function refsOfRow(row: RowWithSpans): SpanRefLike[] {
  const refs: SpanRefLike[] = [];
  if (Array.isArray(row.evidenceSpans)) refs.push(...row.evidenceSpans);
  if (Array.isArray(row.spanRefs)) refs.push(...row.spanRefs);
  if (Array.isArray(row.spanIds)) refs.push(...row.spanIds.map((spanId) => ({ spanId })));
  if (typeof row.spanId === 'string') refs.push({ spanId: row.spanId });
  return refs.filter((ref) => typeof ref.spanId === 'string' || typeof ref.span_id === 'string');
}

export function refId(ref: SpanRefLike): string {
  return String(ref.spanId ?? ref.span_id ?? '');
}

export function rowLabel(row: RowWithSpans): string {
  return String(row.drug ?? row.term ?? '');
}

/** 행의 인용 스팬(spanId+quote) 정규화 시그니처. 행 제거 후 인덱스가 당겨져도 같은 행을 멱등 식별한다. */
export function rowSpanSignature(row: RowWithSpans): string {
  return refsOfRow(row)
    .map((ref) => `${refId(ref).trim()}\u0000${(ref.quote ?? '').trim()}`)
    .filter((entry) => entry !== '\u0000')
    .sort()
    .join('\u0001');
}

export interface SpanContextInput {
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  spans?: readonly SpanLike[];
  annotations?: readonly AnnotationLike[];
  /** AI에게 행마다 인용을 요구한 경로(긴 원문). 인용이 없는 행도 확인을 부탁한다. */
  citationsRequired?: boolean;
  spanRefs?: ReadonlyArray<SpanRefLike & { rowKind?: 'adr' | 'suspect' | 'concom'; rowKey?: string }>;
}

function normalizeSupportText(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

interface AdrGradeSpec {
  number: string;
  base: string;
}

/** 증상명에 붙은 등급 표기(Grade 3·G3·괄호형)를 증상 자체와 분리한다. */
function extractAdrGradeSpec(term: string): AdrGradeSpec | null {
  const normalized = normalizeSupportText(term);
  const match = normalized.match(/(^|[^a-z0-9])((?:grade|g)\s*([1-5])(?![0-9a-z])|([1-5])\s*등급)/i);
  if (!match) return null;
  const gradeStart = (match.index ?? 0) + match[1].length;
  const base = `${normalized.slice(0, gradeStart)} ${normalized.slice(gradeStart + match[2].length)}`
    .replace(/[(（]\s*[)）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { number: match[3] ?? match[4], base };
}

function baseTermSupported(base: string, haystack: string): boolean {
  if (!base) return true;
  if (haystack.includes(base)) return true;
  const tokens = base.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
}

function spanMentionsGrade(haystack: string, number: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])(?:grade|g)\\s*${number}(?![0-9a-z])|(?<![0-9])${number}\\s*등급`, 'i').test(haystack);
}

/** 이상반응 이름에 붙은 등급이 같은 증상을 말하는 인용 절에 실제로 적혀 있는지 본다. 등급이 없는 이름은 확인할 것이 없다. */
function gradeIsCited(term: string, texts: readonly string[]): boolean {
  const spec = extractAdrGradeSpec(term);
  return !spec || texts.some((text) => normalizeSupportText(text).split(/[.!?。\n;]+/).some((clause) => (
    baseTermSupported(spec.base, clause) && spanMentionsGrade(clause, spec.number))));
}

/** 인용이 들어 있는 줄. 인용이 없으면 문단 전체다. */
function citedLines(text: string, quote: string): string {
  if (!quote) return text;
  const start = text.indexOf(quote);
  const end = text.indexOf('\n', start + quote.length);
  return text.slice(text.lastIndexOf('\n', start) + 1, end < 0 ? undefined : end);
}

/** 등급과 괄호 병기를 뺀 이상반응 이름. */
const symptomOf = (term: string) => (extractAdrGradeSpec(term)?.base ?? term.toLowerCase()).replace(/[(（][^)）]*[)）]/g, ' ').trim();

/** 증상 이름이 나올 때마다 '발진 없음'처럼 부정이 바로 붙어 있는지 본다. 같은 문단의 '호흡곤란 없음'은 세지 않는다. */
function isDenied(term: string, text: string): boolean {
  const name = symptomOf(term);
  const lower = text.toLowerCase();
  let at = name ? lower.indexOf(name) : -1;
  if (at < 0) return false;
  for (; at >= 0; at = lower.indexOf(name, at + name.length)) {
    if (judgeMention(text, at, at + name.length) !== 'negated') return false;
  }
  return true;
}

const namesOf = (names: ReadonlySet<string>) => [...names].slice(0, 3).join(', ') + (names.size > 3 ? ` 외 ${names.size - 3}개` : '');

/**
 * V1. Span & ConText Guard: 인용을 원문에서 찾지 못해도 행을 지우거나 오류로 막지 않고 경고("인용 확인 필요")만 남긴다.
 * 투약 여부·부정·과거력은 단어로 추측한 것이라 확인할 이름만 안내 한 건으로 모은다.
 */
export function verifySpanConTextGuard(input: SpanContextInput): VerificationResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const hasSpanPool = Array.isArray(input.spans);
  const spans = new Map<string, SpanLike>();
  for (const span of input.spans ?? []) {
    const id = spanIdOf(span);
    if (id) spans.set(id, span);
  }
  const annotations = annotationMap(input.annotations);
  const sourceText = (input.spans ?? []).map(spanText).join('\n');
  const unsure = { administration: new Set<string>(), occurrence: new Set<string>(), grade: new Set<string>(), uncited: new Set<string>() };

  const checkRefs = (kind: 'adr' | 'suspect' | 'concom', row: RowWithSpans, refs: SpanRefLike[], rowIndex: number) => {
    const rowKey = kind === 'adr' ? String(row.term ?? '') : String(row.drug ?? '');
    if (!rowKey.trim()) return;
    if (refs.length === 0) {
      // 짧은 원문의 리뷰는 인용을 요구하지 않는다. 미투여 표시만 있는 약은 인용이 없어도 알린다.
      if (kind !== 'adr' && isOnlyMarkedNotGiven(administrationMarks(sourceText, rowKey))) unsure.administration.add(rowKey);
      if (input.citationsRequired) unsure.uncited.add(rowKey);
      warnings.push(`${rowKey}: 원문 스팬 근거가 연결되지 않았습니다.`);
      return;
    }
    const cited: Array<{ text: string; lines: string; tag: AnnotationLike | undefined }> = [];
    const missing: VerificationViolation[] = [];
    // 문구를 하나라도 적은 행에서는 번호만 적은 인용을 근거로 세지 않는다.
    const quoted = refs.filter((ref) => (ref.quote ?? '').trim());
    const activeRefs = quoted.length > 0 ? quoted : refs;
    const citedSpanIds = Array.from(new Set(activeRefs.map((ref) => refId(ref).trim()).filter(Boolean))).sort();
    const rowSignature = rowSpanSignature(row);
    for (const ref of activeRefs) {
      const spanId = refId(ref);
      if (!spanId) continue;
      const span = spans.get(spanId);
      const text = span ? spanText(span) : '';
      const quote = (ref.quote ?? '').trim();
      const details = { kind, rowIndex, rowKey, quote, citedSpanIds, ...(rowSignature ? { rowSignature } : {}) };
      if (hasSpanPool && !span) {
        missing.push({ code: 'V1', severity: 'warning', message: `인용 확인 필요: 인용한 원문 스팬 ${spanId}이(가) 인덱스에 존재하지 않습니다.`, rowKey, spanId, details });
      } else if (span && !text.includes(quote)) {
        missing.push({
          code: 'V1', severity: 'warning', message: `인용 확인 필요: ${rowKey}의 인용 근거가 스팬 ${spanId} 원문과 일치하지 않습니다.`, rowKey, spanId, details,
        });
      } else {
        const lines = citedLines(text, quote);
        // 문단이 인용한 줄뿐이면 이미 그 줄을 분류한 결과다.
        cited.push({ text, lines, tag: !span || lines.trim() === text.trim() ? annotations.get(spanId) : tagEmrSpan({ ...(span as EmrSpan), rawExcerpt: lines }) });
      }
    }
    if (cited.length === 0) {
      violations.push(...missing);
      return;
    }
    // 다른 약이나 증상의 기록을 함께 인용했으면 이 이름이 적힌 줄만 보고 판단한다.
    const name = kind === 'adr' ? symptomOf(rowKey) : deriveKnownDrugs([row])[0] ?? rowKey;
    const own = cited.filter(({ lines }) => (kind === 'adr' ? lines.toLowerCase().includes(name) : drugNameMatches(lines, name)));
    const basis = own.length > 0 ? own : cited;
    if (kind !== 'adr') {
      const statuses = basis.map(({ tag }) => (tag?.temporality === 'scheduled_future' ? 'scheduled_future' : tag?.adminStatus ?? tag?.admin_status ?? ''));
      const marks = administrationMarks(sourceText, rowKey, basis.map(({ lines }) => lines));
      // 처방 줄만 인용한 것은 쓰지 않았다는 근거가 아니다. 미투여 표시가 있거나 보류·거부·예정 기록만 인용했을 때 묻는다.
      const refused = statuses.every((status) => ['held', 'ordered_only', 'not_administered', 'scheduled_future'].includes(status))
        && statuses.some((status) => status !== 'ordered_only');
      if (isOnlyMarkedNotGiven(marks) || (refused && !marks.has('Y'))) unsure.administration.add(rowKey);
      return;
    }
    if (basis.every(({ lines, tag }) => tag?.temporality === 'historical' || isDenied(rowKey, lines))) unsure.occurrence.add(rowKey);
    if (hasSpanPool && !gradeIsCited(rowKey, cited.map(({ text }) => text))) unsure.grade.add(rowKey);
  };

  (input.adrRows ?? []).forEach((row, idx) => checkRefs('adr', row, refsOfRow(row), idx));
  (input.suspectRows ?? []).forEach((row, idx) => checkRefs('suspect', row, refsOfRow(row), idx));
  (input.concomRows ?? []).forEach((row, idx) => checkRefs('concom', row, refsOfRow(row), idx));
  for (const ref of input.spanRefs ?? []) {
    const spanId = refId(ref);
    if (hasSpanPool && spanId && !spans.has(spanId)) {
      violations.push({
        code: 'V1',
        severity: 'warning',
        message: `인용 확인 필요: 인용한 원문 스팬 ${spanId}을(를) 찾을 수 없습니다.`,
        rowKey: ref.rowKey,
        spanId,
        details: {
          ...(ref.rowKind ? { kind: ref.rowKind } : {}),
          ...(ref.rowKey ? { rowKey: ref.rowKey } : {}),
          ...(ref.quote ? { quote: ref.quote } : {}),
        },
      });
    }
  }
  const asks = [['투약 여부', unsure.administration], ['발생 여부', unsure.occurrence], ['등급 근거', unsure.grade], ['AI가 근거를 적지 않음', unsure.uncited]] as const;
  if (asks.some(([, names]) => names.size > 0)) {
    violations.push({
      code: 'V1',
      severity: 'warning',
      message: ['원문을 확인해 주세요.', ...asks.filter(([, names]) => names.size > 0).map(([label, names]) => `${label}: ${namesOf(names)}.`)].join(' '),
      details: { reason: 'context_unconfirmed', ...Object.fromEntries(Object.entries(unsure).map(([name, names]) => [name, [...names]])) },
    });
  }
  return { code: 'V1', ok: violations.every((item) => item.severity !== 'error'), violations, warnings };
}
