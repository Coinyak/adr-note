import type { LiteratureItem, LlmConfig, ProviderStatus } from '../types/adr';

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
      { id: 'codexCli', label: 'ChatGPT / Codex 구독 CLI', category: 'subscription_cli', available: true, detail: '웹 미리보기 모드', models: [] },
      { id: 'claudeCli', label: 'Claude Code 구독 CLI', category: 'subscription_cli', available: true, detail: '웹 미리보기 모드', models: [] },
      { id: 'geminiCli', label: 'Google Gemini 구독 CLI', category: 'subscription_cli', available: true, detail: '웹 미리보기 모드', models: [] },
      { id: 'ollamaLocal', label: 'Ollama 로컬 (127.0.0.1:11434)', category: 'ollama', available: false, detail: '데스크톱 앱 실행 시 자동 감지', models: [] },
      { id: 'ollamaCloud', label: 'Ollama Cloud 구독 (ollama.com/api)', category: 'ollama', available: false, detail: '키 미설정', models: ['gemma4:31b', 'qwen3:32b'] },
      { id: 'openAiApi', label: 'OpenAI API', category: 'api_key', available: false, detail: '키 미설정', models: ['gpt-4o'] },
      { id: 'anthropicApi', label: 'Anthropic Claude API', category: 'api_key', available: false, detail: '키 미설정', models: ['claude-sonnet-4-20250514'] },
      { id: 'geminiApi', label: 'Google Gemini API', category: 'api_key', available: false, detail: '키 미설정', models: ['gemini-2.5-flash'] },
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

export async function getWorkspacePathSafe(): Promise<string> {
  if (!isTauriEnv()) return '~/Documents/ADR_Workspace';
  return tauriInvoke<string>('get_workspace_path');
}

export async function registerMcpClientSafe(client: string): Promise<{ verified: boolean; configPath: string } | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke('register_mcp_client_cmd', { client });
}
