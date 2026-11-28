import type {
  DocStyle,
  LiteratureItem,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
} from '../types/adr';

export interface PersistedSettings {
  onboardingDone?: boolean;
  policy?: PolicyMode;
  llmConfig?: LlmConfig;
  reportConfig?: ReportConfig;
  docStyle?: DocStyle;
}

export interface ClinicalFactsPayload {
  temporalOk: boolean | null;
  dechallengeImproved: boolean | null;
  priorExposureAdr: boolean | null;
  concomCanExplain: boolean | null;
  nonDrugExplain: boolean | null;
  labelStatus: string;
  rechallengeRecurred: boolean | null;
  specificTestPositive: boolean | null;
  placeboRecurred: boolean | null;
  toxicLevelDetected: boolean | null;
  doseDependent: boolean | null;
  objectiveEvidence: boolean;
  delayedAfterStop: boolean;
  firstDoseIrr: boolean;
  ctcaeGrade: number;
  saeHospitalization: boolean;
  saeMedicallyImportant: boolean;
}

export interface CausalityEvaluationResult {
  policy: string;
  whoGrade: string;
  korScore: number;
  korGrade: string;
  naranjoScore: number;
  naranjoGrade: string;
  ctcaeSummary: string;
  emrLabelAdvice: string;
}

export interface MeddraSearchHit {
  code: string;
  term: string;
  ptCode: string;
  currency: string;
  lang: string;
}

function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export type LlmChatSafeResult =
  | { ok: true; data: { reply: string; providerUsed: string; phiMasked: boolean } }
  | { ok: false; offlinePreview: true }
  | { ok: false; offlinePreview: false; error: string };

export async function detectProvidersSafe(config: LlmConfig): Promise<ProviderStatus[]> {
  if (!isTauriEnv()) {
    return [
      { id: 'codexCli', label: 'ChatGPT / Codex 구독 CLI', category: 'subscription_cli', available: true, detail: '웹 미리보기 모드', models: ['gpt-5.3-codex', 'gpt-5.4'] },
      { id: 'claudeCli', label: 'Claude Code 구독 CLI', category: 'subscription_cli', available: true, detail: '웹 미리보기 모드', models: ['claude-sonnet-4-5', 'claude-opus-4-1'] },
      { id: 'geminiCli', label: 'Google Gemini 구독 CLI', category: 'subscription_cli', available: true, detail: '웹 미리보기 모드', models: ['gemini-2.5-pro', 'gemini-2.5-flash'] },
      { id: 'ollamaLocal', label: 'Ollama 로컬 (127.0.0.1:11434)', category: 'ollama', available: false, detail: '데스크톱 앱 실행 시 자동 감지', models: [] },
      { id: 'ollamaCloud', label: 'Ollama Cloud 구독 (ollama.com/api)', category: 'ollama', available: false, detail: '키 미입력', models: ['gemma4:31b', 'qwen3:32b', 'gpt-oss:120b', 'deepseek-v3.2'] },
      { id: 'openAiApi', label: 'OpenAI API', category: 'api_key', available: false, detail: '키 미입력', models: ['gpt-4o', 'gpt-4.1', 'o3-mini'] },
      { id: 'anthropicApi', label: 'Anthropic Claude API', category: 'api_key', available: false, detail: '키 미입력', models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'] },
      { id: 'geminiApi', label: 'Google Gemini API', category: 'api_key', available: false, detail: '키 미입력', models: ['gemini-2.5-pro', 'gemini-2.5-flash'] },
      { id: 'openRouterApi', label: 'OpenRouter API', category: 'api_key', available: false, detail: '키 미입력', models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'] },
      { id: 'customOpenAi', label: '사내 · 사용자 지정 OpenAI 호환 API', category: 'api_key', available: false, detail: '키 미입력', models: [] },
    ];
  }
  return tauriInvoke<ProviderStatus[]>('detect_providers_cmd', { config });
}

export async function saveSecretSafe(secretName: string, value: string): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke<void>('save_secret_cmd', { secretName, value });
}

export async function sendLlmChatSafe(params: {
  config: LlmConfig;
  systemPrompt: string;
  userPrompt: string;
  patientNames: string[];
  imagesBase64: string[];
}): Promise<LlmChatSafeResult> {
  if (!isTauriEnv()) return { ok: false, offlinePreview: true };
  try {
    const data = await tauriInvoke<{ reply: string; providerUsed: string; phiMasked: boolean }>('send_llm_chat_cmd', {
      request: params,
    });
    return { ok: true, data };
  } catch (err) {
    const message = typeof err === 'string' ? err : err instanceof Error ? err.message : '알 수 없는 LLM 연결 오류';
    return { ok: false, offlinePreview: false, error: message };
  }
}

export async function fetchLiteratureSafe(drugName: string, genericEn?: string): Promise<LiteratureItem[] | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke('fetch_literature_cmd', { drugName, genericEn: genericEn ?? null });
}

export async function saveStyleRulesSafe(content: string): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_style_rules_cmd', { content });
}

export async function readStyleRulesSafe(): Promise<string | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<string>('read_style_rules_cmd');
}

export async function loadCasesSafe(): Promise<string[] | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<string[]>('load_cases_cmd');
}

export async function importMeddraTextSafe(content: string, lang: string): Promise<number | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<number>('import_meddra_text_cmd', { content, lang });
}

export async function saveCaseSafe(id: string, title: string, updatedAt: string, payloadJson: string): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_case_cmd', { id, title, updatedAt, payloadJson });
}

export async function searchMeddraSafe(query: string): Promise<MeddraSearchHit[] | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<MeddraSearchHit[]>('search_meddra_cmd', { query });
}

export async function evaluateCausalitySafe(
  facts: ClinicalFactsPayload,
  policy: PolicyMode
): Promise<CausalityEvaluationResult | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<CausalityEvaluationResult>('evaluate_causality_cmd', {
    facts,
    policy,
    existingLocked: null,
  });
}

export async function saveDictionarySafe(words: string[]): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_dictionary_cmd', { content: JSON.stringify(words) });
}

export async function readDictionarySafe(): Promise<string[] | null> {
  if (!isTauriEnv()) return null;
  const raw = await tauriInvoke<string>('read_dictionary_cmd');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

export async function savePathBCasesSafe(items: PathBCase[]): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_path_b_cmd', { content: JSON.stringify(items) });
}

export async function readPathBCasesSafe(): Promise<PathBCase[] | null> {
  if (!isTauriEnv()) return null;
  const raw = await tauriInvoke<string>('read_path_b_cmd');
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveWikiRefsSafe(items: UserRefItem[]): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_wiki_refs_cmd', { content: JSON.stringify(items) });
}

export async function readWikiRefsSafe(): Promise<UserRefItem[] | null> {
  if (!isTauriEnv()) return null;
  const raw = await tauriInvoke<string>('read_wiki_refs_cmd');
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const LOCAL_SETTINGS_KEY = 'adr_note_settings_v1';

export async function saveSettingsSafe(settings: PersistedSettings): Promise<void> {
  const payload = JSON.stringify(settings);
  if (!isTauriEnv()) {
    try {
      window.localStorage?.setItem(LOCAL_SETTINGS_KEY, payload);
    } catch {
      // ignore storage quota errors
    }
    return;
  }
  await tauriInvoke('save_settings_cmd', { content: payload });
}

export async function readSettingsSafe(): Promise<PersistedSettings | null> {
  if (!isTauriEnv()) {
    try {
      const raw = window.localStorage?.getItem(LOCAL_SETTINGS_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as PersistedSettings;
    } catch {
      return null;
    }
  }
  const raw = await tauriInvoke<string>('read_settings_cmd');
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as PersistedSettings;
  } catch {
    return null;
  }
}

export async function getWorkspacePathSafe(): Promise<string> {
  if (!isTauriEnv()) return '~/Documents/ADR_Workspace';
  return tauriInvoke<string>('get_workspace_path');
}

export async function registerMcpClientSafe(client: string): Promise<{ verified: boolean; configPath: string } | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke('register_mcp_client_cmd', { client });
}
