import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    expect(
      isCloudPhiConfirmNeeded(
        { ...baseConfig, provider: 'auto', fallbackOrder: ['codexCli', 'ollamaLocal'] },
        [
          { id: 'codexCli', label: 'Codex CLI', category: 'subscription_cli', installed: true, available: true, detail: '', models: [] },
          statuses[1],
        ],
        true
      )
    ).toBe(false);
    expect(
      isCloudPhiConfirmNeeded(
        { ...baseConfig, provider: 'auto', fallbackOrder: ['codexCli', 'antigravityCli'] },
        [
          { id: 'codexCli', label: 'Codex CLI', category: 'subscription_cli', installed: true, available: true, detail: '', models: [] },
          statuses[0],
        ],
        true
      )
    ).toBe(true);
  });

  test('대기 중인 요청이 바뀌면 이전 이미지 가림 영역을 초기화하고, 가림 내보내기 실패 시 전송을 중단한다', async () => {
    const onConfirm = vi.fn();
    const img1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8kUAAAAASUVORK5CYII=';
    const img2 = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const { rerender } = render(
      <PhiConfirmModal
        mode="confirm"
        actionLabel="요청 1"
        providerLabel="Google Antigravity CLI"
        text="첫 번째 본문"
        patientNames={[]}
        imagesBase64={[img1]}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />
    );
    const canvas = screen.getByLabelText('첨부 이미지 1 개인정보 가리기');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const imgEl = screen.getByAltText('첨부 이미지 1');
    Object.defineProperty(imgEl, 'naturalWidth', { configurable: true, value: 100 });
    Object.defineProperty(imgEl, 'naturalHeight', { configurable: true, value: 100 });
    fireEvent.load(imgEl);

    const pointer = (type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number, clientY: number) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY });
      Object.defineProperty(ev, 'pointerId', { value: 1 });
      fireEvent(canvas, ev);
    };
    pointer('pointerdown', 10, 10);
    pointer('pointermove', 60, 60);
    pointer('pointerup', 60, 60);
    await waitFor(() => expect(screen.getByRole('button', { name: '가림 초기화' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: '이미지 확인 · 마스킹 적용 후 전송' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('가린 영역을 이미지에 적용하지 못해 전송을 중단했습니다.');

    rerender(
      <PhiConfirmModal
        mode="confirm"
        actionLabel="요청 2"
        providerLabel="Google Antigravity CLI"
        text="두 번째 본문"
        patientNames={[]}
        imagesBase64={[img2]}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '가림 초기화' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '이미지 확인 · 마스킹 적용 후 전송' }));
    expect(onConfirm).toHaveBeenCalledWith([], [img2]);
  });

  test('여러 줄 주소 미리보기는 한 원문에서 범위를 모아 모든 줄과 투약량 구분자를 보존한다', async () => {
    const text = '주소: 가상특별시 합성대로 123번길 45 101동 202호\n거주지: 가상시 모의로 9 / 투약량: 50mg';
    const { container } = render(
      <PhiConfirmModal mode="preview" text={text} patientNames={[]} onCancel={vi.fn()} />
    );
    const previewText = () => container.querySelector('pre')?.textContent;
    await waitFor(() =>
      expect(previewText()).toBe('주소: [ADDRESS_1]\n거주지: [ADDRESS_2] / 투약량: 50mg')
    );
    expect(previewText()).not.toContain('모의로');
    expect(previewText()).not.toContain('101동');
    expect(previewText()).toContain('/ 투약량: 50mg');
  });

  test.each([
    {
      label: 'slashes',
      text: '주소: 가상시 합성로 12 / 연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg',
      expected: '주소: [ADDRESS_1] / 연락처: [PHONE_1] / 거주지: [ADDRESS_2] / 투약량: 50mg',
    },
    {
      label: 'commas',
      text: '주소: 가상시 합성로 12, 연락처: 010-0000-0000, 거주지: 모의시 예제로 34 101동 202호, 투약량: 50mg',
      expected: '주소: [ADDRESS_1], 연락처: [PHONE_1], 거주지: [ADDRESS_2], 투약량: 50mg',
    },
    {
      label: 'semicolons',
      text: '주소: 가상시 합성로 12; 연락처: 010-0000-0000; 거주지: 모의시 예제로 34 101동 202호; 투약량: 50mg',
      expected: '주소: [ADDRESS_1]; 연락처: [PHONE_1]; 거주지: [ADDRESS_2]; 투약량: 50mg',
    },
    {
      label: 'vertical bars',
      text: '주소: 가상시 합성로 12 | 연락처: 010-0000-0000 | 거주지: 모의시 예제로 34 101동 202호 | 투약량: 50mg',
      expected: '주소: [ADDRESS_1] | 연락처: [PHONE_1] | 거주지: [ADDRESS_2] | 투약량: 50mg',
    },
    {
      label: 'slashes without spaces',
      text: '주소: 가상시 합성로 12/연락처: 010-0000-0000/거주지: 모의시 예제로 34 101동 202호/투약량: 50mg',
      expected: '주소: [ADDRESS_1]/연락처: [PHONE_1]/거주지: [ADDRESS_2]/투약량: 50mg',
    },
    {
      label: 'a newline and a second address on the same line',
      text: '주소: 가상시 합성로 12\n연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg',
      expected: '주소: [ADDRESS_1]\n연락처: [PHONE_1] / 거주지: [ADDRESS_2] / 투약량: 50mg',
    },
  ])('미리보기는 $label 조합에서 같은 줄의 두 주소를 모두 가린다', async ({ text, expected }) => {
    const { container } = render(
      <PhiConfirmModal mode="preview" text={text} patientNames={[]} onCancel={vi.fn()} />
    );
    const previewText = () => container.querySelector('pre')?.textContent;
    await waitFor(() => expect(previewText()).toBe(expected));
    for (const leaked of ['가상시', '합성로', '모의시', '예제로', '101동', '202호', '010-0000-0000']) {
      expect(previewText(), `leaked ${leaked}`).not.toContain(leaked);
    }
    expect(previewText()).toContain('투약량: 50mg');
  });

  test('PhiConfirmModal은 첨부 이미지 확인·가리기 UI를 렌더링하고 확인 시 이미지를 전달한다', async () => {
    const onConfirm = vi.fn();
    const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8kUAAAAASUVORK5CYII=';
    await act(async () => {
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
    });
    const modal = screen.getByTestId('phi-confirm-modal');
    expect(within(modal).getByText('첨부 이미지 개인정보 확인 · 직접 가리기')).toBeInTheDocument();
    expect(within(modal).getByLabelText('첨부 이미지 1 개인정보 가리기')).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button', { name: '이미지 확인 · 마스킹 적용 후 전송' }));
    expect(onConfirm).toHaveBeenCalledWith([], [img]);
  });
});
