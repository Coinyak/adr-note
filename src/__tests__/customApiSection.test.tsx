import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CustomApiSection } from '../components/modals/settings/CustomApiSection';
import type { AiConnectionState } from '../components/modals/settings/useAiConnectionState';
import type { LlmConfig, ProviderStatus } from '../types/adr';

afterEach(cleanup);

const baseConfig: LlmConfig = {
  provider: 'customOpenAi',
  model: '',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

function makeState(overrides: Partial<AiConnectionState> = {}): AiConnectionState {
  return {
    customApiKey: '',
    setCustomApiKey: vi.fn(),
    refreshingProviders: false,
    saveKeyWithToast: vi.fn(async () => {}),
    removeKeyWithToast: vi.fn(async () => {}),
    ...overrides,
  } as unknown as AiConnectionState;
}

describe('CustomApiSection', () => {
  test('Base URL이 비어 있으면 목록 불러오기가 비활성화되고 입력 후 키 없이 조회한다', () => {
    const onRefreshProviders = vi.fn(async () => {});
    const setLlmConfig = vi.fn();
    const { rerender } = render(
      <CustomApiSection
        state={makeState()}
        llmConfig={baseConfig}
        setLlmConfig={setLlmConfig}
        onRefreshProviders={onRefreshProviders}
      />,
    );
    expect(screen.getByRole('button', { name: '목록 불러오기' })).toBeDisabled();

    const withUrl = { ...baseConfig, customBaseUrl: '  https://llm.hospital.local/v1/  ' };
    const status: ProviderStatus = {
      id: 'customOpenAi',
      label: '사내 · 사용자 지정 OpenAI 호환 API',
      category: 'api_key',
      installed: true,
      available: true,
      detail: '연결됨 (모델 3개)',
      models: ['m1', 'm2', 'm3'],
    };
    rerender(
      <CustomApiSection
        state={makeState()}
        llmConfig={withUrl}
        setLlmConfig={setLlmConfig}
        customStatus={status}
        onRefreshProviders={onRefreshProviders}
      />,
    );
    expect(screen.getByText('사내 API 상태: 연결됨 (모델 3개)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '목록 불러오기' }));
    expect(onRefreshProviders).toHaveBeenCalledWith({
      ...withUrl,
      customBaseUrl: 'https://llm.hospital.local/v1/',
    });
  });

  test('사내 API 키 저장·해제 동작을 유지하고 조회 중에는 중복 요청을 막는다', () => {
    const saveKeyWithToast = vi.fn(async () => {});
    const removeKeyWithToast = vi.fn(async () => {});
    const status: ProviderStatus = {
      id: 'customOpenAi',
      label: '사내 · 사용자 지정 OpenAI 호환 API',
      category: 'api_key',
      installed: true,
      available: true,
      detail: '연결됨 (모델 목록 비어 있음 · 직접 입력 가능)',
      models: [],
    };
    render(
      <CustomApiSection
        state={makeState({ customApiKey: 'secret-token', refreshingProviders: true, saveKeyWithToast, removeKeyWithToast })}
        llmConfig={{ ...baseConfig, customBaseUrl: 'https://llm.hospital.local/v1' }}
        setLlmConfig={vi.fn()}
        customStatus={status}
        onRefreshProviders={vi.fn(async () => {})}
      />,
    );
    expect(screen.getByRole('button', { name: '목록 불러오기' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(saveKeyWithToast).toHaveBeenCalledWith(
      'custom_api_key',
      'secret-token',
      expect.any(Function),
      '커스텀 키 저장 완료',
      expect.any(Function),
    );
    fireEvent.click(screen.getByRole('button', { name: '해제' }));
    expect(removeKeyWithToast).toHaveBeenCalledWith('custom_api_key', '커스텀 키 연결 해제', expect.any(Function));
  });
});
