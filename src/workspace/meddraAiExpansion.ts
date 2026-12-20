import type { MeddraStatus } from '../services/tauri/meddra';
import type { BilingualMeddraHit } from './meddraTypes';

export interface MeddraAiExpansionConcept {
  label: string;
  queries: string[];
}

export interface MeddraAiExpansionSuggestion {
  input: string;
  concepts: MeddraAiExpansionConcept[];
}

export type MeddraAiExpander = (
  items: { input: string; candidates: BilingualMeddraHit[] }[],
  status: MeddraStatus,
  signal?: AbortSignal,
) => Promise<MeddraAiExpansionSuggestion[] | null>;

/**
 * Builds a concise system/user prompt instructing the LLM to translate EMR shorthand or
 * multi-concept clinical problem lines into official MedDRA LLT/PT search keywords without
 * guessing numeric MedDRA codes or invoking web search tools.
 */
export function buildMeddraAiExpansionPrompt(
  items: { input: string; candidates: BilingualMeddraHit[] }[],
  status: MeddraStatus,
): { systemPrompt: string; userPrompt: string } {
  const loadedLanguages =
    status.koCount > 0 && status.enCount === 0
      ? `현재 로컬 DB에는 한국어 MedDRA만 ${status.koCount.toLocaleString()}건 임포트되어 있고 영문 MedDRA는 0건입니다. 따라서 queries는 반드시 공식 한국어 MedDRA LLT/PT 표준 용어를 최우선으로 제시하세요(예: 연하 곤란, 성대 마비, 신경근병증, 원발성 중추신경계 림프종, 뇌염, 요추 추간판 변성 등).`
      : status.koCount === 0 && status.enCount > 0
        ? `현재 로컬 DB에는 영문 MedDRA만 ${status.enCount.toLocaleString()}건 임포트되어 있습니다. queries는 공식 영문 MedDRA LLT/PT 표준 용어를 최우선으로 제시하세요.`
        : `현재 로컬 DB에는 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 모두 임포트되어 있습니다. queries에 한국어와 영문 공식 MedDRA LLT/PT 검색어를 함께 제시하세요.`;

  const systemPrompt = [
    '당신은 임상 EMR 진단명·약어·문제 목록을 로컬 공식 MedDRA DB 검색용 표준 LLT/PT 키워드로 변환하는 도우미입니다.',
    loadedLanguages,
    '규칙:',
    '1. 8자리 숫자 MedDRA 코드는 절대 직접 생성하거나 추측하지 마세요.',
    '2. 웹 검색이나 외부 도구 호출, 보고서 작성 없이 입력 항목만 임상적으로 해석하세요.',
    '3. 한 줄에 쉼표나 슬래시로 여러 질환·소견이 묶여 있으면 개념(concepts)별로 분리하세요.',
    '4. R/O, Rt/Lt, 본원/OS/OL, f/u loss 같은 병원 경과·방향 표기는 제거하고 핵심 의학 개념만 queries에 1~4개 넣으세요.',
    '5. 입력이 약물 목적·보호 표현처럼 정확한 LLT가 없을 가능성이 크면(예: "위장 보호") 원문을 그대로 반복하지 말고 가장 관련 있는 상위/인접 공식 MedDRA LLT·PT 검색어(예: 위장관 장애, 소화불량, 위염 등) 2~4개를 queries에 함께 제시하세요.',
    '6. 아래 JSON 스키마만 단독으로 출력하세요.',
    '{"items":[{"input":"원문 항목","concepts":[{"label":"임상 개념명","queries":["공식 MedDRA LLT 검색어1","검색어2"]}]}]}',
  ].join('\n');

  const lines = items.map((item, idx) => {
    const candNote =
      item.candidates.length > 0
        ? ` (참고 유사후보: ${item.candidates.map((c) => `${c.primaryTerm}`).join(', ')})`
        : '';
    return `${idx + 1}. ${item.input}${candNote}`;
  });
  const userPrompt = ['다음 미일치 EMR 항목들의 공식 MedDRA DB 검색 키워드를 JSON으로 반환해 주세요.', ...lines].join(
    '\n',
  );
  return { systemPrompt, userPrompt };
}

export function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let idx = 0; idx < text.length; idx += 1) {
    const ch = text[idx];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) start = idx;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          results.push(text.slice(start, idx + 1));
          start = -1;
        }
      }
    }
  }
  return results;
}

function normalizeExpansionQueries(rawQueries: unknown): string[] {
  if (!Array.isArray(rawQueries)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawQueries) {
    if (typeof raw !== 'string') continue;
    const clean = raw.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (clean.length < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Parses Stage-2 LLM term expansion output from fenced JSON or balanced JSON blocks.
 */
export function parseMeddraAiExpansion(raw: string): MeddraAiExpansionSuggestion[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidates: string[] = [];
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  candidates.push(...extractBalancedJsonObjects(trimmed));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { items?: unknown };
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) continue;
      const items: MeddraAiExpansionSuggestion[] = [];
      for (const rawItem of parsed.items) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const record = rawItem as Record<string, unknown>;
        const input = typeof record.input === 'string' ? record.input.trim() : '';
        if (!input) continue;
        const concepts: MeddraAiExpansionConcept[] = [];
        if (Array.isArray(record.concepts)) {
          for (const rawConcept of record.concepts) {
            if (!rawConcept || typeof rawConcept !== 'object') continue;
            const cRec = rawConcept as Record<string, unknown>;
            const queries = normalizeExpansionQueries(cRec.queries);
            if (queries.length === 0) continue;
            const label =
              typeof cRec.label === 'string' && cRec.label.trim() ? cRec.label.trim() : queries[0];
            concepts.push({ label, queries });
            if (concepts.length >= 4) break;
          }
        } else {
          const flatQueries = normalizeExpansionQueries(record.queries);
          if (flatQueries.length > 0) {
            concepts.push({ label: input, queries: flatQueries });
          }
        }
        if (concepts.length > 0) {
          items.push({ input, concepts });
        }
      }
      if (items.length > 0) return items;
    } catch {
      /* malformed JSON candidate */
    }
  }
  return null;
}
