import type React from 'react';
import { saveSecretSafe } from '../../../services/tauri/settings';
import type { EvaluationProfileDraft } from '../../../workspace/useOpinionStyleRules';

export type { EvaluationProfileDraft };

export type SettingsMode = 'card' | 'detailed';
export type SettingsTab = 'ai' | 'medicalApi' | 'report' | 'uiux' | 'ref' | 'mcp' | 'update';

export const isImeComposing = (e: React.KeyboardEvent): boolean =>
  e.nativeEvent.isComposing || e.keyCode === 229;

export function createSecretKeyHandlers(
  onToast: (message: string) => void,
  isMounted: () => boolean = () => true,
) {
  const saveKeyWithToast = async (
    secretName: string,
    rawValue: string,
    clearDraft: () => void,
    successMsg: string,
    afterSave: () => Promise<void>,
  ) => {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      onToast('API 키를 먼저 입력하세요.');
      return;
    }
    try {
      await saveSecretSafe(secretName, trimmed);
      if (!isMounted()) return;
      clearDraft();
      await afterSave();
      if (!isMounted()) return;
      onToast(successMsg);
    } catch (err) {
      if (isMounted()) {
        onToast(`저장 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  const removeKeyWithToast = async (
    secretName: string,
    successMsg: string,
    afterRemove: () => Promise<void>,
  ) => {
    try {
      await saveSecretSafe(secretName, '');
      if (!isMounted()) return;
      await afterRemove();
      if (!isMounted()) return;
      onToast(successMsg);
    } catch (err) {
      if (isMounted()) {
        onToast(`해제 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  return { saveKeyWithToast, removeKeyWithToast };
}
