import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Modals, type SettingsMode, type SettingsTab } from '../components/Modals';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriMeddra from '../services/tauri/meddra';
import * as tauriSettings from '../services/tauri/settings';
import type { EvaluationProfile, LlmConfig, ReportConfig } from '../types/adr';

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
  onApplyEvaluationConfig = vi.fn(() => {}),
  onExtractRulesFromLongText,
  onToast = vi.fn(() => {}),
  closeModalSpy = vi.fn(() => {}),
}: {
  initialActiveModal?: string | null;
  initialSettingsMode?: SettingsMode;
  initialSettingsTab?: SettingsTab;
  initialSubTab?: string;
  initialReportConfig?: ReportConfig;
  onApplyEvaluationConfig?: (draft: React.ComponentProps<typeof Modals>['onApplyEvaluationConfig'] extends (d: infer D) => void ? D : never) => void;
  onExtractRulesFromLongText?: React.ComponentProps<typeof Modals>['onExtractRulesFromLongText'];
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
      setLlmConfig={setLlmConfig}
      providerStatuses={[]}
      onRefreshProviders={vi.fn(async () => {})}
      customDict={[]}
      setCustomDict={vi.fn()}
      userRefs={[]}
      setUserRefs={vi.fn()}
      pathBCases={[]}
      setPathBCases={vi.fn()}
      meddraStatus={{ koCount: 0, enCount: 0, totalCount: 0 }}
      onRefreshMeddraStatus={vi.fn(async () => null)}
      onImportMeddra={vi.fn()}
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
    fireEvent.change(within(modal).getByRole('textbox', { name: '수정할 평가 기준' }), {
      target: { value: '적용까지 할 기준' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '저장 후 적용' }));
    expect(onApplyEvaluationConfig).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 'prof_1',
      criteria: '적용까지 할 기준',
      policy: 'strict',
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
    const longInput = within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' });
    fireEvent.change(longInput, { target: { value: '중단 후 호전 여부가 불명확하면 미상으로 둡니다. '.repeat(4) } });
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
});
