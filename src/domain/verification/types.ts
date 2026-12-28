import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem } from '../../types/adr';

export type VerifierCode = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6';

export interface VerificationViolation {
  code: VerifierCode;
  severity: 'error' | 'warning';
  message: string;
  rowKey?: string;
  spanId?: string;
  pairKey?: string;
  sentence?: string;
  details?: Record<string, unknown>;
}

export interface VerificationResult {
  code: VerifierCode;
  ok: boolean;
  violations: VerificationViolation[];
  warnings: string[];
}

export interface SpanRefLike {
  spanId?: string;
  span_id?: string;
  quote?: string;
}

export interface SpanLike {
  spanId?: string;
  span_id?: string;
  rawExcerpt?: string;
  raw_excerpt?: string;
  charStart?: number;
  charEnd?: number;
  char_start?: number;
  char_end?: number;
  eventDate?: string | null;
  docType?: string;
  sectionKind?: string;
}

export interface AnnotationLike {
  spanId?: string;
  span_id?: string;
  polarity?: string;
  temporality?: string;
  adminStatus?: string;
  admin_status?: string;
  experiencer?: string;
  riskSignals?: string[];
}

export interface RowWithSpans {
  drug?: string;
  term?: string;
  meddra?: string;
  meddraCode?: string;
  evidenceSpans?: SpanRefLike[];
  spanIds?: string[];
  spanId?: string;
  spanRefs?: SpanRefLike[];
  startDate?: string;
  endDate?: string;
  timeNote?: string;
  startTime?: string;
  outcome?: string;
  sae?: string;
}

export interface Tier1AuditInput {
  facts: ClinicalFactsPayload;
  /** AI 판정의 오류 차단에만 쓰는 표·답변·잠금 기준 사실. 생략 시 facts를 사용한다. */
  authoritativeFacts?: ClinicalFactsPayload;
  /** 단일 쌍 AI가 직접 제출한 한국형 원문항(자기모순 오류·수리 판정 전용). */
  aiKorItems?: readonly CausalityChecklistItem[];
  lockedKorItems?: readonly CausalityChecklistItem[];
  alternativeCauseAnswered?: boolean;
  /** AI 등급의 소유 쌍. 하나로 특정될 때만 준다. */
  pairKey?: string;
  /** 표의 재투여 칸과 AI의 재투여 문항. 여기에 재발이 있으면 '재발 미확인 Certain'으로 보지 않는다. */
  suspectRows?: readonly { drug?: unknown; rechallenge?: unknown }[];
  aiPairs?: readonly { drug?: string; korItems?: readonly CausalityChecklistItem[]; naranjoItems?: readonly CausalityChecklistItem[] }[];
  ruleWho?: string;
  aiWho?: string;
  ruleEval?: { who: string };
  aiEval?: { who: string };
  opinion?: string;
  policy?: 'clinical' | 'strict';
}

export type Tier1AuditResult = VerificationResult;

export interface ParityConflict {
  pairKey: string;
  term: string;
  drug: string;
  field: 'outcome';
  found: string;
  expected: string;
  sentence: string;
}

export interface ParityInput {
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  opinion?: string;
  detail?: string;
}

export interface ParityResult extends VerificationResult {
  conflicts: ParityConflict[];
}

export interface CitationBadge {
  id: string;
  kind: 'pmid' | 'doi';
  status: '확인됨' | '불일치' | '확인 불가' | '미존재';
  label: string;
}

export interface LiteratureAuditInput {
  opinion?: string;
  detail?: string;
  evidence?: ReadonlyArray<{ status?: string; quote?: string; url?: string; sourceLabel?: string; source_label?: string; drug?: string }>;
  /** 사용자가 직접 제공한 참고자료(공식 검증 완료 근거와 분리해 관리). */
  userRefs?: ReadonlyArray<{ name?: string; role?: string; summary?: string }>;
  citationAudits?: ReadonlyArray<{ raw: string; status: string; reason?: string }>;
  adrRows?: ReadonlyArray<{ term?: string; meddra?: string }>;
  suspectRows?: ReadonlyArray<{ drug?: string; meddraCode?: string }>;
  concomRows?: ReadonlyArray<{ drug?: string; meddraCode?: string }>;
  meddraDictionary?: MeddraDictionarySnapshot;
}

export interface LiteratureAuditResult extends VerificationResult {
  badges: CitationBadge[];
}

export interface MeddraDictionaryEntryLike {
  code: string;
  term?: string;
  currency?: string;
}

export interface MeddraDictionarySnapshot {
  loaded: boolean;
  entries: readonly MeddraDictionaryEntryLike[];
  failedCodes?: readonly string[];
}

export interface CrossVerificationInput {
  caseData?: AdrCase;
  facts?: ClinicalFactsPayload;
  authoritativeFacts?: ClinicalFactsPayload;
  aiKorItems?: readonly CausalityChecklistItem[];
  aiPairs?: Tier1AuditInput['aiPairs'];
  pairKey?: string;
  lockedKorItems?: readonly CausalityChecklistItem[];
  alternativeCauseAnswered?: boolean;
  spans?: readonly SpanLike[];
  annotations?: readonly AnnotationLike[];
  opinion?: string;
  detail?: string;
  evidence?: LiteratureAuditInput['evidence'];
  userRefs?: LiteratureAuditInput['userRefs'];
  externalEvidenceTexts?: readonly string[];
  meddraDictionary?: MeddraDictionarySnapshot;
  ruleEval?: { who: string };
  aiEval?: { who: string };
  policy?: 'clinical' | 'strict';
  parsedRows?: {
    adrRows?: readonly RowWithSpans[];
    suspectRows?: readonly RowWithSpans[];
    concomRows?: readonly RowWithSpans[];
  };
}

export interface CrossVerificationOutput {
  ok: boolean;
  results: VerificationResult[];
  violations: VerificationViolation[];
  isolatedRowKeys: string[];
  questions: EditQuestionItem[];
  badges: CitationBadge[];
}
