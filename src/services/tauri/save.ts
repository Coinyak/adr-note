import { isTauriEnv, tauriInvoke } from './core';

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

const caseSaveQueues = new Map<string, Promise<void>>();

const failedCaseSaves = new Set<string>();

export function getUnsavedCaseIds(): string[] { return [...new Set([...caseSaveQueues.keys(), ...failedCaseSaves])]; }

export async function saveCaseSafe(id: string, title: string, updatedAt: string, payloadJson: string): Promise<void> {
  if (!isTauriEnv()) return;
  const next = (caseSaveQueues.get(id) ?? Promise.resolve()).catch(() => {}).then(() => tauriInvoke<void>('save_case_cmd', { id, title, updatedAt, payloadJson }));
  caseSaveQueues.set(id, next);
  try { await next; failedCaseSaves.delete(id); } catch (error) { failedCaseSaves.add(id); throw error; } finally { if (caseSaveQueues.get(id) === next) caseSaveQueues.delete(id); }
}

export async function deleteCaseSafe(id: string): Promise<void> {
  if (!isTauriEnv()) return;
  await (caseSaveQueues.get(id) ?? Promise.resolve()).catch(() => {});
  await tauriInvoke('delete_case_cmd', { id });
  failedCaseSaves.delete(id);
}
