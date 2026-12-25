import React from 'react';
import type { LlmConfig, ProviderStatus } from '../../../types/adr';
import type { AiConnectionState } from './useAiConnectionState';

interface CustomApiSectionProps {
  state: AiConnectionState;
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  customStatus?: ProviderStatus;
  onRefreshProviders: (overrideCfg?: LlmConfig) => Promise<void>;
}

/** 사내·사용자 지정 OpenAI 호환 API의 Base URL 입력, 모델 목록 조회, 선택 API 키 관리를 담당한다. */
export const CustomApiSection: React.FC<CustomApiSectionProps> = ({
  state,
  llmConfig,
  setLlmConfig,
  customStatus,
  onRefreshProviders,
}) => {
  const trimmedUrl = llmConfig.customBaseUrl.trim();
  const showStatus = Boolean(trimmedUrl || customStatus?.available) && Boolean(customStatus?.detail);

  return (
    <>
      <div className="key-row">
        <input
          aria-label="사내 API Base URL"
          className="field-inp"
          placeholder="사내/커스텀 Base URL (예: https://llm.hospital.local/v1)"
          value={llmConfig.customBaseUrl}
          onChange={(e) => setLlmConfig({ ...llmConfig, customBaseUrl: e.target.value })}
        />
        <button
          type="button"
          className="btn-xs"
          disabled={!trimmedUrl || state.refreshingProviders}
          onClick={() => void onRefreshProviders({ ...llmConfig, customBaseUrl: trimmedUrl })}
        >
          목록 불러오기
        </button>
      </div>
      <div className="key-row">
        <input
          aria-label="사내 API 키"
          type="password"
          className="field-inp"
          placeholder="사내 API Key (선택)"
          value={state.customApiKey}
          onChange={(e) => state.setCustomApiKey(e.target.value)}
        />
        <button
          type="button"
          className="btn-xs"
          onClick={() =>
            void state.saveKeyWithToast(
              'custom_api_key',
              state.customApiKey,
              () => state.setCustomApiKey(''),
              '커스텀 키 저장 완료',
              () => onRefreshProviders(),
            )
          }
        >
          저장
        </button>
        {customStatus?.available && (
          <button
            type="button"
            className="btn-xs"
            onClick={() =>
              void state.removeKeyWithToast('custom_api_key', '커스텀 키 연결 해제', () => onRefreshProviders())
            }
          >
            해제
          </button>
        )}
      </div>
      {showStatus && (
        <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 2 }}>
          사내 API 상태: {customStatus?.detail}
        </div>
      )}
    </>
  );
};
