import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { PhiConfirmModal } from '../components/PhiConfirmModal';
import type { LlmConfig, ProviderStatus } from '../types/adr';
import { isCloudPhiConfirmNeeded } from '../utils/phiMask';

const baseConfig: LlmConfig = {
  provider: 'antigravityCli',
  model: 'gemini-4-hydrogen-medium',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
};

const statuses: ProviderStatus[] = [
  { id: 'antigravityCli', label: 'Antigravity CLI', category: 'subscription_cli', installed: true, available: true, detail: '', models: ['gemini-4-hydrogen-medium'] },
  { id: 'ollamaLocal', label: 'Ollama 로컬', category: 'ollama', installed: true, available: true, detail: '', models: ['gemma3'] },
];

describe('클라우드 이미지 확인 및 로컬 가리기', () => {
  test('confirmPhiBeforeSend가 꺼져 있어도 마스킹 ON + 이미지 첨부 시 클라우드·Antigravity 확인창이 필요하다', () => {
    expect(isCloudPhiConfirmNeeded(baseConfig, statuses, false)).toBe(false);
    expect(isCloudPhiConfirmNeeded(baseConfig, statuses, true)).toBe(true);
    expect(isCloudPhiConfirmNeeded({ ...baseConfig, provider: 'openAiApi' }, statuses, true)).toBe(true);
    expect(isCloudPhiConfirmNeeded({ ...baseConfig, provider: 'ollamaLocal' }, statuses, true)).toBe(false);
    expect(isCloudPhiConfirmNeeded({ ...baseConfig, maskPhiForCloud: false }, statuses, true)).toBe(false);
  });

  test('PhiConfirmModal은 첨부 이미지 확인·가리기 UI를 렌더링하고 확인 시 이미지를 전달한다', () => {
    const onConfirm = vi.fn();
    const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8kUAAAAASUVORK5CYII=';
    render(
      <PhiConfirmModal
        mode="confirm"
        actionLabel="채팅 요청"
        providerLabel="Google Antigravity CLI"
        text="합성 환자 본문"
        patientNames={[]}
        imagesBase64={[img]}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />
    );
    const modal = screen.getByTestId('phi-confirm-modal');
    expect(within(modal).getByText('첨부 이미지 개인정보 확인 · 직접 가리기')).toBeInTheDocument();
    expect(within(modal).getByLabelText('첨부 이미지 1 개인정보 가리기')).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button', { name: '이미지 확인 · 마스킹 적용 후 전송' }));
    expect(onConfirm).toHaveBeenCalledWith([], [img]);
  });
});
