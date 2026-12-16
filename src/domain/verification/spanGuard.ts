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
      const refQuote = (ref.quote ?? '').trim();
      if (span && refQuote && !spanText(span).includes(refQuote)) {
        violations.push({
          code: 'V1',
          severity: 'error',
          message: `${rowKey}의 인용 근거가 스팬 ${spanId} 원문과 일치하지 않습니다.`,
          rowKey,
          spanId,
          details: { quote: refQuote },
        });
      }
      const annotation = annotations.get(spanId);
      if (!annotation) continue;
      const polarity = annotation.polarity ?? '';
      const temporality = annotation.temporality ?? '';
      const admin = String(annotation.adminStatus ?? annotation.admin_status ?? '');
      if (kind === 'adr' && (polarity === 'negated' || temporality === 'historical')) {
        violations.push({
          code: 'V1',
          severity: 'error',
          message: `이상반응 '${rowKey}'이(가) ${polarity === 'negated' ? '부정' : '과거력'} 스팬 ${spanId}만 인용해 활성 이상반응으로 승격할 수 없습니다.`,
          rowKey,
          spanId,
          details: { polarity, temporality },
        });
      }
      if (
        (kind === 'suspect' || kind === 'concom') &&
        (admin === 'not_administered' || admin === 'held' || admin === 'scheduled_future'
          || admin === 'ordered_only' || temporality === 'scheduled_future')
      ) {
        violations.push({
          code: 'V1',
          severity: 'error',
          message: `'${rowKey}'이(가) 실제 투약이 확인되지 않은 스팬 ${spanId}(${admin || temporality})을 실제 투약으로 승격했습니다.`,
          rowKey,
          spanId,
          details: { adminStatus: admin, temporality },
        });
      }
    }
    if (refs.length === 0) warnings.push(`${rowKey}: 원문 스팬 근거가 연결되지 않았습니다.`);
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
