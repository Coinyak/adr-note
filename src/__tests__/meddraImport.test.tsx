import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as tauriMeddra from '../services/tauri/meddra';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Modals } from '../components/Modals';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';

import type { LlmConfig } from '../types/adr';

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

function renderMeddraModal(overrides: Partial<React.ComponentProps<typeof Modals>> = {}) {
  const onImportMeddra = vi.fn();
  const onRefreshMeddraStatus = vi.fn(async () => null);
  const onApplyMeddraTerm = vi.fn();
  const onToast = vi.fn();
  const closeModal = vi.fn();

  render(
    <Modals
      onUpdateAvailable={vi.fn()}
      activeModal="ref"
      evalTab="who"
      setEvalTab={vi.fn()}
      settingsMode="detailed"
      setSettingsMode={vi.fn()}
      settingsTab="ref"
      setSettingsTab={vi.fn()}
      subTab="meddra"
      setSubTab={vi.fn()}
      closeModal={closeModal}
      onFinishOnboarding={vi.fn()}
      onSkipOnboarding={vi.fn()}
      curCase={createBlankCase()}
      policy="clinical"
      onChangePolicy={vi.fn()}
      onApplyEvaluationConfig={vi.fn()}
      reportConfig={DEFAULT_REPORT_CONFIG}
      setReportConfig={vi.fn()}
      llmConfig={baseLlmConfig}
      setLlmConfig={vi.fn()}
      providerStatuses={[]}
      onRefreshProviders={vi.fn(async () => {})}
      customDict={[]}
      setCustomDict={vi.fn()}
      userRefs={[]}
      setUserRefs={vi.fn()}
      pathBCases={[]}
      setPathBCases={vi.fn()}
      meddraStatus={{ koCount: 0, enCount: 0, totalCount: 0 }}
      onRefreshMeddraStatus={onRefreshMeddraStatus}
      onImportMeddra={onImportMeddra}
      onApplyMeddraTerm={onApplyMeddraTerm}
      onCopyText={vi.fn()}
      onToast={onToast}
      {...overrides}
    />,
  );

  return { onImportMeddra, onRefreshMeddraStatus, onApplyMeddraTerm, onToast, closeModal };
}

function makeSyntheticFile(name: string, content: string): File {
  const file = new File([content], name, { type: 'text/plain' });
  if (typeof file.text !== 'function') {
    Object.defineProperty(file, 'text', { value: async () => content });
  }
  return file;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MedDRA import modal', () => {
  test('shows persisted per-language counts when opened and refreshes status', () => {
    const { onRefreshMeddraStatus } = renderMeddraModal({
      meddraStatus: { koCount: 72731, enCount: 72731, totalCount: 145462 },
    });

    const statusBar = screen.getByTestId('meddra-status-bar');
    expect(statusBar).toHaveTextContent('로컬 인덱스 준비됨 · 총 145,462건 (한국어 72,731건 · 영문 72,731건)');
    expect(onRefreshMeddraStatus).toHaveBeenCalledTimes(1);
  });

  test('shows loading state while indexing and retains persistent success banner with filename and count', async () => {
    let resolveImport!: (count: number) => void;
    vi.spyOn(tauriMeddra, 'importMeddraTextSafe').mockReturnValueOnce(
      new Promise<number>((resolve) => {
        resolveImport = resolve;
      }),
    );

    const { onImportMeddra, onRefreshMeddraStatus, onToast } = renderMeddraModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    const syntheticAsc = '10051792$주입관련반응$10051792$$$$$$$Y$\n';
    fireEvent.change(fileInput, { target: { files: [makeSyntheticFile('llt_ko.asc', syntheticAsc)] } });

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('“llt_ko.asc” (한국어 (ko)) 인덱싱 중…');
    });
    expect(fileInput).toBeDisabled();
    expect(screen.getByLabelText('MedDRA 언어')).toBeDisabled();

    resolveImport(1);

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('업로드 완료: “llt_ko.asc” · 한국어 (ko) 1건 인덱싱됨');
    });
    expect(fileInput).not.toBeDisabled();
    expect(onImportMeddra).toHaveBeenCalledWith('ko', 1);
    expect(onRefreshMeddraStatus).toHaveBeenCalledTimes(2);
    expect(onToast).toHaveBeenCalledWith('MedDRA KO 1건을 인덱싱했습니다.');
  });

  test('shows persistent error alert banner when Tauri import rejects', async () => {
    vi.spyOn(tauriMeddra, 'importMeddraTextSafe').mockRejectedValueOnce(new Error('SQLite 잠금 오류'));

    const { onImportMeddra, onToast } = renderMeddraModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const syntheticAsc = '10028813$Nausea$10028813$$$$$$$Y$\n';

    fireEvent.change(fileInput, { target: { files: [makeSyntheticFile('llt_en.asc', syntheticAsc)] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('업로드 실패 (llt_en.asc): SQLite 잠금 오류');
    });
    expect(onImportMeddra).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith('MedDRA 임포트 실패: SQLite 잠금 오류');
  });

  test('shows persistent error alert banner when file contains zero valid Current(Y) rows', async () => {
    vi.spyOn(tauriMeddra, 'importMeddraTextSafe').mockResolvedValueOnce(null);

    const { onImportMeddra, onToast } = renderMeddraModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [makeSyntheticFile('invalid.csv', 'bad,header\n1,2\n')] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('업로드 실패 (invalid.csv): 유효한 MedDRA Current(Y) 행을 찾지 못했습니다.');
    });
    expect(onImportMeddra).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith('유효한 MedDRA 행을 찾지 못했습니다.');
  });

  test('searches MedDRA terms and applies selected term to the case', async () => {
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValueOnce([
      { code: '10028813', term: '구역', ptCode: '', currency: 'Y', lang: 'ko' },
      { code: '10028813', term: 'Nausea', ptCode: '', currency: 'Y', lang: 'en' },
    ]);

    const { onApplyMeddraTerm, closeModal } = renderMeddraModal();
    const searchInput = screen.getByLabelText('MedDRA 용어 검색');
    fireEvent.change(searchInput, { target: { value: '10028813' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => {
      expect(screen.getByText('구역(10028813)')).toBeInTheDocument();
      expect(screen.getByText('Nausea(10028813)')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: '사례 적용' })[0]);
    expect(onApplyMeddraTerm).toHaveBeenCalledWith('구역', '10028813');
    expect(closeModal).toHaveBeenCalledTimes(1);
  });

  test('ignores a late response from an earlier search', async () => {
    let resolveFirst!: (hits: tauriMeddra.MeddraSearchHit[]) => void;
    let resolveSecond!: (hits: tauriMeddra.MeddraSearchHit[]) => void;
    vi.spyOn(tauriMeddra, 'searchMeddraSafe')
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));

    renderMeddraModal();
    const searchInput = screen.getByLabelText('MedDRA 용어 검색');
    fireEvent.change(searchInput, { target: { value: '구역' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    fireEvent.change(searchInput, { target: { value: 'Nausea' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    await act(async () => {
      resolveSecond([{ code: '10028813', term: 'Nausea', ptCode: '', currency: 'Y', lang: 'en' }]);
    });
    await act(async () => {
      resolveFirst([{ code: '10000001', term: '구역', ptCode: '', currency: 'Y', lang: 'ko' }]);
    });

    expect(screen.getByText('Nausea(10028813)')).toBeInTheDocument();
    expect(screen.queryByText('구역(10000001)')).not.toBeInTheDocument();
  });

  test('shows the no-match hint only after the search response arrives', async () => {
    let resolveSearch!: (hits: tauriMeddra.MeddraSearchHit[]) => void;
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockReturnValueOnce(
      new Promise((resolve) => { resolveSearch = resolve; }),
    );

    renderMeddraModal();
    const searchInput = screen.getByLabelText('MedDRA 용어 검색');
    fireEvent.change(searchInput, { target: { value: '없는용어' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));

    expect(screen.queryByText('일치하는 MedDRA 용어가 없습니다.')).not.toBeInTheDocument();

    await act(async () => {
      resolveSearch([]);
    });

    expect(screen.getByText('일치하는 MedDRA 용어가 없습니다.')).toBeInTheDocument();
  });
});
