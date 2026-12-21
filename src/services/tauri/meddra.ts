import { isTauriEnv, tauriInvoke } from './core';

export function isMeddraBackendAvailable(): boolean {
  return isTauriEnv();
}

export interface MeddraSearchHit {
  code: string;
  term: string;
  ptCode: string;
  currency: string;
  lang: string;
}

export interface MeddraStatus {
  koCount: number;
  enCount: number;
  totalCount: number;
}

let meddraRevision = 0;
const meddraRevisionListeners = new Set<() => void>();

export function getMeddraDictionaryRevision(): number {
  return meddraRevision;
}

export function notifyMeddraDictionaryChanged(): void {
  meddraRevision += 1;
  for (const listener of meddraRevisionListeners) listener();
}

export function subscribeMeddraDictionaryChange(listener: () => void): () => void {
  meddraRevisionListeners.add(listener);
  return () => {
    meddraRevisionListeners.delete(listener);
  };
}

export async function importMeddraTextSafe(content: string, lang: string): Promise<number | null> {
  if (!isTauriEnv()) return null;
  const count = await tauriInvoke<number>('import_meddra_text_cmd', { content, lang });
  if (count !== null && count > 0) notifyMeddraDictionaryChanged();
  return count;
}

export async function searchMeddraSafe(query: string): Promise<MeddraSearchHit[] | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<MeddraSearchHit[]>('search_meddra_cmd', { query });
}

export async function getMeddraStatusSafe(): Promise<MeddraStatus | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<MeddraStatus>('get_meddra_status_cmd');
}
