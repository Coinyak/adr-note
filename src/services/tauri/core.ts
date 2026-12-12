export function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function createProgressChannel(onProgress: (message: string) => void) {
  const { Channel } = await import('@tauri-apps/api/core');
  return new Channel<string>(onProgress);
}
