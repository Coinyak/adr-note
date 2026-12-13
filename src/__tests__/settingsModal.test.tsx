import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Modals, type SettingsMode, type SettingsTab } from '../components/Modals';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriAi from '../services/tauri/ai';
import * as tauriMeddra from '../services/tauri/meddra';
import * as tauriSettings from '../services/tauri/settings';
import type { EvaluationProfile, LlmConfig, ProviderStatus, ReportConfig } from '../types/adr';

const baseLlmConfig: LlmConfig = {
  provider: 'auto',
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

function TestModalsHarness({
  initialActiveModal = 'settings',
  initialSettingsMode = 'detailed',
  initialSettingsTab = 'report',
  initialSubTab = 'wiki',
  initialReportConfig = DEFAULT_REPORT_CONFIG,
  providerStatuses = [],
  onApplyEvaluationConfig = vi.fn(() => {}),
  onExtractRulesFromLongText,
  onRefreshProviders = vi.fn(async () => {}),
  onImportMeddra = vi.fn(() => {}),
  onRefreshMeddraStatus = vi.fn(async () => null),
  setLlmConfigSpy,
  onToast = vi.fn(() => {}),
  closeModalSpy = vi.fn(() => {}),
}: {
  initialActiveModal?: string | null;
  initialSettingsMode?: SettingsMode;
  initialSettingsTab?: SettingsTab;
  initialSubTab?: string;
  initialReportConfig?: ReportConfig;
  providerStatuses?: ProviderStatus[];
  onApplyEvaluationConfig?: (draft: React.ComponentProps<typeof Modals>['onApplyEvaluationConfig'] extends (d: infer D) => void ? D : never) => void;
  onExtractRulesFromLongText?: React.ComponentProps<typeof Modals>['onExtractRulesFromLongText'];
  onRefreshProviders?: (overrideCfg?: LlmConfig) => Promise<void>;
  onImportMeddra?: (lang: 'ko' | 'en', count: number) => void;
  onRefreshMeddraStatus?: () => Promise<tauriMeddra.MeddraStatus | null>;
  setLlmConfigSpy?: (next: LlmConfig) => void;
  onToast?: (msg: string) => void;
  closeModalSpy?: () => void;
}) {
  const [activeModal, setActiveModal] = useState<string | null>(initialActiveModal);
  const [settingsMode, setSettingsMode] = useState<SettingsMode>(initialSettingsMode);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(initialSettingsTab);
  const [subTab, setSubTab] = useState<string>(initialSubTab);
  const [reportConfig, setReportConfig] = useState<ReportConfig>(initialReportConfig);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(baseLlmConfig);
  const [curCase] = useState(() => createBlankCase());

  return (
    <Modals
      onUpdateAvailable={vi.fn()}
      activeModal={activeModal}
      evalTab="who"
      setEvalTab={vi.fn()}
      settingsMode={settingsMode}
      setSettingsMode={setSettingsMode}
      settingsTab={settingsTab}
      setSettingsTab={setSettingsTab}
      subTab={subTab}
      setSubTab={setSubTab}
      closeModal={() => {
        closeModalSpy();
        setActiveModal(null);
      }}
      onFinishOnboarding={vi.fn()}
      curCase={curCase}
      policy="clinical"
      onChangePolicy={vi.fn()}
      onApplyEvaluationConfig={onApplyEvaluationConfig}
      onExtractRulesFromLongText={onExtractRulesFromLongText}
      reportConfig={reportConfig}
      setReportConfig={setReportConfig}
      llmConfig={llmConfig}
      setLlmConfig={(next) => {
        setLlmConfigSpy?.(next);
        setLlmConfig(next);
      }}
      providerStatuses={providerStatuses}
      onRefreshProviders={onRefreshProviders}
      customDict={[]}
      setCustomDict={vi.fn()}
      userRefs={[]}
      setUserRefs={vi.fn()}
      pathBCases={[]}
      setPathBCases={vi.fn()}
      meddraStatus={{ koCount: 0, enCount: 0, totalCount: 0 }}
      onRefreshMeddraStatus={onRefreshMeddraStatus}
      onImportMeddra={onImportMeddra}
      onApplyMeddraTerm={vi.fn()}
      onCopyText={vi.fn()}
      onToast={onToast}
    />
  );
}

beforeEach(() => {
  vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValue({
    currentVersion: '0.1.25',
    supported: false,
    configured: false,
    tokenSaved: false,
    available: null,
    error: null,
    installedAt: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SettingsModal split panels and state invariants', () => {
  test('preserves panel drafts across settingsTab and subTab switches', async () => {
    await act(async () => {
      render(<TestModalsHarness />);
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
    fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 이름' }), {
      target: { value: '탭 전환 유지 초안' },
    });
    fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 평가 기준' }), {
      target: { value: '초안 기준 내용' },
    });

    await act(async () => {
      fireEvent.click(within(modal).getByRole('button', { name: 'AI · 모델' }));
    });
    fireEvent.change(within(modal).getByLabelText('OpenAI API 키'), {
      target: { value: 'sk-synthetic-draft' },
    });

    await act(async () => {
      fireEvent.click(within(modal).getByRole('button', { name: '참고자료 · MedDRA' }));
    });
    fireEvent.change(within(modal).getByPlaceholderText('새 참고자료 이름 또는 문서 제목'), {
      target: { value: '임시 참고문헌' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '공식 MedDRA 임포트' }));
    fireEvent.change(within(modal).getByLabelText('MedDRA 용어 검색'), {
      target: { value: '발진' },
    });

    fireEvent.click(within(modal).getByRole('button', { name: '평가 방식 · 규칙' }));
    expect(within(modal).getByRole('textbox', { name: '새 방식 이름' })).toHaveValue('탭 전환 유지 초안');
    expect(within(modal).getByRole('textbox', { name: '새 방식 평가 기준' })).toHaveValue('초안 기준 내용');

    await act(async () => {
      fireEvent.click(within(modal).getByRole('button', { name: 'AI · 모델' }));
    });
    expect(within(modal).getByLabelText('OpenAI API 키')).toHaveValue('sk-synthetic-draft');

    fireEvent.click(within(modal).getByRole('button', { name: '참고자료 · MedDRA' }));
    expect(within(modal).getByLabelText('MedDRA 용어 검색')).toHaveValue('발진');
    fireEvent.click(within(modal).getByRole('button', { name: '내 참고자료' }));
    expect(within(modal).getByPlaceholderText('새 참고자료 이름 또는 문서 제목')).toHaveValue('임시 참고문헌');
  });

  test('distinguishes save-only from save-and-apply and restores focus for profile and rule edits', async () => {
    const profile: EvaluationProfile = {
      id: 'prof_1',
      name: '기존 합성 방식',
      criteria: '초기 기준',
      policy: 'strict',
      evalTools: { who: true, kor: false, naranjo: false, ctcae: true },
      opinionParts: {
        clinical: true,
        concomDiff: true,
        literature: true,
        causality: true,
        severity: false,
        rechallenge: false,
      },
      ending: 'polite',
    };
    const onApplyEvaluationConfig = vi.fn();
    await act(async () => {
      render(
        <TestModalsHarness
          initialReportConfig={{
            ...DEFAULT_REPORT_CONFIG,
            evaluationProfiles: [profile],
            customRules: [{ id: 'rule_1', text: '합성 기존 규칙', enabled: true }],
          }}
          onApplyEvaluationConfig={onApplyEvaluationConfig}
        />,
      );
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    const editProfileBtn = within(modal).getByRole('button', { name: '평가 방식 편집 기존 합성 방식' });
    fireEvent.click(editProfileBtn);
    await waitFor(() => expect(within(modal).getByRole('textbox', { name: '평가 방식 이름' })).toHaveFocus());

    fireEvent.change(within(modal).getByRole('textbox', { name: '수정할 평가 기준' }), {
      target: { value: '저장만 할 기준' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '저장만' }));
    expect(onApplyEvaluationConfig).not.toHaveBeenCalled();
    await waitFor(() => expect(editProfileBtn).toHaveFocus());

    fireEvent.click(editProfileBtn);
    expect(within(modal).getByRole('textbox', { name: '수정할 평가 기준' })).toHaveValue('저장만 할 기준');
    fireEvent.change(within(modal).getByRole('textbox', { name: '수정할 평가 기준' }), {
      target: { value: '적용까지 할 기준' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '저장 후 적용' }));
    expect(onApplyEvaluationConfig).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 'prof_1',
      criteria: '적용까지 할 기준',
      policy: 'strict',
      evaluationProfiles: expect.arrayContaining([
        expect.objectContaining({ id: 'prof_1', criteria: '적용까지 할 기준' }),
      ]),
    }));
    await waitFor(() => expect(editProfileBtn).toHaveFocus());

    const editRuleBtn = within(modal).getByRole('button', { name: '합성 기존 규칙 수정' });
    fireEvent.click(editRuleBtn);
    const ruleEditInput = within(modal).getByRole('textbox', { name: '작성 규칙 수정' });
    await waitFor(() => expect(ruleEditInput).toHaveFocus());
    fireEvent.click(within(modal).getByRole('button', { name: '규칙 수정 취소' }));
    await waitFor(() => expect(editRuleBtn).toHaveFocus());
  });

  test('guards Korean IME Enter and Escape and aborts in-flight long-text extraction on cancel or close', async () => {
    let capturedSignal: AbortSignal | undefined;
    const onExtractRulesFromLongText = vi.fn(
      ({ signal }: { signal?: AbortSignal }) => {
        capturedSignal = signal;
        return new Promise<{ candidates: []; excludedCount: number; excludedReasons: [] }>(() => {});
      },
    );
    const closeModalSpy = vi.fn();

    await act(async () => {
      render(
        <TestModalsHarness
          onExtractRulesFromLongText={onExtractRulesFromLongText}
          closeModalSpy={closeModalSpy}
        />,
      );
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
    const nameInput = within(modal).getByRole('textbox', { name: '새 방식 이름' });
    fireEvent.change(nameInput, { target: { value: '조합 중 방식' } });
    fireEvent.keyDown(nameInput, { key: 'Enter', keyCode: 229 });
    expect(within(modal).getByRole('textbox', { name: '새 방식 이름' })).toHaveValue('조합 중 방식');

    const longInput = within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' });
    fireEvent.change(longInput, { target: { value: '중단 후 호전 여부가 불명확하면 미상으로 둡니다. '.repeat(4) } });
    fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));
    const firstSignal = capturedSignal;
    expect(firstSignal?.aborted).toBe(false);

    // Clicking form cancel aborts only the in-flight extraction while keeping the modal open.
    fireEvent.click(within(modal).getByRole('button', { name: '취소' }));
    expect(firstSignal?.aborted).toBe(true);
    expect(closeModalSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    // Restart extraction to test Escape IME guard and modal-close abort.
    fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
    fireEvent.change(within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' }), {
      target: { value: '중단 후 호전 여부가 불명확하면 미상으로 둡니다. '.repeat(4) },
    });
    fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));
    expect(capturedSignal?.aborted).toBe(false);

    // Escape during IME composition must not close the modal.
    fireEvent(window, new Event('compositionstart'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModalSpy).not.toHaveBeenCalled();
    expect(capturedSignal?.aborted).toBe(false);
    fireEvent(window, new Event('compositionend'));

    // Normal Escape closes once and unmounts SettingsModal, aborting the in-flight extraction.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModalSpy).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(true);
  });

  test('ignores late MedDRA search results after modal unmounts', async () => {
    let resolveSearch!: (hits: tauriMeddra.MeddraSearchHit[]) => void;
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSearch = resolve;
      }),
    );

    let unmount!: () => void;
    await act(async () => {
      ({ unmount } = render(
        <TestModalsHarness initialSettingsTab="ref" initialSubTab="meddra" />,
      ));
    });
    const searchInput = screen.getByLabelText('MedDRA 용어 검색');
    fireEvent.change(searchInput, { target: { value: '오심' } });
    fireEvent.keyDown(searchInput, { key: 'Enter', keyCode: 229 });
    expect(tauriMeddra.searchMeddraSafe).not.toHaveBeenCalled();

    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(tauriMeddra.searchMeddraSafe).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      resolveSearch([{ code: '10033795', term: '오심', ptCode: '10033795', currency: 'Y', lang: 'ko' }]);
    });
  });

  test('drops slower MedDRA search responses when a newer search completes first', async () => {
    let resolveSlow!: (hits: tauriMeddra.MeddraSearchHit[]) => void;
    let resolveFast!: (hits: tauriMeddra.MeddraSearchHit[]) => void;
    vi.spyOn(tauriMeddra, 'searchMeddraSafe')
      .mockReturnValueOnce(new Promise((resolve) => { resolveSlow = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveFast = resolve; }));

    await act(async () => {
      render(<TestModalsHarness initialSettingsTab="ref" initialSubTab="meddra" />);
    });

    const searchInput = screen.getByLabelText('MedDRA 용어 검색');
    fireEvent.change(searchInput, { target: { value: '오심' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    fireEvent.change(searchInput, { target: { value: '발진' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await act(async () => {
      resolveFast([{ code: '10037844', term: '발진', ptCode: '10037844', currency: 'Y', lang: 'ko' }]);
    });
    expect(screen.getByText(/발진/)).toBeInTheDocument();

    await act(async () => {
      resolveSlow([{ code: '10028813', term: '오심', ptCode: '10028813', currency: 'Y', lang: 'ko' }]);
    });
    expect(screen.getByText(/10037844/)).toBeInTheDocument();
    expect(screen.queryByText(/10028813/)).not.toBeInTheDocument();
  });

  test('preserves reference title typed by user while async file.text() resolves', async () => {
    await act(async () => {
      render(<TestModalsHarness initialSettingsTab="ref" initialSubTab="wiki" />);
    });

    let resolveFileText!: (txt: string) => void;
    const mockFile = {
      name: 'sop-guide.txt',
      text: () => new Promise<string>((resolve) => { resolveFileText = resolve; }),
    } as unknown as File;

    const modal = screen.getByTestId('detailed-settings-modal');
    const titleInput = within(modal).getByPlaceholderText('새 참고자료 이름 또는 문서 제목') as HTMLInputElement;
    const fileInput = modal.querySelector('input[type="file"][accept=".txt,.md"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [mockFile] } });
    fireEvent.change(titleInput, { target: { value: '직접 입력한 참고 제목' } });

    await act(async () => {
      resolveFileText('파일 본문 요약입니다.');
    });

    expect(titleInput).toHaveValue('직접 입력한 참고 제목');
    expect(within(modal).getByPlaceholderText(/원내 SOP 핵심 기준/)).toHaveValue('파일 본문 요약입니다.');
  });

  test('completes Ollama Cloud provider toggle and refresh even if modal unmounts while saving or removing secret', async () => {
    let resolveSave!: () => void;
    let resolveRemove!: () => void;
    vi.spyOn(tauriSettings, 'saveSecretSafe')
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveSave = resolve; }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveRemove = resolve; }));
    const onRefreshProviders = vi.fn(async () => {});
    const setLlmConfigSpy = vi.fn();

    let unmountFirst!: () => void;
    await act(async () => {
      ({ unmount: unmountFirst } = render(
        <TestModalsHarness
          initialSettingsTab="ai"
          setLlmConfigSpy={setLlmConfigSpy}
          onRefreshProviders={onRefreshProviders}
        />,
      ));
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    fireEvent.change(within(modal).getByLabelText('Ollama Cloud API 키'), {
      target: { value: 'synthetic-ollama-cloud-key' },
    });
    const saveBtns = within(modal).getAllByRole('button', { name: '저장' });
    fireEvent.click(saveBtns[0]);
    unmountFirst();

    await act(async () => {
      resolveSave();
    });
    expect(setLlmConfigSpy).toHaveBeenCalledWith(expect.objectContaining({
      enabledProviders: expect.arrayContaining(['ollamaCloud']),
    }));
    expect(onRefreshProviders).toHaveBeenCalled();

    const cloudAvailable: ProviderStatus[] = [{
      id: 'ollamaCloud',
      label: 'Ollama Cloud',
      category: 'ollama',
      installed: true,
      available: true,
      detail: '연결됨',
      models: ['synthetic-cloud'],
    }];
    const refreshAfterDisconnect = vi.fn(async () => {});
    const setCfgAfterDisconnect = vi.fn();
    let unmountSecond!: () => void;
    await act(async () => {
      ({ unmount: unmountSecond } = render(
        <TestModalsHarness
          initialSettingsTab="ai"
          providerStatuses={cloudAvailable}
          setLlmConfigSpy={setCfgAfterDisconnect}
          onRefreshProviders={refreshAfterDisconnect}
        />,
      ));
    });
    const modal2 = screen.getByTestId('detailed-settings-modal');
    fireEvent.click(within(modal2).getByRole('button', { name: '연결 해제' }));
    unmountSecond();

    await act(async () => {
      resolveRemove();
    });
    expect(setCfgAfterDisconnect).toHaveBeenCalledWith(expect.objectContaining({
      enabledProviders: expect.not.arrayContaining(['ollamaCloud']),
    }));
    expect(refreshAfterDisconnect).toHaveBeenCalled();
  });

  test('reports secret save/remove and Codex login errors even after modal unmounts', async () => {
    let rejectSave!: (err: Error) => void;
    let rejectCodex!: (err: Error) => void;
    vi.spyOn(tauriSettings, 'saveSecretSafe').mockImplementationOnce(
      () => new Promise<void>((_, reject) => { rejectSave = reject; }),
    );
    vi.spyOn(tauriAi, 'loginCodexSafe').mockImplementationOnce(
      () => new Promise<void>((_, reject) => { rejectCodex = reject; }),
    );
    const onToast = vi.fn();

    let unmount!: () => void;
    await act(async () => {
      ({ unmount } = render(
        <TestModalsHarness
          initialSettingsTab="ai"
          onToast={onToast}
          providerStatuses={[{
            id: 'codexCli',
            label: 'ChatGPT CLI',
            category: 'subscription_cli',
            installed: true,
            available: false,
            detail: '미연결',
            models: [],
          }]}
        />,
      ));
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    fireEvent.change(within(modal).getByLabelText('Ollama Cloud API 키'), {
      target: { value: 'synthetic-key' },
    });
    fireEvent.click(within(modal).getAllByRole('button', { name: '저장' })[0]);
    fireEvent.click(within(modal).getByRole('button', { name: 'ChatGPT 로그인' }));
    unmount();

    await act(async () => {
      rejectSave(new Error('keychain failed'));
      rejectCodex(new Error('oauth failed'));
    });

    expect(onToast).toHaveBeenCalledWith('저장 실패: keychain failed');
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining('ChatGPT 로그인 실패: Error: oauth failed'));
  });

  test('updates global MedDRA import count and status even after modal unmounts', async () => {
    let resolveImport!: (count: number) => void;
    vi.spyOn(tauriMeddra, 'importMeddraTextSafe').mockReturnValueOnce(
      new Promise<number>((resolve) => { resolveImport = resolve; }),
    );
    const onImportMeddra = vi.fn();
    const onRefreshMeddraStatus = vi.fn(async () => ({ koCount: 5, enCount: 0, totalCount: 5 }));

    let unmount!: () => void;
    await act(async () => {
      ({ unmount } = render(
        <TestModalsHarness
          initialSettingsTab="ref"
          initialSubTab="meddra"
          onImportMeddra={onImportMeddra}
          onRefreshMeddraStatus={onRefreshMeddraStatus}
        />,
      ));
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    const meddraInput = modal.querySelector('input[type="file"][accept=".asc,.csv,.txt"]') as HTMLInputElement;
    const mockAsc = {
      name: 'llt.asc',
      text: async () => '10037844$Rash$',
    } as unknown as File;
    await act(async () => {
      fireEvent.change(meddraInput, { target: { files: [mockAsc] } });
    });
    unmount();

    await act(async () => {
      resolveImport(5);
    });

    expect(onImportMeddra).toHaveBeenCalledWith('ko', 5);
    expect(onRefreshMeddraStatus).toHaveBeenCalled();
  });

  test('completes MedDRA import when the modal unmounts while the file is still being read', async () => {
    let resolveText!: (text: string) => void;
    const fileText = new Promise<string>((resolve) => { resolveText = resolve; });
    const importSpy = vi.spyOn(tauriMeddra, 'importMeddraTextSafe').mockResolvedValue(5);
    const onImportMeddra = vi.fn();
    const onToast = vi.fn();
    const onRefreshMeddraStatus = vi.fn(async () => ({ koCount: 5, enCount: 0, totalCount: 5 }));

    let unmount!: () => void;
    await act(async () => {
      ({ unmount } = render(
        <TestModalsHarness
          initialSettingsTab="ref"
          initialSubTab="meddra"
          onImportMeddra={onImportMeddra}
          onRefreshMeddraStatus={onRefreshMeddraStatus}
          onToast={onToast}
        />,
      ));
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    const meddraInput = modal.querySelector('input[type="file"][accept=".asc,.csv,.txt"]') as HTMLInputElement;
    const mockAsc = {
      name: 'llt.asc',
      text: () => fileText,
    } as unknown as File;
    await act(async () => {
      fireEvent.change(meddraInput, { target: { files: [mockAsc] } });
    });
    unmount();

    resolveText('10037844$Rash$');
    await waitFor(() => expect(onImportMeddra).toHaveBeenCalledWith('ko', 5));

    expect(importSpy).toHaveBeenCalledWith('10037844$Rash$', 'ko');
    expect(onRefreshMeddraStatus).toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining('인덱싱했습니다'));
  });

  test('preserves last MCP registration result across SettingsModal tab switches', async () => {
    vi.spyOn(tauriSettings, 'registerMcpClientSafe').mockResolvedValue({
      configPath: 'C:/synthetic/mcp.json',
      command: 'adr-note',
    } as never);

    await act(async () => {
      render(<TestModalsHarness initialSettingsTab="mcp" />);
    });

    const modal = screen.getByTestId('detailed-settings-modal');
    await act(async () => {
      fireEvent.click(within(modal).getAllByRole('button', { name: '사용 설정 저장' })[0]);
    });
    expect(within(modal).getByText(/C:\/synthetic\/mcp\.json/)).toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: 'AI · 모델' }));
    fireEvent.click(within(modal).getByRole('button', { name: '다른 앱에서 사용 (MCP)' }));
    expect(within(modal).getByText(/C:\/synthetic\/mcp\.json/)).toBeInTheDocument();
  });
});
