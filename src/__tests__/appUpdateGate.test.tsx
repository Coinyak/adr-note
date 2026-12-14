import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriSave from '../services/tauri/save';
import * as tauriSettings from '../services/tauri/settings';
import type { PersistedSettings } from '../services/tauri/settings';
import { afterEach, expect, test, vi } from 'vitest';
import { App } from '../App';

const update = { version: '9.9.9', notes: '합성 업데이트' };

const savedSettings: PersistedSettings = {
  onboardingDone: true,
  policy: 'clinical',
  chatThreads: [{
    id: 'thread_saved_synthetic',
    caseId: 'case_saved_synthetic',
    title: '기존 합성 대화',
    updatedAt: '2026-12-13',
    messages: [],
  }],
};

function mockUpdateAvailable() {
  vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValue({
    supported: true,
    configured: true,
    tokenSaved: true,
    available: update,
  });
  vi.spyOn(tauriSettings, 'installAppUpdateSafe').mockResolvedValue(undefined);
  return vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
}

async function renderAppAndFinishIntro() {
  await act(async () => { render(<App />); });
  const intro = document.getElementById('arrival');
  if (intro) await act(async () => { fireEvent.click(intro); });
  await waitFor(() => expect(screen.getByRole('heading', { name: '업데이트가 있습니다' })).toBeInTheDocument());
}

function updateButton() {
  return screen.getByRole('button', { name: /^업데이트$/ });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('update installation waits for a complete workspace load', () => {
  test('blocks installation and saving when only the dictionary read fails', async () => {
    mockUpdateAvailable();
    vi.spyOn(tauriSettings, 'readDictionarySafe').mockRejectedValue(new Error('사전 읽기 실패'));
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockResolvedValue(savedSettings);
    vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);

    await renderAppAndFinishIntro();
    const dialog = screen.getByRole('dialog', { name: '업데이트가 있습니다' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/일부 설정을 불러오지 못했습니다/);
    expect(updateButton()).toBeDisabled();
    fireEvent.click(updateButton());
    await act(async () => { await Promise.resolve(); });
    expect(tauriSettings.saveSettingsSafe).not.toHaveBeenCalled();
    expect(tauriSettings.installAppUpdateSafe).not.toHaveBeenCalled();
  });

  test('blocks installation and saving when only the document list read fails', async () => {
    mockUpdateAvailable();
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockResolvedValue(savedSettings);
    vi.spyOn(tauriSave, 'loadCasesSafe').mockRejectedValue(new Error('문서 읽기 실패'));

    await renderAppAndFinishIntro();
    const dialog = screen.getByRole('dialog', { name: '업데이트가 있습니다' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/저장된 문서를 불러오지 못했습니다/);
    expect(updateButton()).toBeDisabled();
    fireEvent.click(updateButton());
    await act(async () => { await Promise.resolve(); });
    expect(tauriSettings.saveSettingsSafe).not.toHaveBeenCalled();
    expect(tauriSettings.installAppUpdateSafe).not.toHaveBeenCalled();
  });

  test('blocks installation and saving when the settings JSON read fails', async () => {
    mockUpdateAvailable();
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockRejectedValue(new Error('설정 읽기 실패'));
    vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);

    await renderAppAndFinishIntro();
    const dialog = screen.getByRole('dialog', { name: '업데이트가 있습니다' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/저장된 설정을 불러오지 못했습니다/);
    expect(updateButton()).toBeDisabled();
    fireEvent.click(updateButton());
    await act(async () => { await Promise.resolve(); });
    expect(tauriSettings.saveSettingsSafe).not.toHaveBeenCalled();
    expect(tauriSettings.installAppUpdateSafe).not.toHaveBeenCalled();
  });

  test('shows the reference load error with retry guidance inside the update prompt', async () => {
    mockUpdateAvailable();
    vi.spyOn(tauriSettings, 'readDictionarySafe').mockRejectedValue(new Error('사전 읽기 실패'));
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockResolvedValue(savedSettings);
    vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);

    await renderAppAndFinishIntro();
    const dialog = screen.getByRole('dialog', { name: '업데이트가 있습니다' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/일부 설정을 불러오지 못했습니다/);
    expect(within(dialog).getByRole('button', { name: '문서·설정 다시 불러오기' })).toBeInTheDocument();
  });

  test('allows a normal empty workspace to update', async () => {
    const saveSettings = mockUpdateAvailable();
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockResolvedValue(savedSettings);
    vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);

    await renderAppAndFinishIntro();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(updateButton()).toBeEnabled();
    await act(async () => { fireEvent.click(updateButton()); });
    await waitFor(() => expect(tauriSettings.installAppUpdateSafe).toHaveBeenCalledWith(update.version));
    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      chatThreads: savedSettings.chatThreads,
    }));
  });

  test('retry preserves the saved conversation and a document written during the failure', async () => {
    mockUpdateAvailable();
    vi.spyOn(tauriSettings, 'readSettingsSafe')
      .mockRejectedValueOnce(new Error('설정 읽기 실패'))
      .mockResolvedValue(savedSettings);
    vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);

    await renderAppAndFinishIntro();
    expect(updateButton()).toBeDisabled();
    await act(async () => { fireEvent.click(screen.getByTestId('home-new-doc')); });
    await act(async () => {
      const title = document.querySelector('[data-placeholder="제목"]') as HTMLElement;
      title.textContent = '시작 중 새 문서';
      fireEvent.blur(title);
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '문서 목록' })); });
    expect(document.querySelectorAll('[data-testid^="doc-card-"]:not([data-testid="home-new-doc"])').length).toBe(1);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '문서·설정 다시 불러오기' })); });
    await waitFor(() => expect(updateButton()).toBeEnabled());
    expect(screen.queryByText(/저장된 설정을 불러오지 못했습니다/)).not.toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '나중에' })); });
    expect(document.querySelectorAll('[data-testid^="doc-card-"]:not([data-testid="home-new-doc"])').length).toBe(1);
  });
});
