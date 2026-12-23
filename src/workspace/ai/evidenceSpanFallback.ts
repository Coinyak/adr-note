import type {
  EmrIndexDocument,
  EmrSpan,
  EmrSpanAnnotation,
  EmrSpanEvidenceRef,
} from '../../types/emrIndex';
import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';

interface EvidenceRow {
  evidenceSpans?: EmrSpanEvidenceRef[];
  term?: string;
  drug?: string;
}

type RowKind = 'adr' | 'drug';

const TOKEN_SPLIT_RE = /[\s,;/()[\]{}+·]+/;
const KOREAN_PARTICLE_RE = /(?:에서|에게|으로|로|의|에|을|를|이|가|은|는|과|와|도|만)$/;
const NON_DISTINCTIVE_TOKEN_RE = /^(?:\d+(?:\.\d+)?(?:mg|mcg|g|ml|l|iu|%|정|주|캡슐)?|tab|cap|inj|syr|mg|mcg|ml|iu|er|sr|xr|정|주|주사|캡슐|시럽|연고|패치)$/i;
const STOP_TOKENS = new Set(['이상반응', '증상', '반응', '환자', '보고서', '정리']);
const ASCII_TOKEN_RE = /^[a-z0-9-]+$/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compact(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

function distinctiveTokens(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.normalize('NFKC').toLowerCase().split(TOKEN_SPLIT_RE)) {
    const base = raw.replace(/[^0-9a-z가-힣-]/g, '').replace(KOREAN_PARTICLE_RE, '');
    if (base.length < 2 || STOP_TOKENS.has(base) || NON_DISTINCTIVE_TOKEN_RE.test(base)) continue;
    out.push(base);
  }
  return Array.from(new Set(out));
}

const LINE_NEGATION_RE = /(?:없음|없다|없었|부인|배제|denies|denied|negative|\bno\b|r\/o)/i;

function usableSpan(
  annotation: EmrSpanAnnotation | undefined,
  kind: RowKind,
  rawExcerpt: string,
): boolean {
  if (!annotation) return false;
  if (kind === 'adr') {
    return annotation.polarity !== 'negated'
      && annotation.temporality !== 'historical'
      && annotation.temporality !== 'scheduled_future';
  }
  const active = annotation.adminStatus !== 'not_administered'
    && annotation.adminStatus !== 'held'
    && annotation.adminStatus !== 'ordered_only'
    && annotation.temporality !== 'scheduled_future';
  if (!active) return false;
  if (annotation.polarity !== 'negated') return true;
  // 한 스팬에 음성 ROS와 실제 약물 오더가 함께 묶인 경우 실제 약물 줄을 근거로 허용한다.
  return rawExcerpt.split(/\r?\n/).some((line) => line.trim().length > 0 && !LINE_NEGATION_RE.test(line));
}

function tokenMatches(excerpt: string, compactExcerpt: string, token: string): boolean {
  if (!ASCII_TOKEN_RE.test(token)) return compactExcerpt.includes(token);
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(token)}(?![a-z0-9])`);
  return pattern.test(excerpt);
}

function pickSpans(
  spans: readonly EmrSpan[],
  annotations: Map<string, EmrSpanAnnotation>,
  curation: Map<string, string>,
  text: string,
  kind: RowKind,
): EmrSpan[] {
  const tokens = distinctiveTokens(text);
  if (tokens.length === 0) return [];
  const scored: Array<{ span: EmrSpan; score: number; poolRank: number }> = [];
  for (const span of spans) {
    if (!span.rawExcerpt.trim()) continue;
    if (!usableSpan(annotations.get(span.spanId), kind, span.rawExcerpt)) continue;
    const excerpt = span.rawExcerpt.normalize('NFKC').toLowerCase();
    const haystack = compact(span.rawExcerpt);
    const matched = tokens.filter((token) => tokenMatches(excerpt, haystack, token)).length;
    if (matched === 0) continue;
    const pool = curation.get(span.spanId) ?? 'active';
    const poolRank = pool === 'active' ? 0 : pool === 'flagged' ? 1 : 2;
    scored.push({ span, score: matched / tokens.length + matched * 0.25, poolRank });
  }
  scored.sort((a, b) => b.score - a.score || a.poolRank - b.poolRank || a.span.seq - b.span.seq);
  const chosen: EmrSpan[] = [];
  const seen = new Set<string>();
  for (const item of scored) {
    const key = item.span.rawExcerpt.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push(item.span);
    if (chosen.length >= 2) break;
  }
  return chosen;
}

/** evidenceSpans가 비어 있는 표 행에 원문 스팬을 결정론적으로 연결하고, 구간 번호가 틀린 인용은 바로잡는다(패스트패스 리뷰 보완). */
export function attachFallbackEvidenceSpans(
  doc: Pick<EmrIndexDocument, 'spans' | 'annotations' | 'curation'> | null | undefined,
  rows: {
    adrRows?: readonly EvidenceRow[];
    suspectRows?: readonly EvidenceRow[];
    concomRows?: readonly EvidenceRow[];
  },
): void {
  if (!doc) return;
  const annotations = new Map(doc.annotations.map((item) => [item.spanId, item]));
  const curation = new Map(doc.curation.map((item) => [item.spanId, item.pool]));
  const fill = (list: readonly EvidenceRow[] | undefined, kind: RowKind, key: 'term' | 'drug') => {
    for (const row of list ?? []) {
      if (row.evidenceSpans && row.evidenceSpans.length > 0) {
        row.evidenceSpans = alignEvidenceRefs([row], doc.spans)[0].evidenceSpans;
        continue;
      }
      const text = String(row[key] ?? '').trim();
      if (!text) continue;
      const chosen = pickSpans(doc.spans, annotations, curation, text, kind);
      if (chosen.length === 0) continue;
      row.evidenceSpans = chosen.map((span) => ({
        spanId: span.spanId,
        quote: span.rawExcerpt.trim().slice(0, 80),
      }));
    }
  };
  fill(rows.adrRows, 'adr', 'term');
  fill(rows.suspectRows, 'drug', 'drug');
  fill(rows.concomRows, 'drug', 'drug');
}
