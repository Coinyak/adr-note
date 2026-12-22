export type EmrSpanPool = 'active' | 'flagged' | 'folded';
export type EmrPolarity = 'affirmed' | 'negated' | 'uncertain' | 'conditional';
/** 사건·조치 언급 하나의 판정. ambiguous는 값을 지우거나 확정하지 않고 확인 표시로 남긴다. */
export type ContextVerdict = 'confirmed' | 'negated' | 'ambiguous';
export type EmrTemporality = 'current' | 'historical' | 'scheduled_future' | 'unknown';
export type EmrAdminStatus =
  | 'administered'
  | 'not_administered'
  | 'held'
  | 'ordered_only'
  | 'switched'
  | 'discontinued'
  | 'unknown';
export type EmrRiskSignal =
  | 'other_dept_rx'
  | 'allergy_hx'
  | 'abnormal_lab'
  | 'abnormal_vital'
  | 'sae_cue'
  | 'mar_conflict';
export type EmrExperiencer = 'patient' | 'family' | 'other';

export interface EmrSpanEvidenceRef {
  spanId: string;
  quote?: string;
  pool?: EmrSpanPool;
  start?: number;
  end?: number;
}

export interface EmrEntity {
  kind: 'drug' | 'lab' | 'vital' | 'symptom' | 'date' | 'department' | 'procedure' | 'other';
  text: string;
  value?: string;
  normalized?: string;
}

export interface EmrSpan {
  spanId: string;
  sourceId: string;
  caseId: string;
  seq: number;
  parentId?: string | null;
  nodeLevel: number;
  docType: string;
  eventDate?: string | null;
  eventTime?: string | null;
  dept?: string | null;
  sectionKind: string;
  charStart: number;
  charEnd: number;
  lineStart: number;
  lineEnd: number;
  rawExcerpt: string;
  /** 새 문서 머리글로 시작하는 스팬인지 여부. 재로딩 후 PageIndex 복원에 쓴다. */
  startsDoc?: boolean;
}

export interface EmrSpanAnnotation {
  sourceId: string;
  spanId: string;
  polarity: EmrPolarity;
  temporality: EmrTemporality;
  adminStatus: EmrAdminStatus;
  experiencer: EmrExperiencer;
  entities: EmrEntity[];
  riskSignals: EmrRiskSignal[];
}

export interface EmrPageIndexNode {
  spanId: string;
  title: string;
  kind: string;
  charStart: number;
  charEnd: number;
  children: EmrPageIndexNode[];
}

export interface EmrCurationState {
  caseId: string;
  sourceId: string;
  spanId: string;
  pool: EmrSpanPool;
  reasonCode: string;
  reasonLabel: string;
  promotedBy: 'auto' | 'user' | 'repull';
  updatedAt: string;
}

export interface EmrSourceRecord {
  sourceId: string;
  caseId: string;
  rawText: string;
  charLen: number;
  docCount: number;
  spanCount: number;
  indexedAt: string;
  parserVer: string;
}

export interface EmrIndexStats {
  sourceId: string;
  charLen: number;
  docCount: number;
  spanCount: number;
  activeCount: number;
  flaggedCount: number;
  foldedCount: number;
  parserVer: string;
}

export interface EmrIndexedSpan {
  span: EmrSpan;
  annotation: EmrSpanAnnotation;
  pool: EmrSpanPool;
  curation?: EmrCurationState;
}

export interface EmrIndexDocument {
  source: EmrSourceRecord;
  spans: EmrSpan[];
  annotations: EmrSpanAnnotation[];
  curation: EmrCurationState[];
  pageIndex: EmrPageIndexNode[];
  stats: EmrIndexStats;
}

export interface EmrSpanSearchHit {
  span: EmrSpan;
  annotation: EmrSpanAnnotation;
  pool: EmrSpanPool;
  snippet: string;
}

export interface EmrPoolSummary {
  active: number;
  flagged: number;
  folded: number;
}
