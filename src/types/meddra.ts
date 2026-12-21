export type MeddraTermRole =
  | 'general'
  | 'diagnosis'
  | 'history'
  | 'indication'
  | 'suspect_indication'
  | 'concom_indication'
  | 'adverse_reaction';

export type MeddraRowStatus = 'confirmed' | 'candidate' | 'unmatched' | 'needs-check';

export type MeddraDecision = 'lookup' | 'context' | 'exclude' | 'defer';

/** One visible LLT table row. The original column is always the exact input/evidence phrase. */
export interface MeddraLltRow {
  id: string;
  original: string;
  /** Legacy mapping without stored evidence; displayed as '원문 확인 필요'. */
  originalMissing?: boolean;
  /** 8-digit LLT code validated against the local dictionary or an existing table field. */
  code?: string;
  /** Official Korean LLT spelling from the local dictionary, when registered. */
  koName?: string;
  /** Official English LLT spelling from the local dictionary, when registered. */
  enName?: string;
  ptCode?: string;
  ptTerm?: string;
  status: MeddraRowStatus;
  role: MeddraTermRole;
  targetDrug?: string;
  sourceLabel?: string;
  note?: string;
  /** Candidates that share the same input/evidence, role and target drug form one choice group. */
  groupKey?: string;
}

export interface MeddraChatTable {
  title?: string;
  footer?: string;
  notes?: string[];
  rows: MeddraLltRow[];
}

/** One LLM-interpreted concept returned for a chat request or review evidence. */
export interface MeddraInterpretationItem {
  spanId?: string;
  quote?: string;
  role?: string;
  targetDrug?: string;
  decision?: string;
  queries?: string[];
  note?: string;
}

export interface MeddraInterpretationResponse {
  items: MeddraInterpretationItem[];
  notes: string[];
  /** True when the model answered with at least one item; false means an explicit empty response. */
  explicitEmpty: boolean;
}

export interface MeddraSourceSegment {
  id: string;
  quote: string;
  sourceLabel: string;
}

export interface MeddraResolvedAlternative {
  code: string;
  koName?: string;
  enName?: string;
  ptCode?: string;
  ptTerm?: string;
}

/** Review evidence extraction stored on the case and re-filtered against current sources on render. */
export interface MeddraReviewExtractionTerm {
  original: string;
  role: MeddraTermRole;
  decision: MeddraDecision;
  targetDrug?: string;
  sourceLabel?: string;
  sourceId?: string;
  sourceContext?: string;
  queries?: string[];
  note?: string;
  code?: string;
  koName?: string;
  enName?: string;
  ptCode?: string;
  ptTerm?: string;
  status?: MeddraRowStatus;
  alternatives?: MeddraResolvedAlternative[];
}
