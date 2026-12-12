import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as tauriSettings from '../services/tauri/settings';
import { afterEach, expect, test, vi } from 'vitest';
import { UpdatePrompt, UpdateSettings } from '../components/AppUpdate';


afterEach(() => vi.restoreAllMocks());

test('confirms before installation, and waits for successful save', async () => {
  const install = vi.spyOn(tauriSettings, 'installAppUpdateSafe').mockResolvedValue(undefined);
  const save = vi.fn().mockRejectedValueOnce(new Error('저장 오류')).mockResolvedValueOnce(undefined);
  const close = vi.fn();
  render(<UpdatePrompt ready update={{ version: '1.2.3', notes: '새 버전' }} workInProgress={false} onClose={close} beforeInstall={save} />);
  expect(install).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '업데이트' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('저장 오류');
  expect(install).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '업데이트' }));
  await waitFor(() => expect(install).toHaveBeenCalledWith('1.2.3'));
});

test('postpones or blocks update during active AI work', () => {
  const close = vi.fn();
  const install = vi.spyOn(tauriSettings, 'installAppUpdateSafe');
  render(<UpdatePrompt ready update={{ version: '1.2.3', notes: '' }} workInProgress onClose={close} beforeInstall={vi.fn()} />);
  expect(screen.getByRole('button', { name: '업데이트' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '나중에' }));
  expect(close).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
});

test('validates and saves token only on user action and shows update without installing it', async () => {
  vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValueOnce({ supported: true, configured: true, tokenSaved: false, available: null })
    .mockResolvedValueOnce({ supported: true, configured: true, tokenSaved: true, available: { version: '1.2.3', notes: '' } });
  const save = vi.spyOn(tauriSettings, 'saveUpdateTokenSafe').mockResolvedValue(undefined);
  const found = vi.fn();
  render(<UpdateSettings onAvailable={found} />);
  await screen.findByText('GitHub 미연결');
  fireEvent.change(screen.getByLabelText('GitHub 업데이트 토큰'), { target: { value: 'synthetic-token' } });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /^연결$/ }));
  await waitFor(() => expect(found).toHaveBeenCalledWith({ version: '1.2.3', notes: '' }));
  expect(save).toHaveBeenCalledWith('synthetic-token');
  expect(screen.getByLabelText('GitHub 업데이트 토큰')).toHaveValue('');
});

test('shows expired-token error while allowing the connection to be removed', async () => {
  vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValue({ supported: true, configured: true, tokenSaved: true, available: null, error: 'GitHub 업데이트 조회 실패 (HTTP 401)' });
  const save = vi.spyOn(tauriSettings, 'saveUpdateTokenSafe').mockResolvedValue(undefined);
  render(<UpdateSettings onAvailable={vi.fn()} />);
  expect(await screen.findByRole('status')).toHaveTextContent('HTTP 401');
  fireEvent.click(screen.getByRole('button', { name: '연결 해제' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(''));
});

test('does not allow installation before existing workspace data is loaded', () => {
  render(<UpdatePrompt ready={false} update={{ version: '1.2.3', notes: '' }} workInProgress={false} onClose={vi.fn()} beforeInstall={vi.fn()} />);
  expect(screen.getByRole('button', { name: '업데이트' })).toBeDisabled();
  expect(screen.getByText(/기존 문서와 설정을 불러온 뒤/)).toBeInTheDocument();
});
