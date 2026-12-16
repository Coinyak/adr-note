import type { AdrCase, AdrRow, ConcomRow, PolicyMode, ReportConfig, SuspectRow } from '../../types/adr';
import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { EmrIndexDocument, EmrPageIndexNode, EmrSpan, EmrSpanAnnotation, EmrSpanPool } from '../../types/emrIndex';
import { createBlankCase } from '../../data/seedCases';
import { deriveClinicalFacts } from '../../domain/temporalFacts';
import { evaluateFactsLocalFallback } from '../../domain/evalChecklist';
import {
  verifyFullTemporalGuard,
  verifyNumericFormulationGuard,
  verifySpanConTextGuard,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';

export interface StepAClinicalReasoning {
  onset?: string;
  dechallenge?: string;
  rechallenge?: string;
  alternatives?: string;
  mar?: string;
  limitations?: string;
  [key: string]: unknown;
}

export interface StepAPairLink {
  term: string;
  drug: string;
  who?: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
}

export interface StepAExtraction {
  patient?: Record<string, string>;
  adrRows: AdrRow[];
  suspectRows: SuspectRow[];
  concomRows: ConcomRow[];
  pairEvals?: StepAPairLink[];
  clinicalReasoning?: StepAClinicalReasoning;
  questions?: unknown[];
}

export interface PipelineRuleEval {
  who: string;
  kor?: string;
  naranjo?: string;
  ctcae?: string;
  emrBox?: string;
  dataSufficiency?: string;
}


export function extractJsonFromReply<T = Record<string, unknown>>(reply: string): T | null {
  const text = (reply || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json|adr-update)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], text].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      // 중괄호 균형 스캔으로 코드 펜스 누락 응답도 복구한다.
      const start = trimmed.indexOf('{');
      if (start < 0) continue;
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let i = start; i < trimmed.length; i += 1) {
        const ch = trimmed[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(trimmed.slice(start, i + 1)) as T;
            } catch {
              break;
            }
          }
        }
      }
    }
  }
  return null;
}

function asRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? value.filter((item): item is T => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];
}

/** V1 치명 오류가 확인된 표 행을 같은 키·근거 스팬 기준으로 제거한다. */
export function dropV1BlockedRows(
  rows: StepAExtraction,
  violations: readonly VerificationViolation[],
): StepAExtraction {
  const errors = violations.filter((item) => item.code === 'V1' && item.severity === 'error');
  if (errors.length === 0) return rows;
  type EvidenceRow = { evidenceSpans?: Array<{ spanId?: string; span_id?: string }>; term?: string; drug?: string };
  const blocks = (row: EvidenceRow, key: string) => errors.some((item) => item.rowKey === key && (
    !item.spanId
    || !row.evidenceSpans?.length
    || row.evidenceSpans.some((ref) => (ref.spanId ?? ref.span_id) === item.spanId)
  ));
  return {
    ...rows,
    adrRows: rows.adrRows.filter((row) => !blocks(row as EvidenceRow, String(row.term ?? '').trim())),
    suspectRows: rows.suspectRows.filter((row) => !blocks(row as EvidenceRow, String(row.drug ?? '').trim())),
    concomRows: rows.concomRows.filter((row) => !blocks(row as EvidenceRow, String(row.drug ?? '').trim())),
  };
}

export function normalizeStepAExtraction(parsed: Record<string, unknown> | null): StepAExtraction {
  const source = parsed ?? {};
  return {
    patient: source.patient && typeof source.patient === 'object' ? source.patient as Record<string, string> : undefined,
    adrRows: asRows<AdrRow>(source.adrRows),
    suspectRows: asRows<SuspectRow>(source.suspectRows),
    concomRows: asRows<ConcomRow>(source.concomRows),
    pairEvals: asRows<StepAPairLink>(source.pairEvals),
    clinicalReasoning: source.clinicalReasoning && typeof source.clinicalReasoning === 'object'
      ? source.clinicalReasoning as StepAClinicalReasoning
      : undefined,
    questions: Array.isArray(source.questions) ? source.questions : [],
  };
}

export function pageIndexPaths(nodes: readonly EmrPageIndexNode[]): string[] {
  const paths: string[] = [];
  for (const doc of nodes) {
    const docTitle = `${doc.spanId} ${doc.title}`.trim();
    if (doc.children.length === 0) paths.push(docTitle);
    for (const section of doc.children) {
      paths.push(`${docTitle} > ${section.title}`);
      for (const leaf of section.children.slice(0, 12)) {
        paths.push(`${docTitle} > ${section.title} > ${leaf.spanId} ${leaf.title}`);
      }
    }
  }
  return paths.slice(0, 80);
}

export function spansForExtraction(
  doc: EmrIndexDocument,
  spans: readonly EmrSpan[],
  annotations: readonly EmrSpanAnnotation[],
): { spans: EmrSpan[]; annotations: EmrSpanAnnotation[] } {
  const poolBySpan = new Map<string, EmrSpanPool>(doc.curation.map((item) => [item.spanId, item.pool]));
  const selected = spans.filter((span) => {
    const pool = poolBySpan.get(span.spanId) ?? 'active';
    return pool === 'active' || pool === 'flagged';
  });
  const chosen = selected.length > 0 ? selected : [...spans];
  const chosenIds = new Set(chosen.map((span) => span.spanId));
  return {
    spans: chosen,
    annotations: annotations.filter((item) => chosenIds.has(item.spanId)), // includes doc annotations
  };
}

export function verifyExtractionStage(
  rows: StepAExtraction,
  spans: readonly EmrSpan[],
  annotations: readonly EmrSpanAnnotation[],
  rawText: string,
): { results: VerificationResult[]; violations: VerificationViolation[] } {
  const adrRows = rows.adrRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['adrRows'];
  const suspectRows = rows.suspectRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['suspectRows'];
  const concomRows = rows.concomRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['concomRows'];
  const v1 = verifySpanConTextGuard({ adrRows, suspectRows, concomRows, spans, annotations });
  const v2 = verifyFullTemporalGuard({ adrRows, suspectRows, concomRows, rawText });
  const v3 = verifyNumericFormulationGuard({
    rawText,
    spans,
    adrRows,
    suspectRows,
    concomRows,
    outputText: JSON.stringify({ adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows }),
  });
  const results: VerificationResult[] = [v1, v2, v3];
  const violations = results.flatMap((result) => result.violations);
  return { results, violations };
}

export function buildFactsFromRows(
  rawEmr: string,
  rows: StepAExtraction,
  reportConfig: ReportConfig,
  policy: PolicyMode = 'clinical',
): {
  caseLike: AdrCase;
  facts: ClinicalFactsPayload;
  ruleEval: PipelineRuleEval;
} {
  const base = createBlankCase();
  const merged: AdrCase = {
    ...base,
    isBlank: false,
    rawEmr,
    detail: rawEmr,
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
  };
  const facts = deriveClinicalFacts(merged) ?? {
    temporalOk: null,
    temporalState: 'missing_unverifiable' as const,
    dechallengeImproved: null,
    priorExposureAdr: null,
    concomCanExplain: null,
    nonDrugExplain: null,
    labelStatus: 'unknown',
    rechallengeRecurred: null,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: false,
    delayedAfterStop: false,
    firstDoseIrr: false,
    ctcaeGrade: 0,
    saeHospitalization: false,
    saeMedicallyImportant: false,
  };
  const evaluated = evaluateFactsLocalFallback(facts, policy, merged);
  void reportConfig;
  return {
    caseLike: merged,
    facts,
    ruleEval: {
      who: evaluated.who,
      kor: evaluated.kor,
      naranjo: evaluated.naranjo,
      ctcae: evaluated.ctcae,
      emrBox: evaluated.emrBox,
      dataSufficiency: evaluated.dataSufficiency,
    },
  };
}

/**
 * 10× 초장문 EMR 분해 리뷰 파이프라인:
 * (Pass1 청크 Map) → Step A 추출·추론 → V1~V3 → Targeted Repair(최대 1회) →
 * Step B 공식 문헌·규칙 → Step C RuleCompiler 의견 합성 → V4~V6.
 * 8K 이하 사례는 청크 Map 없이 패스트패스로 실행한다.
 */
