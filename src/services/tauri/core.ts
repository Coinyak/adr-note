let corePromise: Promise<typeof import('@tauri-apps/api/core')> | null = null;
const loadCore = () => (corePromise ??= import('@tauri-apps/api/core'));

export function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await loadCore();
  return invoke<T>(cmd, args);
}

export async function createProgressChannel(onProgress: (message: string) => void) {
  const { Channel } = await loadCore();
  return new Channel<string>(onProgress);
}

export async function showMainWindow(): Promise<void> {
  if (!isTauriEnv()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    await win.show();
    await win.setFocus();
  } catch {
    // 창 표시는 Rust 측 3초 안전 폴백에서도 보장한다.
  }
}
