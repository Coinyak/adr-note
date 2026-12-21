import { drugNameMatches } from '../../utils/drugNameMatch';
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

export function annotationMap(annotations: readonly AnnotationLike[] = []): Map<string, AnnotationLike> {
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

export interface SpanContextInput {
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  spans?: readonly SpanLike[];
  annotations?: readonly AnnotationLike[];
  spanRefs?: ReadonlyArray<SpanRefLike & { rowKind?: 'adr' | 'suspect' | 'concom'; rowKey?: string }>;
}

function normalizeSupportText(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * 인용 스팬이 현재 이상반응 행의 대상 증상을 실제로 언급하는지 확인한다.
 * 일부 공통 단어(수식어·일반 서술어·등급 숫자)만으로는 근거가 되지 않도록
 * 전체 표현 또는 괄호 수식어를 뺀 모든 내용 토큰이 스팬에 있어야 한다.
 */
function refSupportsAdrTerm(term: string, ref: SpanRefLike, spanTextValue: string): boolean {
  const normalized = normalizeSupportText(term);
  if (!normalized) return true;
  const haystack = normalizeSupportText(`${ref.quote ?? ''} ${spanTextValue}`);
  if (haystack.includes(normalized)) return true;
  const core = normalizeSupportText(term.replace(/[(（][^)）]*[)）]/g, ' '));
  if (!core) return false;
  if (haystack.includes(core)) return true;
  const tokens = core.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
}

function stripDrugSupportNoise(value: string): string {
  return normalizeSupportText(
    value
      .replace(/[(（][^)）]*[)）]/g, ' ')
      .replace(/\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|μg|g|ml|l|iu|%|units?)/gi, ' ')
      .replace(/\b(?:tab|tabs|cap|caps|inj|iv|po|sc|im|er|sr|xr|cr|dr|la|forte|semi)\b/gi, ' ')
      .replace(/(?:정|주사|주|캡슐|시럽|연고|패치|서방정?)(?=\s|$)/g, ' '),
  );
}

/** 약물 행의 현재 인용이 대상 약물명을 실제로 뒷받침하는지 확인한다. */
function refSupportsDrugTerm(drug: string, ref: SpanRefLike, spanTextValue: string): boolean {
  const normalized = normalizeSupportText(drug);
  if (!normalized) return true;
  const rawHaystack = normalizeSupportText(`${ref.quote ?? ''} ${spanTextValue}`);
  // 기존 약물명 매칭(drugNameMatches)을 재사용해 '합성약 A'가 '합성약 AB'를 근거로 삼지 않게 한다.
  if (drugNameMatches(rawHaystack, normalized)) return true;
  const bareHaystack = stripDrugSupportNoise(rawHaystack);
  const core = stripDrugSupportNoise(drug);
  if (!bareHaystack) return false;
  if (core && drugNameMatches(bareHaystack, core)) return true;
  return false;
}

interface RefClassification {
  ref: SpanRefLike;
  spanId: string;
  inactiveLabel: string;
  polarity?: string;
  temporality?: string;
  adminStatus?: string;
  spanTextValue: string;
}

/** V1. Span & ConText Guard: 인용 스팬 실존·부정/과거력/미투약/예정 오추출을 차단한다. */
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

  const checkRefs = (kind: 'adr' | 'suspect' | 'concom', row: RowWithSpans, refs: SpanRefLike[]) => {
    const rowKey = kind === 'adr' ? String(row.term ?? '') : String(row.drug ?? '');
    if (refs.length === 0) {
      warnings.push(`${rowKey}: 원문 스팬 근거가 연결되지 않았습니다.`);
      return;
    }
    const active: RefClassification[] = [];
    const inactive: RefClassification[] = [];
    for (const ref of refs) {
      const spanId = refId(ref);
      if (!spanId) continue;
      const span = spans.get(spanId);
      if (hasSpanPool && !span) {
        violations.push({
          code: 'V1',
          severity: 'error',
          message: `인용한 원문 스팬 ${spanId}이(가) 인덱스에 존재하지 않습니다.`,
          rowKey,
          spanId,
        });
        continue;
      }
      const text = span ? spanText(span) : '';
      const refQuote = (ref.quote ?? '').trim();
      if (span && refQuote && !text.includes(refQuote)) {
        violations.push({
          code: 'V1',
          severity: 'error',
          message: `${rowKey}의 인용 근거가 스팬 ${spanId} 원문과 일치하지 않습니다.`,
          rowKey,
          spanId,
          details: { quote: refQuote },
        });
        continue;
      }
      const annotation = annotations.get(spanId);
      const polarity = annotation?.polarity ?? '';
      const temporality = annotation?.temporality ?? '';
      const admin = String(annotation?.adminStatus ?? annotation?.admin_status ?? '');
      const adrInactive = kind === 'adr' && (polarity === 'negated' || temporality === 'historical');
      const drugInactive = (kind === 'suspect' || kind === 'concom')
        && (admin === 'not_administered' || admin === 'held' || admin === 'scheduled_future'
          || admin === 'ordered_only' || temporality === 'scheduled_future');
      const entry: RefClassification = {
        ref,
        spanId,
        inactiveLabel: adrInactive
          ? [polarity === 'negated' ? '부정' : '', temporality === 'historical' ? '과거력' : ''].filter(Boolean).join('·')
          : drugInactive
            ? `미투약·예정(${admin || temporality})`
            : '',
        polarity,
        temporality,
        adminStatus: admin,
        spanTextValue: text,
      };
      if (entry.inactiveLabel) inactive.push(entry);
      else active.push(entry);
    }
    if (active.length === 0 && inactive.length === 0) return;

    // 과거력·부정·미투약/예정 스팬이 섞였을 때만 현재 사건·약물명을 뒷받침하는 현재 스팬만 근거로 인정한다.
    const supporting = inactive.length > 0
      ? active.filter((item) => (kind === 'adr'
        ? refSupportsAdrTerm(rowKey, item.ref, item.spanTextValue)
        : refSupportsDrugTerm(rowKey, item.ref, item.spanTextValue)))
      : active;
    const unrelated = active.filter((item) => !supporting.includes(item));
    if (supporting.length > 0) {
      if (inactive.length > 0) {
        const auxIds = Array.from(new Set(inactive.map((item) => item.spanId)));
        const labels = Array.from(new Set(inactive.map((item) => item.inactiveLabel)));
        warnings.push(`${rowKey}: ${labels.join('·')} 스팬 ${auxIds.join(', ')}은(는) 현재 사건의 보조 인용으로 분리했습니다.`);
      }
      return;
    }

    const inactiveIds = Array.from(new Set(inactive.map((item) => item.spanId)));
    const unrelatedIds = Array.from(new Set(unrelated.map((item) => item.spanId)));
    if (inactive.length > 0) {
      const hasNegated = inactive.some((item) => item.polarity === 'negated');
      const hasHistorical = inactive.some((item) => item.temporality === 'historical');
      const hasDrugInactive = kind !== 'adr';
      const unrelatedNote = unrelatedIds.length > 0
        ? ` 무관한 현재 스팬(${unrelatedIds.join(', ')})은 근거로 인정하지 않습니다.`
        : '';
      const message = kind === 'adr'
        ? `이상반응 '${rowKey}'이(가) ${hasNegated ? '부정' : ''}${hasNegated && hasHistorical ? '·' : ''}${hasHistorical ? '과거력' : ''} 스팬 ${inactiveIds.join(', ')}만 인용해 활성 이상반응으로 승격할 수 없습니다.${unrelatedNote}`
        : `'${rowKey}'이(가) 실제 투약이 확인되지 않은 스팬 ${inactiveIds.join(', ')}(${Array.from(new Set(inactive.map((item) => item.inactiveLabel))).join('·')})을 실제 투약으로 승격했습니다.${unrelatedNote}`;
      violations.push({
        code: 'V1',
        severity: 'error',
        message,
        rowKey,
        spanId: inactiveIds[0],
        details: {
          reason: unrelatedIds.length > 0 ? 'mixed_without_support' : 'inactive_only',
          polarity: inactive[0].polarity,
          temporality: inactive[0].temporality,
          adminStatus: hasDrugInactive ? (inactive[0].adminStatus || inactive[0].temporality) : inactive[0].adminStatus,
          inactiveSpanIds: inactiveIds,
          unrelatedSpanIds: unrelatedIds,
        },
      });
      return;
    }
  };

  for (const row of input.adrRows ?? []) checkRefs('adr', row, refsOfRow(row));
  for (const row of input.suspectRows ?? []) checkRefs('suspect', row, refsOfRow(row));
  for (const row of input.concomRows ?? []) checkRefs('concom', row, refsOfRow(row));
  for (const ref of input.spanRefs ?? []) {
    const spanId = refId(ref);
    if (hasSpanPool && spanId && !spans.has(spanId)) {
      violations.push({
        code: 'V1',
        severity: 'error',
        message: `인용한 원문 스팬 ${spanId}을(를) 찾을 수 없습니다.`,
        rowKey: ref.rowKey,
        spanId,
      });
    }
  }
  return { code: 'V1', ok: violations.length === 0, violations, warnings };
}

export function verifyV1SpanConText(input: SpanContextInput): VerificationResult {
  return verifySpanConTextGuard(input);
}
