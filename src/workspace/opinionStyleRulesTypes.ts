import type { PersistedSettings } from '../services/tauri/settings';
import type {
  AdrCase,
  LlmConfig,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  WritingSettings,
} from '../types/adr';
import type {
  AdrJsonRetryOptions,
  AdrJsonRetryResult,
  PhiConfirmationRequest,
  PhiDecision,
} from './usePhiGate';

export interface UseOpinionStyleRulesOptions {
  reportConfig: ReportConfig;
  setPolicy: (policy: PolicyMode) => void;
  setReportConfig: (config: ReportConfig) => void;
  latestSettingsRef: { current: PersistedSettings };
  persistSettings: (patch?: Partial<PersistedSettings>) => void;
  curCase: AdrCase;
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (targetId: string, updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  rewriteCasesLocal: (rewrite: (item: AdrCase) => AdrCase) => void;
  evaluationWorkSeq: { current: number };
  policy?: PolicyMode;
  writingSettings?: WritingSettings;
  trackBackgroundWork: <T>(work: () => Promise<T>) => Promise<T>;
  applyCaseCausalityFromFacts: (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void },
  ) => Promise<AdrCase>;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  requestPhiConfirmationIfNeeded: (opts: PhiConfirmationRequest) => Promise<PhiDecision>;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  showToast: (message: string) => void;
}
