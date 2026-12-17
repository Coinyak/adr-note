import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriSave from '../services/tauri/save';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriClinical from '../services/tauri/clinical';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { createBlankCase } from '../data/seedCases';

import { openNewBlankInEditor, loadSamplesAndOpenFirstFromHome, installWorkspaceTestHooks } from './support/workspaceTestHarness';

describe('ADR Note workspace & home library integration', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

test('starts on Home Document Library with 새 문서 tile, zero lecture contamination, and navigates cleanly to/from editor', async () => {
    await act(async () => { render(<App />); });
    const home = screen.getByTestId('home-library');
    expect(home).toBeInTheDocument();
    expect(screen.getByTestId('home-new-doc')).toHaveTextContent('새 문서');
    expect(document.getElementById('workspaceGrid')).toBeNull();
    expect(screen.queryByText(/다잘렉스|Daratumumab|박OO/)).not.toBeInTheDocument();

    // Load sample cases onto Home Library and open Daratumumab card
    fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
    expect(screen.getByTestId('doc-card-c1')).toBeInTheDocument();
    expect(screen.getByTestId('doc-card-c2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('doc-card-c1').querySelector('.doc-card-open') as HTMLButtonElement);
    expect(document.getElementById('workspaceGrid')).toBeInTheDocument();
    expect(screen.getByText('1. 환자 정보')).toBeInTheDocument();

    // Return to Document Library
    fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
    expect(screen.getByTestId('home-library')).toBeInTheDocument();
    expect(document.getElementById('workspaceGrid')).toBeNull();
  });

test('opens blank document from 새 문서 and supports Ieum-style typography toolbar', async () => {
    await act(async () => { render(<App />); });
    openNewBlankInEditor();

    const sheet = document.getElementById('a4Sheet') as HTMLElement;
    expect(sheet.style.getPropertyValue('--doc-font')).toContain('Pretendard');
    expect(sheet.style.getPropertyValue('--doc-size')).toBe('13.5px');
    expect(sheet.style.getPropertyValue('--doc-lh')).toBe('1.85');
    expect(sheet.style.getPropertyValue('--doc-align')).toBe('left');

    fireEvent.change(screen.getByLabelText('글꼴'), { target: { value: 'myeongjo' } });
    fireEvent.click(screen.getByLabelText('글자 크게'));
    fireEvent.change(screen.getByLabelText('줄 간격'), { target: { value: '2.1' } });
    fireEvent.click(screen.getByLabelText('양쪽 정렬'));

    expect(sheet.style.getPropertyValue('--doc-font')).toContain('AppleMyungjo');
    expect(sheet.style.getPropertyValue('--doc-size')).toBe('14px');
    expect(sheet.style.getPropertyValue('--doc-lh')).toBe('2.1');
    expect(sheet.style.getPropertyValue('--doc-align')).toBe('justify');
  });

test('A4 메모만 있는 보고서는 목록과 예시 사례를 거쳐도 보존된다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();

    fireEvent.click(screen.getByRole('button', { name: '+메모' }));
    fireEvent.change(screen.getByRole('textbox', { name: '메모 1' }), { target: { value: '메모로 시작한 합성 보고서' } });
    fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
    expect(screen.getByTestId('home-doc-count')).toHaveTextContent('1건');

    fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
    const homeGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
    fireEvent.click(within(homeGrid).getByText('새 보고서', { exact: true }));
    expect(screen.getByRole('textbox', { name: '메모 1' })).toHaveValue('메모로 시작한 합성 보고서');
  });

test('keeps a written draft compact and reopens a text-only draft saved before lastStep', async () => {
    const legacy = { ...createBlankCase(), id: 'blank_legacy', isBlank: false, lastStep: undefined, detail: '이전 초안' };
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(legacy)]);
    try {
      const { container } = render(<App />);
      await screen.findByTestId('doc-card-blank_legacy');
      openNewBlankInEditor();
      const sheet = container.querySelector('#a4Sheet')!;
      const body = sheet.querySelector('[data-asec="detail"] .a4-editor')!;
      body.textContent = '가';
      fireEvent.compositionStart(body);
      fireEvent.input(body);
      fireEvent.compositionEnd(body);
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      expect(screen.queryByRole('button', { name: '+ 환자 정보' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+ 검토의견' })).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      });
      fireEvent.click(screen.getByRole('button', { name: '+ 검토의견' }));
      expect(sheet).not.toHaveClass('hide-opinion');
      expect(body).toHaveTextContent('가');

      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      const homeGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
      expect(within(homeGrid).getByText('가')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('doc-card-blank_legacy').querySelector('.doc-card-open')!);
      expect(container.querySelector('#a4Sheet')).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      expect(container.querySelector('[data-asec="detail"] .a4-editor')).toHaveTextContent('이전 초안');
    } finally {
      load.mockRestore();
    }
  });

test('inserts editable patient information sets and preserves values when switching sets', async () => {
    const saveCase = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    try {
      render(<App />);
      openNewBlankInEditor();
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));

      fireEvent.click(screen.getByRole('button', { name: '분석 패널' }));
      const workspace = document.getElementById('workspaceGrid')!;
      expect(workspace).toHaveClass('right-hidden');
      fireEvent.click(screen.getByRole('button', { name: '+ 환자 정보' }));
      expect(workspace).not.toHaveClass('right-hidden');
      const analysisPane = document.getElementById('rightPane')!;
      const setsPanel = within(analysisPane).getByRole('region', { name: '환자 정보 세트' });
      expect(screen.queryByRole('dialog', { name: '환자 정보 세트' })).not.toBeInTheDocument();
      fireEvent.click(within(setsPanel).getByRole('button', { name: '표 넣기' }));
      expect(within(analysisPane).queryByRole('region', { name: '환자 정보 세트' })).not.toBeInTheDocument();
      const table = screen.getByRole('table', { name: '환자 정보 표' });
      expect(within(table).getByRole('textbox', { name: '진료과' })).toHaveValue('');
      fireEvent.change(within(table).getByRole('textbox', { name: '진료과' }), { target: { value: '합성 진료과' } });

      fireEvent.click(screen.getByRole('button', { name: '세트 선택' }));
      const reporting = screen.getByRole('region', { name: '환자 정보 세트' });
      fireEvent.change(within(reporting).getByRole('combobox', { name: '사용할 세트' }), { target: { value: 'reporting' } });
      fireEvent.click(within(reporting).getByRole('button', { name: '표 넣기' }));
      expect(within(table).getByRole('textbox', { name: '등록번호' })).toHaveValue('');
      expect(within(table).getByRole('textbox', { name: '증상발현일' })).toHaveValue('');
      expect(within(table).queryByRole('textbox', { name: '주진단' })).not.toBeInTheDocument();
      expect(within(table).getByRole('textbox', { name: '진료과' })).toHaveValue('합성 진료과');

      fireEvent.click(screen.getByRole('button', { name: '+ 항목 추가' }));
      fireEvent.change(screen.getByRole('textbox', { name: '새 환자 정보 항목명' }), { target: { value: '추가 메모' } });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      expect(within(table).getByRole('textbox', { name: '추가 메모' })).toHaveValue('');

      await waitFor(() => {
        const saved = JSON.parse(saveCase.mock.calls[saveCase.mock.calls.length - 1]?.[3] || '{}');
        expect(saved.dept).toBe('합성 진료과');
        expect(saved.meta.find((field: { k: string }) => field.k === '추가 메모')?.v).toBe('');
      });
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      const homeGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
      fireEvent.click(within(homeGrid).getByText('새 보고서', { exact: true }));
      expect(screen.getByRole('textbox', { name: '진료과' })).toHaveValue('합성 진료과');
    } finally {
      saveCase.mockRestore();
    }
  });

test('saves, edits and reloads custom patient information sets without storing patient values', async () => {
    const { unmount } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 환자 정보' }));
    const setsPanel = screen.getByRole('region', { name: '환자 정보 세트' });
    fireEvent.click(within(setsPanel).getByRole('button', { name: '새 세트' }));
    const nameInput = within(setsPanel).getByRole('textbox', { name: '세트 이름' });
    const fieldsInput = within(setsPanel).getByRole('textbox', { name: '항목 이름' });
    expect(nameInput).toHaveAttribute('placeholder', '예: 외래 이상반응 보고');
    expect(fieldsInput.getAttribute('placeholder')?.split('\n')).toEqual(['예:', '성명', '진료과', '증상발현일', '보고자']);
    expect(nameInput).toHaveValue('');
    expect(fieldsInput).toHaveValue('');
    expect(within(setsPanel).getByRole('button', { name: '세트 저장' })).toBeDisabled();
    fireEvent.change(nameInput, { target: { value: '내 보고 세트' } });
    fireEvent.change(within(setsPanel).getByRole('textbox', { name: '항목 이름' }), { target: { value: '진료과\n내부 양식\n진료과' } });
    fireEvent.click(within(setsPanel).getByRole('button', { name: '세트 저장' }));
    fireEvent.click(within(setsPanel).getByRole('button', { name: '세트 편집' }));
    fireEvent.change(within(setsPanel).getByRole('textbox', { name: '항목 이름' }), { target: { value: '내부 양식\n진료과' } });
    fireEvent.click(within(setsPanel).getByRole('button', { name: '세트 저장' }));
    const select = within(setsPanel).getByRole('combobox', { name: '사용할 세트' }) as HTMLSelectElement;
    const setId = select.value;
    expect(select.selectedOptions[0]).toHaveTextContent('내 보고 세트');
    fireEvent.click(within(setsPanel).getByRole('button', { name: '표 넣기' }));
    const table = screen.getByRole('table', { name: '환자 정보 표' });
    expect(within(table).getAllByRole('rowheader').map((item) => item.textContent)).toEqual(['내부 양식', '진료과']);
    fireEvent.change(within(table).getByRole('textbox', { name: '내부 양식' }), { target: { value: '합성 입력값' } });
    const settings = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    expect(settings.patientInfoSets).toEqual([{ id: setId, name: '내 보고 세트', fields: ['내부 양식', '진료과'] }]);

    unmount();
    render(<App />);
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 환자 정보' }));
    const reopened = screen.getByRole('region', { name: '환자 정보 세트' });
    expect(await within(reopened).findByRole('option', { name: '내 보고 세트' })).toBeInTheDocument();
    fireEvent.change(within(reopened).getByRole('combobox', { name: '사용할 세트' }), { target: { value: setId } });
    fireEvent.click(within(reopened).getByRole('button', { name: '표 넣기' }));
    expect(screen.getByRole('textbox', { name: '내부 양식' })).toHaveValue('');
  });

test('리뷰를 기다리는 동안 쓰기에서 추가한 메모가 리뷰 완료 뒤에도 남는다', async () => {
    let finishReview!: (result: tauriAi.LlmChatSafeResult) => void;
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);

    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      const panel = document.getElementById('rightPane')!;
      fireEvent.click(within(panel).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      fireEvent.click(screen.getByRole('button', { name: '+메모' }));
      fireEvent.change(screen.getByRole('textbox', { name: '메모 1' }), {
        target: { value: '리뷰를 기다리며 작성한 합성 메모' },
      });

      await act(async () => {
        finishReview({
          ok: true,
          data: {
            reply: '```adr-update\n{"opinion":"리뷰에서 새로 작성한 합성 검토의견"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
      });

      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('리뷰에서 새로 작성한 합성 검토의견'));
      expect(screen.getByRole('textbox', { name: '메모 1' })).toHaveValue('리뷰를 기다리며 작성한 합성 메모');
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

test('초기 문서 목록 조회가 실패해도 설정은 반영되고 다시 불러오기로 문서를 복구한다', async () => {
    const recovered = {
      ...createBlankCase(),
      id: 'recovered_1',
      title: '재시도 복구 합성 문서',
      isBlank: false,
      detail: '다시 불러온 합성 본문',
    };
    const load = vi
      .spyOn(tauriSave, 'loadCasesSafe')
      .mockRejectedValueOnce(new Error('sqlite lock'))
      .mockResolvedValueOnce([JSON.stringify(recovered)]);

    try {
      render(<App />);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('저장된 문서를 불러오지 못했습니다.');
      const retryBtn = within(alert).getByRole('button', { name: '다시 불러오기' });
      fireEvent.click(retryBtn);

      await screen.findByTestId('doc-card-recovered_1');
      expect(screen.queryByText(/저장된 문서를 불러오지 못했습니다/)).not.toBeInTheDocument();
    } finally {
      load.mockRestore();
    }
  });

test('느린 초기 문서 로드 중 작성한 새 문서와 선택이 저장 문서 도착 후에도 보존된다', async () => {
    const savedOld = {
      ...createBlankCase(),
      id: 'startup_old',
      title: '이전 저장 문서',
      isBlank: false,
      detail: 'STARTUP_OLD',
    };
    let resolveLoad!: (rows: string[]) => void;
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockImplementationOnce(
      () => new Promise((resolve) => { resolveLoad = resolve; }),
    );

    try {
      const { container } = render(<App />);
      await waitFor(() => expect(load).toHaveBeenCalledOnce());

      openNewBlankInEditor();
      const body = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLElement;
      body.textContent = 'STARTUP_NEW';
      fireEvent.input(body);
      expect(body).toHaveTextContent('STARTUP_NEW');

      await act(async () => {
        resolveLoad([JSON.stringify(savedOld)]);
        await Promise.resolve();
      });

      expect(document.getElementById('workspaceGrid')).toBeInTheDocument();
      expect(container.querySelector('[data-asec="detail"] .a4-editor')).toHaveTextContent('STARTUP_NEW');

      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      expect(screen.getByTestId('doc-card-startup_old')).toBeInTheDocument();
      const homeGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
      expect(within(homeGrid).getByText('STARTUP_NEW')).toBeInTheDocument();
      expect(within(homeGrid).getByText('이전 저장 문서')).toBeInTheDocument();
    } finally {
      load.mockRestore();
    }
  });
});
