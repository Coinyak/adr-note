import type { ExtractionPolicySettings } from './governance';

export type PolicyMode = 'clinical' | 'strict';
export type StoredPolicyMode = PolicyMode | 'academic';

export interface CustomRule {
  id: string;
  text: string;
  enabled: boolean;
}

export type StyleRuleScope = 'case' | 'profile' | 'global';

export interface EvaluationProfile {
  id: string;
  name: string;
  criteria?: string;
  styleRules?: string[];
  policy: PolicyMode;
  evalTools: ReportConfig['evalTools'];
  opinionParts: ReportConfig['opinionParts'];
  ending: ReportConfig['ending'];
}

export type WritingFormat = 'timeline' | 'prose' | 'emr_extract' | 'custom';

export interface WritingSettings extends ExtractionPolicySettings {
  format: WritingFormat;
  length: 'short' | 'standard' | 'detailed';
  instructions: string;
  /** `emr_extract`에서 여러 외래 기록을 합칠지, 노이즈를 지울지, 검사 표와 정규 오더를 붙일지 정한다. */
  emrExtract?: {
    mergeVisits: boolean;
    removeNoise: boolean;
    preserveLabTables: boolean;
    attachOrders: boolean;
  };
}

export interface ReportConfig {
  sections: {
    patient: boolean;
    adr: boolean;
    detail: boolean;
    opinion: boolean;
    suspect: boolean;
    concom: boolean;
    refs: boolean;
  };
  showRegNo: boolean;
  detailStyle: 'timeline' | 'prose';
  evalTools: {
    who: boolean;
    kor: boolean;
    naranjo: boolean;
    ctcae: boolean;
  };
  opinionParts: {
    clinical: boolean;
    concomDiff: boolean;
    literature: boolean;
    causality: boolean;
    severity: boolean;
    rechallenge: boolean;
  };
  ending: 'concise' | 'polite';
  customRules: CustomRule[];
  evaluationProfiles: EvaluationProfile[];
  activeEvaluationProfileId?: string | null;
  activeEvaluationCriteria?: string;
  activeEvaluationProfileName?: string;
  activeEvaluationStyleRules?: string[];
}

export interface KopsWarning {
  orig: string;
  safe: string;
  reason: string;
}

export interface PathBCase {
  id: string;
  title: string;
  emr: string;
  detail: string;
  evalText: string;
}

export interface UserRefItem {
  id: string;
  name: string;
  role: string;
  summary: string;
}
