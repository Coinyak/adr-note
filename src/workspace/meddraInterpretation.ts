import type { MeddraStatus } from '../services/tauri/meddra';
import type {
  MeddraDecision,
  MeddraInterpretationItem,
  MeddraInterpretationResponse,
  MeddraSourceSegment,
  MeddraTermRole,
} from '../types/meddra';
import { meddraQuoteInSource, stripMeddraCodeTokens } from '../domain/meddraTable';
import {
  meddraInterpretationBlockReason,
  meddraPartialQuoteIssue,
  meddraTextMentionsDrug,
} from '../domain/meddraEvidence';
import {
  buildMeddraSourceSegments,
  type MeddraSourceInput,
} from '../domain/meddraSources';
import { extractBalancedJsonObjects } from './meddraAiExpansion';

export { buildMeddraSourceSegments };
export type { MeddraSourceInput };

export function buildMeddraLoadedLanguagesText(status: MeddraStatus): string {
  if (status.koCount > 0 && status.enCount === 0) {
    return `현재 로컬 DB에는 한국어 MedDRA만 ${status.koCount.toLocaleString()}건 임포트되어 있고 영문 MedDRA는 0건입니다. queries는 공식 한국어 MedDRA LLT 표준 용어로 제시하세요.`;
  }
  if (status.koCount === 0 && status.enCount > 0) {
    return `현재 로컬 DB에는 영문 MedDRA만 ${status.enCount.toLocaleString()}건 임포트되어 있습니다. queries는 공식 영문 MedDRA LLT 표준 용어로 제시하세요.`;
  }
  return `현재 로컬 DB에는 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 모두 임포트되어 있습니다. queries에 한국어와 영문 공식 MedDRA LLT 검색어를 함께 제시하세요.`;
}

export function buildMeddraInterpretationPrompt(args: {
  requestText: string;
  segments: readonly MeddraSourceSegment[];
  status: MeddraStatus;
  extraContext?: readonly string[];
  scope?: 'chat' | 'review';
}): { systemPrompt: string; userPrompt: string } {
  const scopeLabel = args.scope === 'review' ? '리뷰 근거(본문·원시 EMR·검사기록)' : '채팅 입력';
  const systemPrompt = [
    `당신은 ADR Note에서 ${scopeLabel}을 읽고 로컬 MedDRA DB 검색 대상을 해석하는 임상 문맥 도우미입니다.`,
    buildMeddraLoadedLanguagesText(args.status),
    '규칙:',
    '1. 사용자의 전체 입력과 요청을 함께 읽고 줄 순서와 문맥을 판단하세요. 섹션 제목·머리글·목록 번호·요청 문구는 진단 개념이 아닙니다.',
    '2. 임상 개념마다 원문 구간 ID(spanId)와 그 구간 안의 실제 인용(quote)을 반환하세요. quote는 제공된 [원문 구간] 문자열에 실제로 들어 있는 부분을 그대로 복사해야 하며, 철자·약어·정도·좌우·부정·의증 등 의미를 바꾸는 표현을 보존하세요. 요약·번역·정규화한 검색어로 quote를 바꾸지 마세요.',
    '3. 정도·수식어 등 다른 말을 꾸미는 표현은 대상 개념과의 관계를 판단해 같은 항목의 quote에 포함하거나 context/exclude로 표시하고 독립된 조회 대상으로 만들지 마세요.',
    '4. 검사명·검사 결과(음성/양성 등)는 검사 맥락으로 해석해 별도의 감염이나 질환 진단을 만들지 마세요. 사용자가 검사 자체를 물은 경우에만 notes에 짧게 설명하세요.',
    '5. 부정·가족력·의증·R/O·불확실한 언급은 확정 진단이나 현재 이상반응으로 승격하지 말고 decision을 defer(관련 검색어가 있으면 queries 포함) 또는 context/exclude로 표시하세요.',
    '6. 한 줄에 여러 개념이 있으면 개념별 항목으로 나누고 같은 spanId와 quote를 공유할 수 있습니다. 한 개념이 여러 구간에 걸치면 핵심 근거 구간 하나를 spanId/quote로 쓰고 나머지는 note에 적으세요.',
    '7. decision: lookup(명확한 조회 대상), defer(확인 필요·불확실·의증·부정 문맥), context(문맥 설명용, 표에 표시하지 않음), exclude(헤더·요청·무관 항목).',
    '8. queries에는 로컬 DB 언어에 맞는 공식 MedDRA LLT 검색어를 1~4개 넣으세요. 8자리 숫자 MedDRA 코드는 절대 쓰지 마세요. 약물 이름만 보고 투여목적을 추정하지 말고, 투여목적이 원문에 명시된 경우에만 targetDrug와 함께 표시하세요.',
    '9. 아래 JSON 객체 하나만 반환하세요. 부가 설명이나 마크다운 코드펜스 밖의 문장을 쓰지 마세요.',
    '{"items":[{"spanId":"S0001","quote":"원문 그대로의 인용","role":"diagnosis|history|indication|adverse_reaction|context","decision":"lookup|defer|context|exclude","queries":["공식 LLT 검색어"],"targetDrug":"","note":""}],"notes":[]}',
  ].join('\n');
  const segmentBlock = args.segments.map((segment) => `[${segment.id}] ${segment.quote}`).join('\n');
  const userPrompt = [
    ...(args.extraContext?.length ? ['[추가 로컬 조회 결과]', ...args.extraContext, ''] : []),
    '[사용자 입력 원문]',
    args.requestText,
    '',
    '[원문 구간 — 대괄호는 spanId]',
    segmentBlock || '(내용 없음)',
    '',
    '위 원문 구간 ID와 실제 인용을 사용해 JSON으로만 답하세요.',
  ].join('\n');
  return { systemPrompt, userPrompt };
}

function readString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function parseInterpretationItems(raw: unknown): MeddraInterpretationItem[] {
  if (!Array.isArray(raw)) return [];
  const items: MeddraInterpretationItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const rawQueries = Array.isArray(rec.queries)
      ? rec.queries
      : typeof rec.queries === 'string'
        ? [rec.queries]
        : [];
    const queries = rawQueries.filter((value): value is string => typeof value === 'string');
    items.push({
      spanId: readString(rec, ['spanId', 'span_id', 'segmentId', 'sourceId']),
      quote: readString(rec, ['quote', 'evidenceQuote', 'text']),
      role: readString(rec, ['role']),
      targetDrug: readString(rec, ['targetDrug', 'drug']),
      decision: readString(rec, ['decision', 'status']),
      queries,
      note: readString(rec, ['note', 'reason']),
    });
  }
  return items;
}

/** Parses the contextual interpretation JSON. Returns null for missing/unparseable replies. */
export function parseMeddraInterpretation(raw: string): MeddraInterpretationResponse | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  const candidates: string[] = [];
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  candidates.push(...extractBalancedJsonObjects(trimmed));
  if (!candidates.includes(trimmed) && trimmed.startsWith('{')) candidates.push(trimmed);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const hasItems = Array.isArray(parsed.items);
      const rawNotes = Array.isArray(parsed.notes)
        ? parsed.notes
        : typeof parsed.notes === 'string'
          ? [parsed.notes]
          : [];
      const notes = rawNotes.filter((value): value is string => typeof value === 'string');
      if (!hasItems && notes.length === 0) continue;
      const items = parseInterpretationItems(parsed.items);
      return { items, notes, explicitEmpty: true };
    } catch {
      /* malformed candidate */
    }
  }
  return null;
}

export function sanitizeMeddraModelNote(value: string | undefined, maxLength = 400): string {
  const clean = stripMeddraCodeTokens(value ?? '').replace(/[`*_#]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLength ? `${clean.slice(0, maxLength).trim()}…` : clean;
}

export function normalizeInterpretQueries(rawQueries: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawQueries ?? []) {
    const clean = stripMeddraCodeTokens(raw);
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 5) break;
  }
  return out;
}

export function mapInterpretRole(rawRole: string | undefined): MeddraTermRole {
  const role = (rawRole ?? '').trim().toLowerCase();
  if (/^(diagnosis|진단|진단명)/.test(role)) return 'diagnosis';
  if (/^(history|past|과거력|병력)/.test(role)) return 'history';
  if (/^(adverse|adr|이상반응|symptom|증상)/.test(role)) return 'adverse_reaction';
  if (/^(indication|투여목적|적응증|purpose)/.test(role)) return 'indication';
  return 'general';
}

function mapDecision(rawDecision: string | undefined): MeddraDecision {
  const decision = (rawDecision ?? '').trim().toLowerCase();
  if (decision === 'lookup' || decision === 'context' || decision === 'exclude' || decision === 'defer') {
    return decision;
  }
  return 'defer';
}

export interface ValidatedMeddraConcept {
  spanId: string;
  quote: string;
  sourceLabel: string;
  role: MeddraTermRole;
  decision: MeddraDecision;
  targetDrug?: string;
  queries: string[];
  note?: string;
  partialQuote?: boolean;
}

export interface ValidatedMeddraInterpretation {
  concepts: ValidatedMeddraConcept[];
  notes: string[];
  /** Segments referenced by an item whose quote/ID failed validation. */
  rejectedSegments: MeddraSourceSegment[];
  rejectedCount: number;
}

function appendUniqueNote(current: string | undefined, addition: string | undefined): string | undefined {
  const parts = [current, addition].flatMap((entry) => (entry ? entry.split(' / ') : [])).map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 ? Array.from(new Set(parts)).join(' / ') : undefined;
}

/**
 * Validates every model item against the exact segment ID and its literal text. Items are
 * never re-attached by array position or guesswork.
 */
export function validateMeddraInterpretation(
  response: MeddraInterpretationResponse,
  segments: readonly MeddraSourceSegment[],
  options: { drugNames?: readonly string[] } = {},
): ValidatedMeddraInterpretation {
  const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
  const concepts: ValidatedMeddraConcept[] = [];
  const rejectedSegments: MeddraSourceSegment[] = [];
  const seenConcepts = new Set<string>();
  let rejectedCount = 0;
  for (const item of response.items) {
    const spanId = (item.spanId ?? '').trim();
    const segment = spanId ? segmentById.get(spanId) : undefined;
    const quote = (item.quote ?? '').replace(/\r\n?/g, '\n').trim();
    if (!segment || !meddraQuoteInSource(segment.quote, quote)) {
      rejectedCount += 1;
      if (segment && !rejectedSegments.some((entry) => entry.id === segment.id)) {
        rejectedSegments.push(segment);
      }
      continue;
    }
    const partialIssue = meddraPartialQuoteIssue(segment.quote, quote);
    const originalQuote = partialIssue ? partialIssue.expanded : quote;
    let decision = mapDecision(item.decision);
    const role = mapInterpretRole(item.role);
    const queries = normalizeInterpretQueries(item.queries);
    let targetDrug = stripMeddraCodeTokens(item.targetDrug ?? '') || undefined;
    let note = sanitizeMeddraModelNote(item.note) || undefined;
    if (partialIssue) {
      if (decision === 'lookup') decision = 'defer';
      if (decision === 'defer') note = appendUniqueNote(note, partialIssue.reason);
    }
    if (role === 'indication' && targetDrug && !meddraTextMentionsDrug(segment.quote, targetDrug, options.drugNames ?? [])) {
      targetDrug = undefined;
      if (decision === 'lookup') decision = 'defer';
      if (decision === 'defer') note = appendUniqueNote(note, '대상 약물 근거 확인 필요');
    }
    const blockedReason = meddraInterpretationBlockReason(originalQuote, queries);
    if (blockedReason && decision === 'lookup') {
      decision = 'defer';
      note = appendUniqueNote(note, blockedReason);
    }
    const key = [spanId, originalQuote, decision, role, targetDrug ?? '', queries.join('|')].join('\u241f');
    if (seenConcepts.has(key)) continue;
    seenConcepts.add(key);
    concepts.push({
      spanId,
      quote: originalQuote,
      sourceLabel: segment.sourceLabel,
      role,
      decision,
      ...(targetDrug ? { targetDrug } : {}),
      queries,
      ...(note ? { note } : {}),
      ...(partialIssue ? { partialQuote: true } : {}),
    });
  }
  const notes = response.notes.map((note) => sanitizeMeddraModelNote(note)).filter(Boolean).slice(0, 3);
  return { concepts, notes, rejectedSegments, rejectedCount };
}
