import type { EmrSpan } from '../../types/emrIndex';
import { drugNameMatches } from '../../utils/drugNameMatch';
import { tagEmrSpan } from '../emrIndex/contextTagger';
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
interface AdrGradeSpec {
  text: string;
  number: string;
  base: string;
}

/** 증상명에 붙은 등급 표기(Grade 3·G3·괄호형)를 증상 자체와 분리한다. */
function extractAdrGradeSpec(term: string): AdrGradeSpec | null {
  const normalized = normalizeSupportText(term);
  const match = normalized.match(/(^|[^a-z0-9])((?:grade|g)\s*([1-5])(?![0-9a-z])|([1-5])\s*등급)/i);
  if (!match) return null;
  const gradeText = match[2].trim();
  const gradeStart = (match.index ?? 0) + match[1].length;
  const base = `${normalized.slice(0, gradeStart)} ${normalized.slice(gradeStart + match[2].length)}`
    .replace(/[(（]\s*[)）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { text: gradeText, number: match[3] ?? match[4], base };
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

function adrTermSupportDetail(
  term: string,
  ref: SpanRefLike,
  spanTextValue: string,
): { supported: boolean; gradeUnconfirmed: boolean; gradeText?: string } {
  const normalized = normalizeSupportText(term);
  if (!normalized) return { supported: true, gradeUnconfirmed: false };
  const haystack = normalizeSupportText(`${ref.quote ?? ''} ${spanTextValue}`);
  const gradeSpec = extractAdrGradeSpec(term);
  if (gradeSpec) {
    const clauses = haystack.split(/[.!?。\n;]+/).map((item) => item.trim()).filter(Boolean);
    const symptomSupported = clauses.some((clause) => baseTermSupported(gradeSpec.base, clause));
    if (!symptomSupported) return { supported: false, gradeUnconfirmed: false };
    const gradeSupported = clauses.some((clause) =>
      baseTermSupported(gradeSpec.base, clause) && spanMentionsGrade(clause, gradeSpec.number));
    if (!gradeSupported) {
      return { supported: false, gradeUnconfirmed: true, gradeText: gradeSpec.text };
    }
    return { supported: true, gradeUnconfirmed: false };
  }
  if (haystack.includes(normalized)) return { supported: true, gradeUnconfirmed: false };
  const core = normalizeSupportText(term.replace(/[(（][^)）]*[)）]/g, ' '));
  if (!core) return { supported: false, gradeUnconfirmed: false };
  if (haystack.includes(core)) return { supported: true, gradeUnconfirmed: false };
  const tokens = core.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return {
    supported: tokens.length > 0 && tokens.every((token) => haystack.includes(token)),
    gradeUnconfirmed: false,
  };
}


const KOREAN_PARTICLE_AFTER = '(?:은|는|이|가|을|를|에|에게|께|로|으로|와|과|도|만|의|부터|까지|보다|처럼|하고|이나|나)?';

function stripDrugSupportNoise(value: string): string {
  return normalizeSupportText(
    value
      .replace(/[(（][^)）]*[)）]/g, ' ')
      .replace(/\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|μg|g|ml|l|iu|%|units?)/gi, ' ')
      .replace(/\b(?:tab|tabs|cap|caps|inj|iv|po|sc|im|er|sr|xr|cr|dr|la|forte|semi)\b/gi, ' ')
      .replace(new RegExp(`(?:서방정?|세미정?|정제|필름코팅정|주사|주|캡슐|시럽|연고|패치|정)(?=${KOREAN_PARTICLE_AFTER}(?:\\s|$|[.,;:!?()/]))`, 'g'), ' '),
  );
}

function extractStrengthValues(value: string): string[] {
  const matches = value.match(/\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|μg|g|ml|l|iu|%|units?)/gi) ?? [];
  return Array.from(new Set(matches.map((item) => item
    .replace(/\s+/g, '')
    .replace(/(?:ug|µg|μg)/i, 'mcg')
    .toLowerCase())));
}

function extractFormulationMarkers(value: string): Set<string> {
  const out = new Set<string>();
  const pattern = /서방정?|세미정?|주니어|정제|필름코팅정|캡슐|시럽|연고|패치|주사|\b(?:er|sr|xr|cr|dr|la|forte)\b|정(?=(?:은|는|이|가|을|를|로|으로|에|\s|\d|$|[.,;:!?()/]))/gi;
  for (const match of value.matchAll(pattern)) {
    const token = match[0].toLowerCase();
    if (token.startsWith('서방') || /^(?:er|sr|xr|cr)$/.test(token)) out.add('서방');
    else if (token.startsWith('세미')) out.add('세미');
    else out.add(token);
  }
  return out;
}

/** 약물 행의 현재 인용이 대상 약물명·함량·제형을 같은 약물 언급 안에서 뒷받침하는지 확인한다. */
function refSupportsDrugTerm(drug: string, ref: SpanRefLike, spanTextValue: string): boolean {
  const normalized = normalizeSupportText(drug);
  if (!normalized) return true;
  const rawHaystack = normalizeSupportText(`${ref.quote ?? ''} ${spanTextValue}`);
  const strengths = extractStrengthValues(normalized);
  const formulations = extractFormulationMarkers(normalized);
  const core = stripDrugSupportNoise(drug);
  const clauses = rawHaystack
    .split(/[,;.!?。\n]|\s+(?:및|과|와|그리고|또는)\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    const bareClause = stripDrugSupportNoise(clause);
    const nameMatches = drugNameMatches(clause, normalized)
      || (core ? drugNameMatches(bareClause, core) || drugNameMatches(clause, core) : false);
    if (!nameMatches) continue;
    if (strengths.length > 0) {
      const clauseStrengths = extractStrengthValues(clause);
      if (!strengths.every((item) => clauseStrengths.includes(item))) continue;
    }
    if (formulations.size > 0) {
      const clauseFormulations = extractFormulationMarkers(clause);
      if (!Array.from(formulations).every((item) => clauseFormulations.has(item))) continue;
    }
    return true;
  }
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

/** 투약 상태를 문단이 아니라 인용한 줄로 분류한다. 같은 문단의 다른 약에 적힌 hold를 이 약의 기록으로 보지 않는다. */
function drugStatusOf(span: SpanLike | undefined, quote: string, annotation: AnnotationLike | undefined): AnnotationLike | undefined {
  if (!span || !quote) return annotation;
  const text = spanText(span);
  const start = text.indexOf(quote);
  const end = text.indexOf('\n', start + quote.length);
  const lines = text.slice(text.lastIndexOf('\n', start) + 1, end < 0 ? undefined : end);
  // 문단이 인용한 줄뿐이면 이미 그 줄을 분류한 결과다.
  return lines.trim() === text.trim() ? annotation : tagEmrSpan({ ...(span as EmrSpan), rawExcerpt: lines });
}

const namesOf = (names: readonly string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}개` : ''}`;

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
  const heldDrugs = new Set<string>();
  const orderedDrugs = new Set<string>();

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
      const annotation = kind === 'adr' ? annotations.get(spanId) : drugStatusOf(span, refQuote, annotations.get(spanId));
      const polarity = annotation?.polarity ?? '';
      const temporality = annotation?.temporality ?? '';
      const admin = String(annotation?.adminStatus ?? annotation?.admin_status ?? '');
      const adrInactive = kind === 'adr' && (polarity === 'negated' || temporality === 'historical');
      const drugInactive = (kind === 'suspect' || kind === 'concom')
        && (admin === 'not_administered' || admin === 'scheduled_future' || temporality === 'scheduled_future');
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
    // 처방만 있거나 보류로 적힌 약은 실제로 썼는지 앱이 정할 수 없다. 보류는 쓰다가 멈췄다는 뜻일 때가 많다. 지우지 않고 알린다.
    if (kind !== 'adr' && active.length > 0 && active.every((item) => item.adminStatus === 'held' || item.adminStatus === 'ordered_only')) {
      (active.some((item) => item.adminStatus === 'held') ? heldDrugs : orderedDrugs).add(rowKey);
    }

    const gradeSpec = kind === 'adr' ? extractAdrGradeSpec(rowKey) : null;
    const supportDetails = active.map((item) => (kind === 'adr'
      ? adrTermSupportDetail(rowKey, item.ref, item.spanTextValue)
      : { supported: refSupportsDrugTerm(rowKey, item.ref, item.spanTextValue), gradeUnconfirmed: false }));
    // 과거력·부정·미투약/예정 스팬이 섞였거나 등급 표기가 있는 행은 현재 사건·약물·등급 근거를 뒷받침하는 현재 스팬만 인정한다.
    const supporting = inactive.length > 0 || gradeSpec
      ? active.filter((_, index) => supportDetails[index].supported)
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

    const gradeUnconfirmedItems = gradeSpec
      ? active.filter((_, index) => supportDetails[index].gradeUnconfirmed)
      : [];
    const gradeUnconfirmedIds = Array.from(new Set(gradeUnconfirmedItems.map((item) => item.spanId)));
    const gradeNote = gradeSpec && gradeUnconfirmedIds.length > 0
      ? ` 현재 인용 ${gradeUnconfirmedIds.join(', ')}에서 증상은 확인되지만 등급(${gradeSpec.text}) 근거가 없어 과거 등급을 승격하지 않고 보류합니다.`
      : '';
    if (gradeNote) {
      warnings.push(`${rowKey}: 현재 인용 ${gradeUnconfirmedIds.join(', ')}에서 증상은 확인되지만 등급(${gradeSpec?.text}) 근거가 없어 보류했습니다.`);
    }
    const inactiveIds = Array.from(new Set(inactive.map((item) => item.spanId)));
    const unrelatedIds = Array.from(new Set(unrelated.map((item) => item.spanId)));
    if (gradeSpec && inactive.length === 0 && active.length > 0) {
      const unconfirmed = gradeUnconfirmedIds.length > 0;
      violations.push({
        code: 'V1',
        severity: 'error',
        message: unconfirmed
          ? `이상반응 '${rowKey}'의 현재 인용 ${gradeUnconfirmedIds.join(', ')}에서 증상은 확인되지만 등급(${gradeSpec.text}) 근거가 없어 등급을 확정하지 않고 보류합니다.`
          : `이상반응 '${rowKey}'의 등급(${gradeSpec.text})을 포함한 현재 인용 ${Array.from(new Set(active.map((item) => item.spanId))).join(', ')}에서 뒷받침 근거를 확인할 수 없습니다.`,
        rowKey,
        spanId: (unconfirmed ? gradeUnconfirmedIds : unrelatedIds)[0],
        details: unconfirmed
          ? {
              reason: 'grade_unconfirmed',
              missingGrade: gradeSpec.text,
              symptomSpanIds: gradeUnconfirmedIds,
              unrelatedSpanIds: unrelatedIds,
            }
          : { reason: 'mixed_without_support', inactiveSpanIds: [], unrelatedSpanIds: unrelatedIds, missingGrade: gradeSpec.text },
      });
      return;
    }
    if (inactive.length > 0) {
      const hasNegated = inactive.some((item) => item.polarity === 'negated');
      const hasHistorical = inactive.some((item) => item.temporality === 'historical');
      const hasDrugInactive = kind !== 'adr';
      const unrelatedNote = unrelatedIds.length > 0
        ? ` 무관한 현재 스팬(${unrelatedIds.join(', ')})은 근거로 인정하지 않습니다.`
        : '';
      const message = kind === 'adr'
        ? `이상반응 '${rowKey}'이(가) ${hasNegated ? '부정' : ''}${hasNegated && hasHistorical ? '·' : ''}${hasHistorical ? '과거력' : ''} 스팬 ${inactiveIds.join(', ')}만 인용해 활성 이상반응으로 승격할 수 없습니다.${unrelatedNote}${gradeNote}`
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
          ...(gradeSpec ? { missingGrade: gradeSpec.text } : {}),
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
  if (heldDrugs.size + orderedDrugs.size > 0) {
    violations.push({
      code: 'V1',
      severity: 'warning',
      message: ['투약 기록을 확인해 주세요.',
        heldDrugs.size > 0 ? `보류로 적힌 약: ${namesOf([...heldDrugs])}.` : '',
        orderedDrugs.size > 0 ? `처방만 인용된 약: ${namesOf([...orderedDrugs])}.` : '',
      ].filter(Boolean).join(' '),
      details: { reason: 'administration_unconfirmed', held: [...heldDrugs], ordered: [...orderedDrugs] },
    });
  }
  return { code: 'V1', ok: violations.every((item) => item.severity !== 'error'), violations, warnings };
}

export function verifyV1SpanConText(input: SpanContextInput): VerificationResult {
  return verifySpanConTextGuard(input);
}
