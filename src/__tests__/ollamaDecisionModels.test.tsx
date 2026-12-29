import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ChatComposer } from '../components/chat/ChatComposer';
import { AiSettingsPanel } from '../components/modals/settings/AiSettingsPanel';
import { useAiConnectionState } from '../components/modals/settings/useAiConnectionState';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriSettings from '../services/tauri/settings';
import type { LlmConfig, ProviderStatus } from '../types/adr';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CLOUD_WITH_DECISION: ProviderStatus = {
  id: 'ollamaCloud',
  label: 'Ollama Cloud 구독 (https://ollama.com/api)',
  category: 'ollama',
  installed: true,
  available: true,
  detail: '연결됨 (키 저장됨)',
  models: ['clef:27b', 'nomic-embed-text:latest', 'gemma4:31b'],
};

const SAVED_DECISION_CONFIG: LlmConfig = {
  provider: 'ollamaCloud',
  model: 'clef:27b',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
  enabledProviders: ['ollamaCloud'],
  visibleModels: { ollamaCloud: ['clef:27b', 'gemma4:31b'] },
  reasoningEffort: 'auto',
};

function AiSettingsHarness({ onToast, onChange }: { onToast: (msg: string) => void; onChange?: (next: LlmConfig) => void }) {
  const [cfg, setCfg] = useState<LlmConfig>(SAVED_DECISION_CONFIG);
  const update = (next: LlmConfig) => {
    setCfg(next);
    onChange?.(next);
  };
  const state = useAiConnectionState({
    isAiPanelActive: false,
    llmConfig: cfg,
    setLlmConfig: update,
    providerStatuses: [CLOUD_WITH_DECISION],
    onRefreshProviders: vi.fn(async () => {}),
    onToast,
  });
  return (
    <AiSettingsPanel
      state={state}
      llmConfig={cfg}
      setLlmConfig={update}
      providerStatuses={[CLOUD_WITH_DECISION]}
      onRefreshProviders={vi.fn(async () => {})}
      onToast={onToast}
    />
  );
}

describe('Ollama decision-only model UI guards', () => {
  test('ChatComposer flags saved clef:27b and hides non-chat models from the dropdown', () => {
    const composerRef = React.createRef<HTMLDivElement>();
    const wrapRef = React.createRef<HTMLDivElement>();
    const fileRef = React.createRef<HTMLInputElement>();
    const imageRef = React.createRef<HTMLInputElement>();
    render(
      <ChatComposer
        composerRef={composerRef}
        composerWrapRef={wrapRef}
        fileInputRef={fileRef}
        imageInputRef={imageRef}
        pop="model"
        setPop={vi.fn()}
        chatScope="review"
        setChatScope={vi.fn()}
        attachments={[]}
        setAttachments={vi.fn()}
        editingMessageId={null}
        editingAttachments={[]}
        cancelEditing={vi.fn()}
        cancelCurrentWork={vi.fn()}
        submit={vi.fn()}
        llmConfig={SAVED_DECISION_CONFIG}
        providerStatuses={[CLOUD_WITH_DECISION]}
        onSelectLlm={vi.fn()}
        onChangeReasoningEffort={vi.fn()}
        onRefreshProviders={vi.fn(async () => {})}
        onOpenLlmSettings={vi.fn()}
        onOpenWiki={vi.fn()}
        workspacePath="/tmp/synth"
      />,
    );
    expect(screen.getByRole('button', { name: '모델 선택 열기' })).toHaveTextContent('clef:27b (채팅 불가)');
    const popover = screen.getByTestId('llm-model-popover');
    expect(within(popover).getByRole('alert')).toHaveTextContent('의사결정 전용');
    expect(within(popover).queryByRole('button', { name: /clef:27b/ })).toBeNull();
    expect(within(popover).queryByRole('button', { name: /nomic-embed-text/ })).toBeNull();
    expect(within(popover).getByRole('button', { name: 'gemma4:31b' })).toBeInTheDocument();
  });

  test('AiSettingsPanel alerts on saved clef:27b and rejects adding it manually', () => {
    const onToast = vi.fn();
    const onChange = vi.fn();
    render(<AiSettingsHarness onToast={onToast} onChange={onChange} />);
    expect(screen.getByRole('alert')).toHaveTextContent('의사결정 전용');
    const card = screen.getByTestId('model-visibility-card');
    expect(within(card).queryByText('clef:27b')).toBeNull();
    expect(within(card).queryByText('nomic-embed-text:latest')).toBeNull();
    expect(within(card).getByText('gemma4:31b')).toBeInTheDocument();

    fireEvent.change(within(card).getByPlaceholderText('직접 모델명 추가'), {
      target: { value: 'clef-2:35b-a3b' },
    });
    fireEvent.click(within(card).getByRole('button', { name: '+ 추가' }));
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining('의사결정 전용'));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(within(card).getByPlaceholderText('직접 모델명 추가'), {
      target: { value: 'nimble:9b' },
    });
    fireEvent.click(within(card).getByRole('button', { name: '+ 추가' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      customModels: expect.objectContaining({ ollamaCloud: ['nimble:9b'] }),
    }));
  });

  test('OnboardingWizard Ollama Cloud dropdown excludes decision and embedding models', () => {
    vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValue({
      currentVersion: '0.1.43',
      supported: false,
      configured: false,
      tokenSaved: false,
      available: null,
      error: null,
      installedAt: null,
    });
    render(
      <OnboardingWizard
        onClose={vi.fn()}
        onFinish={vi.fn()}
        llmConfig={SAVED_DECISION_CONFIG}
        setLlmConfig={vi.fn()}
        providerStatuses={[CLOUD_WITH_DECISION]}
        onRefreshProviders={vi.fn(async () => {})}
        onLoginCodex={vi.fn(async () => {})}
        policy="clinical"
        onChangePolicy={vi.fn()}
        reportConfig={DEFAULT_REPORT_CONFIG}
        setReportConfig={vi.fn()}
        pathBCases={[]}
        setPathBCases={vi.fn()}
        onToast={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'API 키 가이드' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ollama Cloud' }));
    const select = screen.getByLabelText('온보딩 모델 선택');
    const options = within(select).getAllByRole('option').map((el) => el.textContent);
    expect(options).toEqual(['기본 모델 (자동)', 'gemma4:31b']);
  });
});
