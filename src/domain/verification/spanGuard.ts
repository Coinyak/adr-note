import { tagClauseContext } from '../emrIndex/contextTagger';
import { evidenceDrugToken } from '../treatmentEvidence';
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

function normalizedText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function compactText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function refBindsToRow(kind: 'adr' | 'suspect' | 'concom', rowKey: string, text: string): boolean {
  const compactRow = compactText(rowKey);
  if (compactRow.length < 2) return true;
  const compactBody = compactText(text);
  if (compactBody.includes(compactRow)) return true;
  if (kind === 'adr') return false;
  const drugKey = evidenceDrugToken(rowKey);
  return Boolean(drugKey && compactBody.includes(drugKey));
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
  return refs.filter((ref) => typeof ref.spanId === 'string' || typeof ref.span_id === 'string' || typeof ref.quote === 'string');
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
  sourceText?: string;
  spanRefs?: ReadonlyArray<SpanRefLike & { rowKind?: 'adr' | 'suspect' | 'concom'; rowKey?: string }>;
}

/** V1. Span & ConText Guard: 인용 스팬·구절 실존과 인용된 절 문맥의 부정/과거력/미투약/예정 오추출을 차단한다. */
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
  const sourceText = normalizedText(input.sourceText);

  const checkRefs = (kind: 'adr' | 'suspect' | 'concom', row: RowWithSpans, refs: SpanRefLike[]) => {
    const rowKey = kind === 'adr' ? String(row.term ?? '') : String(row.drug ?? '');
    if (refs.length === 0) {
      warnings.push(`${rowKey}: 원문 스팬 근거가 연결되지 않았습니다.`);
      return;
    }
    const refViolations: VerificationViolation[] = [];
    let usableRefs = 0;
    let usableBoundRefs = 0;
    const evaluateContext = (
      spanId: string,
      refQuote: string,
      polarity: string,
      temporality: string,
      admin: string,
    ): boolean => {
      const target = spanId ? `스팬 ${spanId}` : '인용 구절';
      let excluded = false;
      if (kind === 'adr' && (polarity === 'negated' || temporality === 'historical')) {
        excluded = true;
        refViolations.push({
          code: 'V1',
          severity: 'error',
          message: `이상반응 '${rowKey}'이(가) ${polarity === 'negated' ? '부정' : '과거력'} ${target}만 인용해 활성 이상반응으로 승격할 수 없습니다.`,
          rowKey,
          ...(spanId ? { spanId } : {}),
          details: { polarity, temporality, rowKind: kind, ...(refQuote ? { quote: refQuote } : {}) },
        });
      }
      if (
        (kind === 'suspect' || kind === 'concom') &&
        (admin === 'not_administered' || admin === 'held' || admin === 'scheduled_future'
          || admin === 'ordered_only' || temporality === 'scheduled_future')
      ) {
        excluded = true;
        refViolations.push({
          code: 'V1',
          severity: 'error',
          message: `'${rowKey}'이(가) 실제 투약이 확인되지 않은 ${target}(${admin || temporality})을 실제 투약으로 승격했습니다.`,
          rowKey,
          ...(spanId ? { spanId } : {}),
          details: { adminStatus: admin, temporality, rowKind: kind, ...(refQuote ? { quote: refQuote } : {}) },
        });
      }
      return excluded;
    };
    for (const ref of refs) {
      const spanId = refId(ref);
      const refQuote = (ref.quote ?? '').trim();
      if (!spanId) {
        if (!refQuote) continue;
        if (sourceText && !sourceText.includes(normalizedText(refQuote))) {
          refViolations.push({
            code: 'V1',
            severity: 'error',
            message: `${rowKey}의 인용 근거가 원문과 일치하지 않습니다.`,
            rowKey,
            details: { rowKind: kind, quote: refQuote },
          });
          continue;
        }
        const scoped = tagClauseContext({ rawExcerpt: refQuote }, refQuote);
        if (!evaluateContext('', refQuote, scoped.polarity, scoped.temporality, scoped.adminStatus)) {
          usableRefs += 1;
          if (refBindsToRow(kind, rowKey, refQuote)) usableBoundRefs += 1;
        }
        continue;
      }
      const span = spans.get(spanId);
      if (hasSpanPool && !span) {
        refViolations.push({
          code: 'V1',
          severity: 'error',
          message: `인용한 원문 스팬 ${spanId}이(가) 인덱스에 존재하지 않습니다.`,
          rowKey,
          spanId,
          details: { rowKind: kind },
        });
        continue;
      }
      if (span && refQuote && !normalizedText(spanText(span)).includes(normalizedText(refQuote))) {
        refViolations.push({
          code: 'V1',
          severity: 'error',
          message: `${rowKey}의 인용 근거가 스팬 ${spanId} 원문과 일치하지 않습니다.`,
          rowKey,
          spanId,
          details: { rowKind: kind, quote: refQuote },
        });
        continue;
      }
      const annotation = annotations.get(spanId);
      if (!annotation) {
        usableRefs += 1;
        if (refBindsToRow(kind, rowKey, refQuote || (span ? spanText(span) : ''))) usableBoundRefs += 1;
        continue;
      }
      let polarity = annotation.polarity ?? '';
      let temporality = annotation.temporality ?? '';
      let admin = String(annotation.adminStatus ?? annotation.admin_status ?? '');
      if (span && refQuote) {
        const scoped = tagClauseContext({
          rawExcerpt: spanText(span),
          sectionKind: span.sectionKind ?? span.section_kind,
          docType: span.docType ?? span.doc_type,
        }, refQuote);
        polarity = scoped.polarity;
        temporality = scoped.temporality;
        admin = scoped.adminStatus;
      }
      if (!evaluateContext(spanId, refQuote, polarity, temporality, admin)) {
        usableRefs += 1;
        if (refBindsToRow(kind, rowKey, refQuote || (span ? spanText(span) : ''))) usableBoundRefs += 1;
      }
    }
    if (refViolations.length === 0) return;
    if (usableRefs === 0 || usableBoundRefs === 0) {
      violations.push(...refViolations);
      return;
    }
    // 다른 유효한 근거가 함께 인용된 행은 삭제하지 않고 문맥 확인 경고만 남긴다.
    violations.push(...refViolations.map((item) => ({
      ...item,
      severity: 'warning' as const,
      message: `${item.message} (다른 유효 근거와 함께 인용되어 행은 유지합니다)`,
      details: { ...item.details, mixedEvidence: true },
    })));
    warnings.push(`${rowKey}: 일부 인용 근거의 문맥 확인이 필요하지만 유효한 근거가 함께 있어 행을 유지했습니다.`);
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
  return { code: 'V1', ok: violations.every((item) => item.severity !== 'error'), violations, warnings };
}

export function verifyV1SpanConText(input: SpanContextInput): VerificationResult {
  return verifySpanConTextGuard(input);
}
