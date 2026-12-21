export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high';

export type ProviderKind =
  | 'auto'
  | 'codexCli'
  | 'claudeCli'
  | 'antigravityCli'
  | 'geminiCli'
  | 'ollamaLocal'
  | 'ollamaCloud'
  | 'openAiApi'
  | 'anthropicApi'
  | 'geminiApi'
  | 'openRouterApi'
  | 'customOpenAi';

/** Native multi-turn history sent to API/Ollama providers and serialized for CLIs. */
export interface LlmChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmConfig {
  provider: ProviderKind;
  model: string;
  ollamaLocalUrl: string;
  ollamaCloudUrl: string;
  customBaseUrl: string;
  maskPhiForCloud: boolean;
  confirmPhiBeforeSend?: boolean;
  enabledProviders?: string[];
  visibleModels?: Record<string, string[]>;
  /** 사용자가 직접 입력해 추가한 모델. 서버 목록이 오래됐거나 비공개 배포여도 유지한다. */
  customModels?: Record<string, string[]>;
  visibleModelModes?: Record<string, 'auto' | 'manual'>;
  fallbackOrder?: string[];
  reasoningEffort?: ReasoningEffort;
}

export type PhiMaskCategory =
  | 'patient'
  | 'reporter'
  | 'rrn'
  | 'reg'
  | 'dob'
  | 'phone'
  | 'email'
  | 'address'
  | 'custom';

/** A value the case already knows is an identifier, as opposed to a manual extra word. */
export type StructuredPhiCategory = 'reg' | 'dob' | 'phone' | 'address' | 'reporter';

export interface StructuredPhiTerm {
  category: StructuredPhiCategory;
  value: string;
}

export interface PhiMaskItem {
  token: string;
  category: PhiMaskCategory | string;
  label: string;
  original: string;
  count: number;
}

export interface PhiMaskResult {
  maskedText: string;
  tokens: Record<string, string>;
  items: PhiMaskItem[];
}

export interface ProviderStatus {
  id: string;
  label: string;
  category: string;
  installed?: boolean;
  authenticated?: boolean;
  available: boolean;
  detail: string;
  models: string[];
}
