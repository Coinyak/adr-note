import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriSave from '../services/tauri/save';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { createBlankCase } from '../data/seedCases';

import { getTopPolicySelect, openNewBlankInEditor, loadSamplesAndOpenFirstFromHome, syntheticProfile, seedEvaluationProfileSettings, installWorkspaceTestHooks } from './support/workspaceTestHarness';

describe('ADR Note workspace & home library integration', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

test('문서 배율은 70~200%에서 10%씩 조절되고 Ctrl+휠을 따르며 저장하지 않는다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();

    const article = document.getElementById('a4Sheet') as HTMLElement;
    const zoomButton = () => screen.getByRole('button', { name: /^현재 배율 / });
    expect(zoomButton()).toHaveTextContent('100%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: '문서 축소' }));
    expect(zoomButton()).toHaveTextContent('90%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('0.9');

    fireEvent.click(zoomButton());
    expect(zoomButton()).toHaveTextContent('100%');

    expect(fireEvent.wheel(article, { ctrlKey: true, deltaY: -120, cancelable: true })).toBe(false);
    expect(zoomButton()).toHaveTextContent('110%');
    fireEvent.wheel(article, { deltaY: -120 });
    expect(zoomButton()).toHaveTextContent('110%');

    for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole('button', { name: '문서 확대' }));
    expect(zoomButton()).toHaveTextContent('200%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('2');

    for (let i = 0; i < 14; i += 1) fireEvent.click(screen.getByRole('button', { name: '문서 축소' }));
    expect(zoomButton()).toHaveTextContent('70%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('0.7');
    expect(window.localStorage.getItem('adr_note_settings_v1') || '').not.toContain('zoom');
  });

test('문서 배율이 바뀌면 글 위 제안 레이아웃을 다시 계산한다', async () => {
    render(<App />);
    openNewBlankInEditor();
    const editor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
    editor.textContent = '가상약 A 투여 후 중단햇고 추적보고 확인.';
    fireEvent.input(editor);
    fireEvent.blur(editor);
    fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));

    const container = await screen.findByTestId('ruby-inline-editor');
    const base = container.querySelector('.hl-base') as HTMLElement;
    const rt = container.querySelector('.hl-rt') as HTMLElement;
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 400, top: 0, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}),
    });
    const baseRect = vi.spyOn(base, 'getBoundingClientRect').mockReturnValue({
      left: 120, right: 150, top: 20, bottom: 40, width: 30, height: 20, x: 120, y: 20, toJSON: () => ({}),
    });
    Object.defineProperty(rt, 'scrollWidth', { configurable: true, value: 220 });
    vi.spyOn(rt, 'getBoundingClientRect').mockReturnValue({
      left: 120, right: 340, top: 0, bottom: 16, width: 220, height: 16, x: 120, y: 0, toJSON: () => ({}),
    });

    baseRect.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '문서 확대' }));
    await waitFor(() => expect(baseRect).toHaveBeenCalled());
  });

test('쓰기 본문과 AI 초안을 갱신해도 선택하지 않은 표가 생기지 않는다', async () => {
    const reply = '```adr-update\n' + JSON.stringify({
      title: '합성 보고서', detail: '합성 기록을 정리한 초안',
      patient: { name: '합성 환자' }, opinion: '자동 의견',
      adrRows: [{ term: '어지러움' }], suspectRows: [{ drug: '가상약 A' }],
      concomRows: [{ drug: '가상약 B' }],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply, providerUsed: 'test', phiMasked: true },
    });
    try {
      let container!: HTMLElement;
      await act(async () => { ({ container } = render(<App />)); });
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '직접 쓴 합성 기록';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = 'EMR 정리해 초안 작성';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor).toHaveTextContent('합성 기록을 정리한 초안'));
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 첨삭' })); });
      expect(screen.queryByDisplayValue('합성 환자')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('어지러움')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('가상약 A')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('가상약 B')).not.toBeInTheDocument();
      expect(container.querySelector('[data-asec="opinion"]')).not.toHaveTextContent('자동 의견');
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
    } finally { send.mockRestore(); }
  });

test('A4 쓰기 설정은 AI 작성에만 쓰이며 초안을 확인한 뒤 본문에 적용한다', async () => {
    const source = '가상약을 투여한 뒤 발진을 기록했다.';
    const memo = '추적 경과는 확인 중이다.';
    const draft = '가상약 투여 후 발진을 기록했으며, 추적 경과는 확인 중이다.';
    const profile = syntheticProfile({ id: 'write-independent', criteria: '합성 평가 기준 표지' });
    seedEvaluationProfileSettings([profile], profile.id);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({
          detail: draft, title: '적용하지 않을 제목', opinion: '적용하지 않을 평가', adrRows: [{ term: '합성 평가 행' }],
        }) + '\n```',
        providerUsed: 'test',
        phiMasked: true,
      },
    });

    try {
      const { container } = render(<App />);
      await act(async () => { await Promise.resolve(); });
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor')!;
      editor.textContent = source;
      fireEvent.input(editor);

      fireEvent.click(within(sheet).getByRole('button', { name: '쓰기 설정' }));
      const settings = within(sheet).getByRole('region', { name: '쓰기 설정' });
      fireEvent.change(within(settings).getByRole('combobox', { name: '글 구성' }), { target: { value: 'prose' } });
      fireEvent.change(within(settings).getByRole('combobox', { name: '분량' }), { target: { value: 'short' } });
      fireEvent.change(within(settings).getByRole('textbox', { name: '추가 지시' }), {
        target: { value: '경과 확인 여부를 명시합니다.' },
      });
      fireEvent.click(within(settings).getByRole('button', { name: '저장' }));
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.writingSettings).toEqual({
          format: 'prose', length: 'short', instructions: '경과 확인 여부를 명시합니다.',
        });
        expect(saved.reportConfig.activeEvaluationCriteria).toBe('합성 평가 기준 표지');
      });

      fireEvent.click(within(sheet).getByRole('button', { name: 'AI 작성' }));
      const authoring = within(sheet).getByRole('region', { name: 'AI 작성' });
      expect(send).not.toHaveBeenCalled();
      fireEvent.change(within(authoring).getByRole('textbox', { name: '추가 메모 (선택)' }), { target: { value: memo } });
      fireEvent.click(within(authoring).getByRole('button', { name: '초안 만들기' }));
      expect(await within(authoring).findByText(draft)).toBeVisible();
      expect(editor).toHaveTextContent(source);
      expect(send).toHaveBeenCalledTimes(1);
      const request = send.mock.calls[0][0];
      expect(request.systemPrompt).toContain('경과 확인 여부를 명시합니다.');
      expect(request.systemPrompt).toContain('문단형');
      expect(request.systemPrompt).toContain('짧게');
      expect(request.systemPrompt).not.toContain('합성 평가 기준 표지');
      expect(request.userPrompt).toContain(source);
      expect(request.userPrompt).toContain(memo);

      fireEvent.click(within(authoring).getByRole('button', { name: '본문에 적용' }));
      await waitFor(() => expect(editor).toHaveTextContent(draft));
      expect(sheet).not.toHaveTextContent('적용하지 않을 제목');
      expect(sheet).not.toHaveTextContent('적용하지 않을 평가');
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 첨삭' })); });
      expect(within(sheet).queryByRole('button', { name: 'AI 작성' })).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('합성 평가 행')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(editor).toHaveTextContent(draft);
    } finally {
      send.mockRestore();
    }
  });

test('A4 AI 작성 중 본문을 편집하면 오래된 초안을 적용하지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"detail":"합성 초안"}\n```',
        providerUsed: 'test',
        phiMasked: true,
      },
    });

    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor')!;
      editor.textContent = '합성 본문';
      fireEvent.input(editor);
      fireEvent.click(within(sheet).getByRole('button', { name: 'AI 작성' }));
      const authoring = within(sheet).getByRole('region', { name: 'AI 작성' });
      fireEvent.click(within(authoring).getByRole('button', { name: '초안 만들기' }));
      expect(await within(authoring).findByText('합성 초안')).toBeVisible();
      expect(send.mock.calls[0][0].userPrompt).toContain('합성 본문');

      editor.textContent = '새로 직접 수정한 본문';
      fireEvent.input(editor);

      expect(within(authoring).getByRole('button', { name: '본문에 적용' })).toBeDisabled();
      expect(within(authoring).getByText('본문이 바뀌었습니다. 초안을 다시 만들어 주세요.')).toBeVisible();
      expect(editor).toHaveTextContent('새로 직접 수정한 본문');
    } finally {
      send.mockRestore();
    }
  });

test('A4 쓰기에서만 메모를 추가하고 드래그한 구절에 연결한다', async () => {
    const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    const selection = window.getSelection()!;
    try {
      const { container } = render(<App />);
      await act(async () => { await Promise.resolve(); });
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const pane = document.getElementById('docPane')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor')!;
      expect(within(pane).queryByRole('complementary', { name: '본문 메모' })).not.toBeInTheDocument();

      const addMemo = screen.getByRole('button', { name: '+메모' });
      expect(sheet).not.toContainElement(addMemo);
      fireEvent.click(addMemo);
      const notes = within(pane).getByRole('complementary', { name: '본문 메모' });
      expect(sheet).not.toContainElement(notes);
      fireEvent.change(within(notes).getByRole('textbox', { name: '메모 1' }), { target: { value: '일반 메모' } });

      const source = '앞 문장. 연결할 합성 구절. 뒤 문장.';
      editor.textContent = source;
      fireEvent.input(editor);
      const range = document.createRange();
      const start = source.indexOf('연결할 합성 구절');
      range.setStart(editor.firstChild!, start);
      range.setEnd(editor.firstChild!, start + '연결할 합성 구절'.length);
      Object.defineProperty(range, 'getBoundingClientRect', { value: () => ({
        left: 350, top: 260, width: 100, height: 20,
      }) });
      selection.removeAllRanges();
      selection.addRange(range);
      fireEvent.mouseUp(editor);

      expect(screen.getByRole('button', { name: '채팅에 추가' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
      fireEvent.change(within(notes).getByRole('textbox', { name: '메모 2' }), { target: { value: '구절에 연결한 메모' } });
      const mention = within(notes).getByRole('button', { name: '@연결할 합성 구절' });
      expect(mention).toBeVisible();
      fireEvent.click(within(notes).getByRole('region', { name: '메모 2' }));
      expect(mention).toHaveAttribute('aria-current', 'location');
      expect(within(notes).getByRole('textbox', { name: '메모 1' })).toHaveValue('일반 메모');
      expect(editor).toHaveTextContent(source);

      await waitFor(() => {
        const saved = save.mock.calls.map((call) => JSON.parse(call[3]));
        expect(saved.some((doc) => doc.writingNotes?.[1]?.text === '구절에 연결한 메모'
          && doc.writingNotes[1].anchor?.text === '연결할 합성 구절')).toBe(true);
      }, { timeout: 2500 });

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 첨삭' })); });
      expect(within(pane).queryByRole('complementary', { name: '본문 메모' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+메모' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '메모에 추가' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(within(pane).getByRole('textbox', { name: '메모 2' })).toHaveValue('구절에 연결한 메모');
    } finally {
      selection.removeAllRanges();
      save.mockRestore();
    }
  });

test('작업 중 중단 버튼이 요청을 취소하고 미완성 응답을 반영하지 않는다', async () => {
    const reply = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(({ signal }) =>
      new Promise((resolve) => signal?.addEventListener('abort', () => resolve({ ok: false, offlinePreview: false, error: '중단' }), { once: true }))
    );
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '합성 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const stop = screen.getByRole('button', { name: '작업 중단' });
      expect(stop).toHaveTextContent('■');
      fireEvent.click(stop);
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      expect(reply.mock.calls[0][0].signal?.aborted).toBe(true);
      expect(screen.queryByText(/AI 호출에 실패했습니다/)).not.toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('취소'),
      );
      const recentFlow = screen.getByRole('region', { name: '최근 리뷰 흐름' });
      expect(recentFlow).toHaveTextContent(/\d{2}:\d{2}:\d{2}/);
      expect(recentFlow).toHaveTextContent('취소');
      expect(recentFlow).toHaveTextContent('사용자가 작업을 중단했습니다.');
    } finally { reply.mockRestore(); }
  });

test('첨삭에서 띄어쓰기와 근거가 있는 임상 표현을 선택 가능한 글 위 제안으로 표시한다', async () => {
    const response = '```adr-update\n' + JSON.stringify({ edits: [
      { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' },
      { orig: '약물 보류', sugg: '가상약 A 일시 보류', type: 'clinical', desc: '본문에 기재된 약물명' },
      { orig: '본문에 없는 구절', sugg: '임의 수정', type: 'clinical' },
    ] }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const original = '합성 사례: 가상약 A 투여 후 약물 보류. 추적보고 확인.';
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      const rightPane = document.getElementById('rightPane')!;
      await waitFor(() => expect(within(rightPane).getByRole('button', { name: '추적 보고' })).toBeInTheDocument());
      expect(within(rightPane).getByRole('button', { name: '"추적보고" 의학사전 추가' })).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: '가상약 A 일시 보류' })).toBeInTheDocument();
      expect(within(rightPane).queryByRole('button', { name: '임의 수정' })).not.toBeInTheDocument();
      expect(within(rightPane).queryByRole('button', { name: /\(적용\)/ })).not.toBeInTheDocument();
      expect(editor.textContent).toBe(original);
      expect(send.mock.calls[0][0].proofread).toBe(true);
      expect(send.mock.calls[0][0].systemPrompt).toContain('원문이나 표에 없는 진단');
      const inline = screen.getByTestId('ruby-inline-editor');
      expect(screen.getByText('현재 첨삭본')).toBeInTheDocument();
      // 강조된 원문 단어 자체를 눌러도 제안을 유지한 채 즉시 적용된다.
      fireEvent.click(within(inline).getByText('추적보고'));
      expect(editor.textContent).toContain('추적 보고');
      expect(screen.getByTestId('ruby-inline-editor')).toBeInTheDocument();
      fireEvent.click(within(inline).getByRole('button', { name: '추적보고 되돌리기' }));

      fireEvent.click(within(inline).getByRole('button', { name: '추적 보고 적용' }));
      expect(editor.textContent).toContain('추적 보고');
      expect(within(rightPane).getByText('적용됨')).toBeInTheDocument();
      expect(within(rightPane).getByText('반영됨 ✓')).toBeInTheDocument();
      expect(within(rightPane.querySelector('.fix-applied-result') as HTMLElement).getByText('추적 보고')).toBeInTheDocument();
      fireEvent.click(within(inline).getByRole('button', { name: '추적보고 되돌리기' }));
      expect(within(rightPane).queryByText('적용됨')).not.toBeInTheDocument();

      // 제안 문구나 강조 단어를 누르면 적용되고, 적용된 본문을 더블클릭하면 첨삭 단계에서 직접 편집한다.
      fireEvent.click(within(inline).getByRole('button', { name: '추적 보고 적용' }));
      fireEvent.doubleClick(within(inline).getByText('추적 보고'));
      await waitFor(() => expect(screen.queryByTestId('ruby-inline-editor')).not.toBeInTheDocument());
      expect(document.activeElement).toBe(editor);
      const manuallyEdited = '합성 수정본: 가상약 A 투여 후 약물 보류. 추적 보고 확인.';
      editor.textContent = manuallyEdited;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      // 첨삭본을 고친 뒤 쓰기로 돌아가면 첨삭 전 원문을, 다시 첨삭으로 오면 수정본을 본다.
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      await waitFor(() => expect(editor.textContent).toBe(original));
      expect(screen.getByText('쓰기 원문')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      await waitFor(() => expect(editor.textContent).toBe(manuallyEdited));
      expect(screen.getByText('현재 첨삭본')).toBeInTheDocument();
      expect(editor.textContent).toBe(manuallyEdited);
    } finally { send.mockRestore(); }
  });

test('첨삭 구조화 제안을 모두 적용하면 이상반응·의심약·병용약 표를 채운다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [],
      title: '가상약 A 발진',
      patient: { name: '합성 환자', regNo: 'SYN-001', sexAge: '합성/00세', dept: '합성과', dx: '합성 기저질환' },
      adrRows: [{
        term: '전신 발진', startDate: '2026-11-25', endDate: '', outcome: '회복됨', sae: '비중대', action: '의심약 중단',
      }],
      suspectRows: [{
        drug: '가상약 A 10mg IV', dose: '10mg', freq: '1', interval: '1일', startDate: '2026-11-25', endDate: '2026-11-25', indication: '합성 적응증', action: '투여중지', rechallenge: '재투여하지 않음',
      }],
      concomRows: [{
        drug: '가상약 B 5mg PO', dose: '5mg', freq: '1', interval: '1일', startDate: '2026-11-24', endDate: '', indication: '합성 기저질환', action: '용량변경없음', note: '기저 복용약',
      }],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '2026-11-25 합성 사례: 가상약 A 10mg IV 투여 후 전신 발진. 가상약 B 5mg PO는 기저 복용 중.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));

      expect(send.mock.calls[0][0].systemPrompt).toContain('"title"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"patient"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"adrRows"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"suspectRows"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"concomRows"');
      await waitFor(() => expect(screen.getByText('보고서 제목 제안')).toBeInTheDocument());
      expect(screen.getByText('1. 환자 정보 구조화')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByText('2. 이상반응 표 (1건)')).toBeInTheDocument());
      expect(screen.getByText('5. 의심의약품 표 (1건)')).toBeInTheDocument();
      expect(screen.getByText('6. 병용의약품 표 (1건)')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /모두 적용/ }));
      expect(screen.getByLabelText('이상반응명 1')).toHaveValue('전신 발진');
      expect(screen.getByLabelText('의심약명 1')).toHaveValue('가상약 A 10mg IV');
      expect(screen.getByLabelText('병용약명 1')).toHaveValue('가상약 B 5mg PO');
      expect(container.querySelector('.a4-doc-title')).toHaveTextContent('가상약 A 발진');
      expect(screen.getByRole('textbox', { name: '성명' })).toHaveValue('합성 환자');
    } finally { send.mockRestore(); }
  });

test('명시된 의심약과 동시 투여약·처치약을 각각 제안하고 쓰기 원문을 보존한다', async () => {
    const original = '보고된 의심의약품: 가상진정제 A\n이상반응: 어지러움\n2026-10-10 검사 시 09:30 가상진정제 A 5mg IV, 가상진통제 B 50mg IV, 가상약 C 5mg IV 투여.\n09:45 어지러움 발생 후 가상처치약 D 0.3mg IV 투여, 회복 더딤. 이후 귀가함.';
    const response = '```adr-update\n' + JSON.stringify({
      edits: [{ orig: '회복 더딤', sugg: '회복이 지연됨', type: 'clinical', desc: '표현 정리' }],
      adrRows: [{ term: '어지러움', startDate: '2026-10-10', outcome: '모름' }],
      suspectRows: [{ drug: '가상진정제 A', dose: '5mg' }],
      concomRows: [{ drug: '가상진통제 B', dose: '50mg' }, { drug: '가상약 C', dose: '5mg' }, { drug: '가상처치약 D', dose: '0.3mg' }],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      expect(send.mock.calls[0][0].systemPrompt).toContain('보고된 의심의약품이 명시되면');
      expect(await screen.findByText('6. 병용의약품 표 (3건)')).toBeInTheDocument();
      expect(screen.queryByDisplayValue('가상진정제 A')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /모두 적용/ }));
      expect(screen.getByLabelText('이상반응명 1')).toHaveValue('어지러움');
      expect(screen.getByLabelText('의심약명 1')).toHaveValue('가상진정제 A');
      expect(screen.getByLabelText('병용약명 1')).toHaveValue('가상진통제 B');
      expect(screen.getByLabelText('병용약명 2')).toHaveValue('가상약 C');
      expect(screen.getByLabelText('병용약명 3')).toHaveValue('가상처치약 D');
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(editor.textContent).toBe(original);
      expect(document.getElementById('a4Sheet')).toHaveClass('blank-mode', 'hide-meta');
    } finally { send.mockRestore(); }
  });

test('AI가 쓰기 단계에서 만든 초안도 첨삭 뒤 쓰기 원문으로 유지한다', async () => {
    const draft = 'AI 합성 초안입니다. 추적보고 확인.';
    const writeResponse = '```adr-update\n' + JSON.stringify({ title: 'AI 합성 초안', detail: draft }) + '\n```';
    const proofreadResponse = '```adr-update\n' + JSON.stringify({
      edits: [{ orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' }],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: writeResponse, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValueOnce({ ok: true, data: { reply: proofreadResponse, providerUsed: 'test', phiMasked: true } });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = 'EMR 정리해 초안 작성';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      await waitFor(() => expect(editor.textContent).toBe(draft));

      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      const inline = await screen.findByTestId('ruby-inline-editor');
      fireEvent.click(within(inline).getByRole('button', { name: '추적 보고 적용' }));
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      await waitFor(() => expect(editor.textContent).toBe(draft));
      expect(screen.getByText('쓰기 원문')).toBeInTheDocument();
    } finally { send.mockRestore(); }
  });

test('리뷰 응답이 상세내용을 다시 작성해도 쓰기 원문은 바뀌지 않는다', async () => {
    const reviewResponse = '```adr-update\n' + JSON.stringify({
      detail: 'AI가 리뷰에서 바꾼 본문',
      opinion: '합성 검토의견',
      patient: { name: '합성 환자' },
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: reviewResponse, providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const original = '합성 리뷰 원문: 가상약 A 투여 후 발진이 발생했다.';
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const toolbar = screen.getByRole('toolbar', { name: '문서 서식' }).parentElement!;
      await waitFor(() => expect(within(toolbar).getByRole('button', { name: '다시 리뷰' })).toBeEnabled());
      expect(editor.textContent).toBe(original);

      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      await waitFor(() => expect(editor.textContent).toBe(original));
      expect(screen.getByText('쓰기 원문')).toBeInTheDocument();
      expect(document.getElementById('a4Sheet')).toHaveClass('hide-meta', 'hide-opinion');
    } finally { send.mockRestore(); }
  });

test('가벼운 채팅(hi)에서는 A4 아우라가 켜지지 않고, 첨삭 실행 시에만 A4 아우라가 활성화된다', async () => {
    const resolvers: Array<(value: tauriAi.LlmChatSafeResult) => void> = [];
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { resolvers.push(resolve); }),
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const documentBody = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      documentBody.textContent = '합성 본문입니다.';
      fireEvent.input(documentBody);
      fireEvent.blur(documentBody);

      (container.querySelector('#chatInput') as HTMLDivElement).textContent = 'hi';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      await waitFor(() => expect(container.querySelector('.a4-work-status')).toBeInTheDocument());
      expect(container.querySelector('[data-testid="a4-ai-aura"]')).not.toBeInTheDocument();
      expect(container.querySelector('.a4-sheet')).not.toHaveClass('is-ai-aura-active');

      await act(async () => {
        resolvers[0]({ ok: true, data: { reply: '안녕하세요.', providerUsed: 'test', phiMasked: true } });
      });
      await waitFor(() => expect(container.querySelector('.a4-work-status')).not.toBeInTheDocument());

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const editAura = await waitFor(() => {
        const element = container.querySelector('[data-testid="a4-ai-aura"]');
        expect(element).toBeInTheDocument();
        return element as HTMLElement;
      });
      expect(editAura).toHaveAttribute('data-aura-activity', 'edit');
      expect(container.querySelector('.a4-sheet')).toHaveClass('is-ai-aura-active');

      await act(async () => {
        resolvers[1]({ ok: true, data: { reply: '첨삭 완료\n```adr-update\n{}\n```', providerUsed: 'test', phiMasked: true } });
      });
      await waitFor(() => expect(container.querySelector('[data-testid="a4-ai-aura"]')).not.toBeInTheDocument());
      expect(container.querySelector('.a4-sheet')).not.toHaveClass('is-ai-aura-active');
    } finally {
      send.mockRestore();
    }
  });

test('renders 7-section KAERS A4 workspace with 한글(숫자) MedDRA and official KAERS dropdowns', async () => {
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();

    expect(screen.getByText('1. 환자 정보')).toBeInTheDocument();
    expect(screen.getByText('2. 이상반응')).toBeInTheDocument();
    expect(screen.getByText('5. 의심의약품')).toBeInTheDocument();
    expect(screen.getByText('6. 병용의약품')).toBeInTheDocument();

    expect(screen.getAllByText('주입관련반응(10051792)').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('다발성골수종(10028228)').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/MedDRA 10051792/i)).not.toBeInTheDocument();

    const suspectSection = screen.getByTestId('sec-suspect');
    const actionSelect = within(suspectSection).getByLabelText('의심약 투여 조치 0') as HTMLSelectElement;
    const rechallengeSelect = within(suspectSection).getByLabelText('의심약 재투여 여부 0') as HTMLSelectElement;
    expect(actionSelect.value).toBe('용량변경없음');
    expect(rechallengeSelect.value).toBe('재투여함 - 재발 안됨');
  });

test('strict 로컬 폴백도 backend와 같은 EMR 주의 경고 안내를 표시한다', async () => {
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => {
        expect(within(rightPane).getByText('주의 경고 라벨 등록 검토 (보수적 규제 기준)')).toBeInTheDocument();
      });
    } finally {
      evaluate.mockRestore();
    }
  });

test('첨삭 단계는 선택지 질문으로 모호한 제품명을 반영해 재첨삭하고 본문 정리 제안을 원문 보존 하에 개별 적용·되돌리기 한다', async () => {
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n' + JSON.stringify({
            edits: [
              { orig: '합성진통약오타', sugg: '합성진통서방정 세미', type: 'spell', desc: '하단 처방 기준 제품명 교정' },
            ],
            revisedDetail: '2026-11-26 합성진통서방정 세미 투약 후 어지러움 및 발한이 발생하여 투여를 중단하였다.',
            questions: [
              {
                question: '상단 의심약 표기와 본문 처방 중 어떤 제품명이 맞나요?',
                reason: '상단은 약식 표기(합성진통)이고 하단 투약기록은 합성진통서방정 세미입니다.',
                options: [
                  { label: '합성진통서방정 세미', value: '합성진통서방정 세미', replaceOrig: '합성진통', target: 'suspect' },
                  { label: '합성진통정', value: '합성진통정', replaceOrig: '합성진통', target: 'suspect' },
                ],
              },
            ],
            suspectRows: [
              {
                drug: '합성진통',
                dose: '1',
                freq: '1',
                interval: '1',
                startDate: '2026-11-26',
                endDate: '2026-11-26',
                indication: '통증',
                action: '투여중지',
                rechallenge: '재투여하지 않음',
              },
            ],
          }) + '\n```',
          providerUsed: 'OpenAI',
          phiMasked: true,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n' + JSON.stringify({
            edits: [],
            questions: [],
            suspectRows: [
              {
                drug: '합성진통서방정 세미',
                dose: '1',
                freq: '1',
                interval: '1',
                startDate: '2026-11-26',
                endDate: '2026-11-26',
                indication: '통증',
                action: '투여중지',
                rechallenge: '재투여하지 않음',
              },
            ],
          }) + '\n```',
          providerUsed: 'OpenAI',
          phiMasked: true,
        },
      });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const originalEmr = '의심약: 합성진통 (합성진통약오타)\n# 2026-11-26 투약\n합성진통서방정 세미 1T PO 복용 후 어지럼';
      editor.textContent = originalEmr;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const rightExpand = await within(rightPane).findByRole('button', { name: '확인 질문 1건 (선택·응답 0/1) 펼치기' });
      expect(rightExpand).toHaveAttribute('aria-expanded', 'false');
      expect(within(rightPane).getByText('상단 의심약 표기와 본문 처방 중 어떤 제품명이 맞나요?')).not.toBeVisible();
      fireEvent.click(rightExpand);
      const rightQuestions = rightPane.querySelector('.edit-questions') as HTMLElement;
      expect(await within(rightQuestions).findByRole('button', { name: '합성진통서방정 세미' })).toBeVisible();
      expect(within(rightPane).getByText('상단 의심약 표기와 본문 처방 중 어떤 제품명이 맞나요?')).toBeVisible();
      const dock = container.querySelector('.a4-clarification-dock') as HTMLElement;
      expect(dock).not.toBeNull();
      expect(within(dock).queryByRole('button', { name: '질문 펼치기' })).not.toBeInTheDocument();
      expect(within(dock).getByRole('button', { name: '질문 접기' })).toBeInTheDocument();
      expect(within(dock).getByText('1/1')).toBeInTheDocument();
      fireEvent.click(within(dock).getByRole('button', { name: '직접 입력' }));
      const draft = within(dock).getByRole('textbox', { name: /직접 입력/ });
      fireEvent.change(draft, { target: { value: '합성 답변 초안' } });
      fireEvent.click(within(dock).getByRole('button', { name: '질문 접기' }));
      expect(within(dock).queryByRole('textbox', { name: /직접 입력/ })).not.toBeInTheDocument();
      expect(within(dock).getByRole('button', { name: '질문 펼치기' })).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(within(dock).getByRole('button', { name: '질문 펼치기' }));
      expect(within(dock).getByRole('textbox', { name: /직접 입력/ })).toHaveValue('합성 답변 초안');
      expect(within(rightPane).getByText('본문 정리 제안 (EMR → ADR 보고서)')).toBeInTheDocument();

      // 모두 적용은 본문 정리 제안을 자동으로 덮어쓰지 않고 구절/표 제안만 적용한다
      fireEvent.click(within(rightPane).getByRole('button', { name: /모두 적용/ }));
      expect(within(rightPane).getByRole('button', { name: '정리본 적용' })).toBeInTheDocument();
      const a4Sheet = container.querySelector('.a4-sheet') as HTMLElement;
      expect(within(a4Sheet).getByText(/5\. 의심의약품/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const reviewGate = screen.getByRole('dialog', { name: '리뷰 전 확인' });
      expect(reviewGate).toBeInTheDocument();
      expect(chat).toHaveBeenCalledTimes(1);
      const beforeAnswer = container.querySelector('[data-asec="detail"] .a4-editor')?.textContent;
      fireEvent.click(within(reviewGate).getByRole('button', { name: '합성진통서방정 세미' }));
      expect(within(reviewGate).getByRole('button', { name: '확인 후 리뷰' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '확인 창 닫기' }));

      // 선택지 클릭 시 확정 표시 + 재첨삭 버튼 활성화
      expect(within(rightPane).getByRole('button', { name: '합성진통서방정 세미', pressed: true })).toBeInTheDocument();
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toBe(beforeAnswer);

      // 본문 정리 제안 수동 적용 -> A4 상세내용 반영, 되돌리기 시 원문 복원
      fireEvent.click(within(rightPane).getByRole('button', { name: '정리본 적용' }));
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toContain('2026-11-26 합성진통서방정 세미 투약 후');

      fireEvent.click(within(rightPane).getByRole('button', { name: '↶ 원문으로 되돌리기' }));
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toContain(originalEmr);

      // 확인한 내용 반영해 다시 첨삭 -> 사용자 확인 완료 컨텍스트 포함 재호출
      fireEvent.click(within(rightPane).getByRole('button', { name: '확인한 내용 반영해 다시 첨삭' }));
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
      expect(chat.mock.calls[1][0].userPrompt).toContain('[사용자 확인 완료]');
      expect(chat.mock.calls[1][0].userPrompt).toContain('합성진통서방정 세미');
    } finally {
      chat.mockRestore();
    }
  });

test('의심약 후보를 여러 개 선택해 저장하고 다음 질문으로 이동한다', async () => {
    const reply = {
      questions: [
        { slot: 'attribution', question: '어느 약을 의심약으로 확인했나요?', candidates: ['합성약 A', '합성약 B'],
          impact: 'grade', whyItMatters: '의심약을 확인해야 약물별로 평가할 수 있습니다.',
          evidenceQuote: '합성약 A와 합성약 B 투여 중 발진이 발생했다.' },
        { slot: 'rechallenge', question: '두 약을 다시 투여했나요?', options: ['재투여함', '재투여하지 않음'] },
      ],
      suspectRows: [{ drug: '합성약 A' }],
      concomRows: [{ drug: '합성약 B' }],
    };
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true, data: { reply: '```adr-update\n' + JSON.stringify(reply) + '\n```', providerUsed: '합성 제공자', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = reply.questions[0].evidenceQuote!;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(getDock()).not.toBeNull());
      const expandDock = within(getDock()).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      await waitFor(() => expect(within(getDock()).getByText('1/2')).toBeInTheDocument());
      const dock = getDock();
      const pane = document.getElementById('rightPane') as HTMLElement;
      const detailBefore = container.querySelector('[data-asec="detail"] .a4-editor')?.textContent;

      expect(within(dock).getByRole('link', { name: 'WHO-UMC 인과성 평가' })).toBeInTheDocument();
      expect(within(within(dock).getByRole('button', { name: '직접 입력' })).getByText('3')).toBeInTheDocument();
      expect(within(pane).queryByText(/5. 의심의약품 표|6. 병용의약품 표/)).not.toBeInTheDocument();
      fireEvent.click(within(dock).getByRole('button', { name: '합성약 A' }));
      fireEvent.click(within(dock).getByRole('button', { name: '합성약 B' }));
      expect(within(dock).queryByRole('button', { name: '다음 확인 항목' })).not.toBeInTheDocument();
      fireEvent.click(within(dock).getByRole('button', { name: '선택 저장' }));
      const rightSummary = within(pane).getByRole('button', { name: '확인 질문 2건 (선택·응답 1/2) 펼치기' });
      fireEvent.click(rightSummary);
      expect(within(pane).getByRole('button', { name: '합성약 A, 합성약 B', pressed: true })).toBeVisible();
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toBe(detailBefore);
      fireEvent.click(within(dock).getByRole('button', { name: '다음 확인 항목' }));
      expect(within(dock).getByText('2/2')).toBeInTheDocument();
      expect(within(dock).getByText('두 약을 다시 투여했나요?')).toBeInTheDocument();
      fireEvent.click(within(getDock()).getByRole('button', { name: '이전' }));
      expect(within(getDock()).getByText('1/2')).toBeInTheDocument();
      expect(within(getDock()).getByText('어느 약을 의심약으로 확인했나요?')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
    }
  });

test('플로팅 독 확인 질문에도 이미 반영된 답변은 반영됨 배지를 표시한다', async () => {
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({
          questions: [
            {
              question: '본문의 합성약 표기를 확인했나요?',
              options: [
                { label: '합성약 알파', value: '합성약 알파', replaceOrig: '약물 A', target: 'detail' },
              ],
            },
          ],
          suspectRows: [],
        }) + '\n```',
        providerUsed: 'OpenAI',
        phiMasked: true,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 알파 투여 후 발진이 발생했다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(getDock()).not.toBeNull());
      const expandDock = within(getDock()).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      fireEvent.click(await within(getDock()).findByRole('button', { name: '합성약 알파' }));
      expect(await within(getDock()).findByText('반영됨')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
    }
  });

test('마지막 확인 질문에 답하면 플로팅 카드에 답변 제출 버튼이 나타나고 제출 시 확인 내용을 반영해 다시 첨삭한다', async () => {
    const reply1 = {
      questions: [
        { slot: 'dechallenge', question: '합성약 투약을 중단한 뒤 증상이 호전됐나요?', options: ['호전됨', '호전 안 됨'] },
        { slot: 'rechallenge', question: '합성약을 다시 투여했나요?', options: ['재투여함', '재투여하지 않음'] },
      ],
      suspectRows: [{ drug: '합성약' }],
    };
    const reply2 = { fixes: [], questions: [], adrRows: [{ term: '발진' }], suspectRows: [{ drug: '합성약' }] };
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true, data: { reply: '```adr-update\n' + JSON.stringify(reply1) + '\n```', providerUsed: '합성 제공자', phiMasked: true },
      })
      .mockResolvedValueOnce({
        ok: true, data: { reply: '```adr-update\n' + JSON.stringify(reply2) + '\n```', providerUsed: '합성 제공자', phiMasked: true },
      });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 복용 후 발진이 발생하여 투약을 중단했다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(getDock()).not.toBeNull());
      const expandDock = within(getDock()).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      await waitFor(() => expect(within(getDock()).getByText('1/2')).toBeInTheDocument());

      fireEvent.click(within(getDock()).getByRole('button', { name: '호전됨' }));
      await waitFor(() => expect(within(getDock()).getByText('2/2')).toBeInTheDocument());

      fireEvent.click(within(getDock()).getByRole('button', { name: '재투여하지 않음' }));
      const submitBtn = await within(getDock()).findByRole('button', { name: '답변 제출 · 다시 첨삭' });
      expect(within(getDock()).getByRole('button', { name: '닫기' })).toBeInTheDocument();

      fireEvent.click(submitBtn);
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
      expect(chat.mock.calls[1][0].userPrompt).toContain('[사용자 확인 완료]');
      expect(chat.mock.calls[1][0].userPrompt).toContain('재투여하지 않음');
      const pane = within(document.getElementById('rightPane') as HTMLElement);
      fireEvent.click(await pane.findByRole('button', { name: '표·문장 모두 적용 (2)' }));
      expect(pane.getByRole('button', { name: /확인 질문 2건 \(선택·응답 2\/2\)/ })).toBeVisible();
    } finally {
      chat.mockRestore();
    }
  });

it('3단계 수정 차이 기반 AI 규칙 후보 제안 시 등급 고정 규칙을 걸러내고 평가 확인 질문 저장 및 되돌리기를 지원한다', async () => {
    const initialOpinion =
      '오구멘틴과 록소프로펜 투여 후 발진이 발생했으나 재투여 미시행 및 호전 여부 미상 사유로 Possible(가능함)로 판단된다.';
    const editedOpinion =
      '오구멘틴과 록소프로펜을 동시 중단하여 어느 약의 중단 효과인지 구분 한계가 있으며, 재투여 미시행 및 호전 여부 미상 사유로 Possible(가능함)로 평가합니다.';
    const synthCase = {
      ...createBlankCase(),
      id: 'synth_phase3_suggest',
      isBlank: false,
      lastStep: 3 as const,
      reviewedAt: '2026-12-02T00:00:00.000Z',
      title: '합성 3단계 규칙 제안 검증',
      detail: '오구멘틴과 록소프로펜 병용 후 발진, 동시 중단.',
      adrRows: [
        {
          term: '발진',
          meddra: 'Rash',
          startDate: '2026-10-18',
          endDate: '2026-10-21',
          timeNote: '',
          outcome: '알려지지 않음',
          sae: '비중대',
          action: '투여중지',
        },
      ],
      suspectRows: [
        {
          drug: '오구멘틴 625mg',
          kpicQuery: '오구멘틴',
          dose: '1정',
          doseNote: '625mg',
          freq: '3',
          interval: '1',
          startDate: '2026-10-15',
          endDate: '2026-10-19',
          indication: '감염',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
        {
          drug: '록소프로펜 60mg',
          kpicQuery: '록소프로펜',
          dose: '1정',
          doseNote: '60mg',
          freq: '3',
          interval: '1',
          startDate: '2026-10-15',
          endDate: '2026-10-19',
          indication: '통증',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
      evalSummary: {
        who: 'Possible (가능함)',
        kor: '가능함',
        naranjo: 'Possible (3점)',
        ctcae: 'Grade 2',
        conditions: [],
        kaersBox: '',
        emrBox: 'Possible (가능함)',
        doubts: [],
      },
      opinion: initialOpinion,
      showOpinion: true,
    };

    const baseCriteria = '병용 약물을 함께 기록한다.';
    const profile = syntheticProfile({
      id: 'phase3_profile_1',
      name: '내과 확인 기준',
      criteria: baseCriteria,
      policy: 'clinical',
      ending: 'concise',
    });
    seedEvaluationProfileSettings([profile], 'phase3_profile_1');
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const safeCriteriaRule = '두 약을 동시에 중단한 경우 어느 약의 중단 효과인지 구분 가능 여부를 설명에 포함합니다.';
    const llmSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply:
          '```adr-rule-suggestions\n' +
          JSON.stringify({
            suggestions: [
              {
                kind: 'criteria',
                rule: '오구멘틴은 항상 확실함(Certain)으로 고정한다.',
                rationale: '차단되어야 하는 등급 고정 규칙',
              },
              {
                kind: 'criteria',
                rule: safeCriteriaRule,
                rationale: '동시 중단 약물 구분 질문',
              },
            ],
          }) +
          '\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-luna',
        phiMasked: false,
      },
    });
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-synth_phase3_suggest');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);

      const opinionEditor = await screen.findByTestId('opinion-editor');
      fireEvent.focus(opinionEditor);
      opinionEditor.textContent = editedOpinion;
      fireEvent.blur(opinionEditor);

      fireEvent.click(await screen.findByRole('button', { name: '이 표현을 규칙으로 저장' }));
      const drawer = await screen.findByRole('region', { name: '문장 미리보기 · 규칙 저장' });

      // 결정론적 후보가 이미 표시되며, AI 후보 제안 클릭 시 안전하지 않은 등급 고정 규칙은 걸러진다
      fireEvent.click(within(drawer).getByRole('button', { name: 'AI로 규칙 후보 제안' }));
      await waitFor(() =>
        expect(within(drawer).getByRole('button', { name: new RegExp(safeCriteriaRule) })).toBeInTheDocument(),
      );
      expect(within(drawer).queryByText(/항상 확실함/)).not.toBeInTheDocument();

      fireEvent.click(within(drawer).getByRole('button', { name: new RegExp(safeCriteriaRule) }));
      const scope = within(drawer).getByRole('group', { name: '저장 범위' });
      expect(within(scope).getByRole('radio', { name: '이 보고서' })).toBeDisabled();
      expect(within(scope).getByRole('radio', { name: '현재 평가 방식' })).toBeChecked();
      expect(within(drawer).getByRole('textbox', { name: '평가 확인 질문 내용' })).toHaveValue(safeCriteriaRule);
      expect(within(drawer).getByText('저장한 질문은 다음 리뷰에서 사용합니다.')).toBeVisible();
      fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }));

      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.evaluationProfiles[0].criteria).toContain(safeCriteriaRule);
        expect(saved.reportConfig.activeEvaluationCriteria).toContain(safeCriteriaRule);
      });

      // 되돌리기로 criteria와 검토의견 원복
      fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
      expect(opinionEditor.textContent).toBe(initialOpinion);
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.evaluationProfiles[0].criteria).toBe(baseCriteria);
        expect(saved.reportConfig.activeEvaluationCriteria).toBe(baseCriteria);
      });
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

test('적용된 제안을 본문에서 직접 지운 뒤 되돌리기를 눌러도 applied 상태를 거짓으로 바꾸지 않고 알림을 띄운다', async () => {
    const base = createBlankCase();
    const fixCase = {
      ...base,
      id: 'undo_missing_target_synth',
      isBlank: false,
      lastStep: 2 as const,
      originalDetail: '투여 중단하였고 경과 관찰함.',
      detail: '투여 중단하였고 경과 관찰함.',
      fixes: [
        {
          id: 'fx_1',
          type: 'spell' as const,
          typeLabel: '맞춤법',
          orig: '중단햇고',
          sugg: '중단하였고',
          desc: '맞춤법 교정',
          applied: true,
          dictAdded: false,
          appliedTo: '중단하였고',
          offset: 3,
        },
      ],
    };
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(fixCase)]);
    try {
      const { container } = render(<App />);
      const card = await screen.findByTestId('doc-card-undo_missing_target_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      fireEvent.click(screen.getByRole('button', { name: '본문 수정' }));
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '완전히 새로 작성된 본문 내용.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '↶ 되돌리기' }));
      expect(screen.getByText('원래 문구를 찾을 수 없어 되돌리지 못했습니다.')).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: '↶ 되돌리기' })).toBeInTheDocument();
    } finally {
      load.mockRestore();
    }
  });

test('한글 IME 조합 중에는 외부 리렌더가 상세내용 편집 DOM을 덮어쓰지 않으며 blur 후 다시 입력이 반영된다', async () => {
    const imeCase = {
      ...createBlankCase(),
      id: 'ime_guard_synth',
      isBlank: false,
      lastStep: 2 as const,
      originalDetail: '초기 상세내용',
      detail: '초기 상세내용',
      pendingProposals: [
        {
          id: 'prop_detail_ime',
          kind: 'detail' as const,
          title: '본문 정리 제안',
          summary: '외부 정리본 적용',
          payload: { detail: '외부에서 반영된 정리본' },
          applied: false,
        },
      ],
    };
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(imeCase)]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({ ok: false, offlinePreview: true });
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      const card = await screen.findByTestId('doc-card-ime_guard_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;

      // 조합 중 외부 제안 적용으로 displayedDetail이 바뀌어도 조합 중인 DOM 텍스트는 덮어쓰지 않는다.
      fireEvent.focus(editor);
      fireEvent.compositionStart(editor);
      editor.textContent = 'ㄱ';
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '정리본 적용' }));
      expect(editor.textContent).toBe('ㄱ');

      // 조합 취소 등으로 compositionend 없이 blur가 발생해도 composing 상태가 해제되어 다음 입력이 실제 상태에 저장된다.
      fireEvent.blur(editor);
      editor.textContent = '복구 후 저장된 본문';
      fireEvent.input(editor);

      // 단계 이동 후 돌아와도 DOM이 아닌 저장 상태('복구 후 저장된 본문')가 유지되는지 검증한다.
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      await waitFor(() =>
        expect((container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement).textContent).toBe('복구 후 저장된 본문')
      );
    } finally {
      load.mockRestore();
      send.mockRestore();
      lookup.mockRestore();
    }
  });
});
