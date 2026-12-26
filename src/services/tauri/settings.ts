import type { ChatThread, DeskTheme, DocStyle, LlmConfig, PatientInfoSet, PathBCase, StoredPolicyMode, ReportConfig, UiSettings, UserRefItem, WritingSettings } from '../../types/adr';
import { isTauriEnv, tauriInvoke } from './core';

export interface PersistedSettings {
  onboardingDone?: boolean;
  policy?: StoredPolicyMode;
  llmConfig?: LlmConfig;
  reportConfig?: ReportConfig;
  docStyle?: DocStyle;
  writingSettings?: WritingSettings;
  uiSettings?: UiSettings;
  theme?: DeskTheme;
  chatThreads?: ChatThread[];
  patientInfoSets?: PatientInfoSet[];
}

export async function listenNativeCloseSafe(handler: (event: { preventDefault: () => void }) => Promise<void>): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow().onCloseRequested(handler);
}

export async function destroyNativeWindowSafe(): Promise<void> {
  if (!isTauriEnv()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().destroy();
}

const WEB_SECRETS_FLAG_KEY = 'adr_note_web_secrets_v1';

function readWebSecretsFlags(): Record<string, boolean> {
  try {
    const raw = window.localStorage?.getItem(WEB_SECRETS_FLAG_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export async function saveSecretSafe(secretName: string, value: string): Promise<void> {
  if (!isTauriEnv()) {
    const flags = readWebSecretsFlags();
    if (value.trim()) flags[secretName] = true;
    else delete flags[secretName];
    try {
      window.localStorage?.setItem(WEB_SECRETS_FLAG_KEY, JSON.stringify(flags));
    } catch {
      // ignore storage quota errors
    }
    return;
  }
  await tauriInvoke<void>('save_secret_cmd', { secretName, value });
}

export interface MfdsApiCheckItem {
  id: string;
  label: string;
  service: string;
  ok: boolean;
  status: string;
  detail: string;
}

export async function hasSecretSafe(secretName: string): Promise<boolean> {
  if (!isTauriEnv()) {
    return Boolean(readWebSecretsFlags()[secretName]);
  }
  return tauriInvoke<boolean>('has_secret_cmd', { secretName });
}

/** 저장된 식약처 data.go.kr 키로 3종 API(허가정보 v08 · e약은요 · DUR)의 실제 응답 상태를 점검한다. */
export async function checkMfdsApisSafe(): Promise<MfdsApiCheckItem[]> {
  if (!isTauriEnv()) {
    const hasKey = Boolean(readWebSecretsFlags()['data_go_kr_api_key']);
    const status = hasKey ? '웹 미리보기' : '키 미입력';
    const detail = hasKey ? '데스크톱 앱에서 실제 연결 확인을 실행할 수 있습니다.' : '공공데이터포털 인증키를 먼저 저장하세요.';
    return [
      { id: 'perm_v08', label: '의약품 제품 허가정보 (v08)', service: 'DrugPrdtPrmsnInfoService08', ok: hasKey, status, detail },
      { id: 'easy_drug', label: '의약품개요정보 (e약은요)', service: 'DrbEasyDrugInfoService', ok: hasKey, status, detail },
      { id: 'dur', label: 'DUR 품목정보 (병용·노인·용량주의)', service: 'DURPrdlstInfoService03', ok: hasKey, status, detail },
    ];
  }
  return tauriInvoke<MfdsApiCheckItem[]>('check_mfds_apis_cmd');
}

export async function saveDictionarySafe(words: string[]): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_dictionary_cmd', { content: JSON.stringify(words) });
}

export async function readDictionarySafe(): Promise<string[] | null> {
  if (!isTauriEnv()) return null;
  const raw = await tauriInvoke<string>('read_dictionary_cmd');
  if (!raw.trim()) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new Error('사전 파일 형식이 올바르지 않습니다.');
  }
  return parsed;
}

export async function savePathBCasesSafe(items: PathBCase[]): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_path_b_cmd', { content: JSON.stringify(items) });
}

export async function readPathBCasesSafe(): Promise<PathBCase[] | null> {
  if (!isTauriEnv()) return null;
  const raw = await tauriInvoke<string>('read_path_b_cmd');
  if (!raw.trim()) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Path B 파일 형식이 올바르지 않습니다.');
  return parsed as PathBCase[];
}

export async function saveWikiRefsSafe(items: UserRefItem[]): Promise<void> {
  if (!isTauriEnv()) return;
  await tauriInvoke('save_wiki_refs_cmd', { content: JSON.stringify(items) });
}

export async function readWikiRefsSafe(): Promise<UserRefItem[] | null> {
  if (!isTauriEnv()) return null;
  const raw = await tauriInvoke<string>('read_wiki_refs_cmd');
  if (!raw.trim()) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('참고자료 파일 형식이 올바르지 않습니다.');
  return parsed as UserRefItem[];
}

const LOCAL_SETTINGS_KEY = 'adr_note_settings_v1';

let settingsSaveQueue: Promise<void> = Promise.resolve();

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
  const next = settingsSaveQueue.catch(() => {}).then(() => tauriInvoke<void>('save_settings_cmd', { content: payload }));
  settingsSaveQueue = next;
  await next;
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

export const APP_FALLBACK_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.41';

export interface AppUpdateInfo { version: string; notes: string }

export interface AppUpdateStatus {
  supported: boolean;
  configured: boolean;
  tokenSaved: boolean;
  available: AppUpdateInfo | null;
  error?: string | null;
  currentVersion?: string;
  installedAt?: string | null;
}

export async function checkAppUpdateSafe(): Promise<AppUpdateStatus> {
  if (!isTauriEnv()) {
    return {
      supported: false,
      configured: false,
      tokenSaved: false,
      available: null,
      currentVersion: APP_FALLBACK_VERSION,
      installedAt: null,
    };
  }
  return tauriInvoke<AppUpdateStatus>('check_app_update_cmd');
}

export async function saveUpdateTokenSafe(token: string): Promise<void> {
  if (!isTauriEnv()) throw new Error('데스크톱 앱에서 설정해 주세요.');
  await tauriInvoke('save_update_token_cmd', { token });
}

export async function installAppUpdateSafe(expectedVersion: string): Promise<void> {
  if (!isTauriEnv()) throw new Error('데스크톱 앱에서 업데이트해 주세요.');
  await tauriInvoke('install_app_update_cmd', { expectedVersion });
}
