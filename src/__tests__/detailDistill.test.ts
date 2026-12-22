import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { App } from '../App';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriAi from '../services/tauri/ai';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriSave from '../services/tauri/save';
import type { AdrCase } from '../types/adr';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { auditDetailH1Coverage, classifyDetailSource, sanitizeClinicalDetail } from '../utils/detailDistill';
import { installWorkspaceTestHooks } from './support/workspaceTestHarness';

const RAW_EMR = [
  '외래경과 작성과: 내과 (2026-03-12)',
  'S] 주호소: 2026-03-05 전신 발진',
  'O] BP 120/80, BT 38.2',
  'A] 약물성 발진',
  'P] 합성약 A 100mg PO 중단',
  'S] 투여 중단 후 3일째 호전',
  '작성자: 합성 기록자',
].join('\n');

const SANITIZED_DETAIL = '68세 여성 (S0001) 고혈압 기저치 (정상치 0-40), 합성약 A 100mg 복용 후 2026-03-05 발진 발생, 투여 중단 후 3일째 호전. (원문 미기재) [historical]';

function loadSavedCase(doc: AdrCase) {
  return vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(doc)]);
}

function mockReviewBackends() {
  const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
  const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
  return { lookup, evaluate };
}

function openReviewFromToolbar() {
  const toolbar = document.querySelector('.workspace-toolbar') as HTMLElement;
  fireEvent.click(within(toolbar).getByRole('button', { name: '리뷰 →' }));
}

function getDetailEditor(container: HTMLElement): HTMLDivElement {
  return container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
}

function latestSavedCase(save: ReturnType<typeof vi.spyOn>, id: string): AdrCase | undefined {
  const calls = save.mock.calls as unknown as Array<[string, string, string, string]>;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    if (calls[index][0] !== id) continue;
    try {
      return JSON.parse(calls[index][3]) as AdrCase;
    } catch {
      // Ignore non-document save calls.
    }
  }
  return undefined;
}

describe('detailDistill — 원시 EMR 판별·H.1 정리·비파괴 자동 반영', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();
  afterEach(() => vi.restoreAllMocks());

  test('classifyDetailSource는 원시 EMR과 사용자 서술문을 결정론적으로 구분한다', () => {
    expect(classifyDetailSource({ detail: RAW_EMR, rawEmr: RAW_EMR })).toBe('raw_emr');
    expect(classifyDetailSource({
      detail: '[2026-03-12 09:30] 응급실 기록\nBP 88/52 HR 112\n합성약 A 100mg IV\n작성자: 합성',
      rawEmr: '',
    })).toBe('raw_emr');
    expect(classifyDetailSource({
      detail: '68세 여성이 합성약 A 100mg을 2026-03-01부터 복용한 뒤 2026-03-05 전신 발진이 발생하여 복용을 중단하였고 3일 후 호전되었다.',
      rawEmr: '',
    })).toBe('user_prose');
  });

  test('쓰기 스코프 프롬프트는 빈 문서와 사용자 서술문 모두에서 detail 예시를 요청한다', () => {
    const baseParams = {
      history: '',
      scope: 'write' as const,
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      writingSettings: DEFAULT_WRITING_SETTINGS,
    };
    const blankPrompt = buildReportSystemPrompt({ ...baseParams, curCase: createBlankCase() });
    expect(blankPrompt).toContain('"detail":');
    const proseCase: AdrCase = {
      ...createBlankCase(),
      isBlank: false,
      detail: '68세 여성이 합성약 A 복용 후 발진이 발생하였다.',
    };
    const prosePrompt = buildReportSystemPrompt({ ...baseParams, curCase: proseCase });
    expect(prosePrompt).toContain('"detail":');
  });

  test('sanitizeClinicalDetail은 식별자·서식만 지우고 임상 괄호·가명 토큰과 불확실성 의미를 보존한다', () => {
    const input = [
      '68세 여성 (S0001) 고혈압 기저치 (정상치 0-40), 신기능 (eGFR 38 mL/min) (2026-03-12 시작), (중단 후 3일째 호전).',
      '가명 [PATIENT_1] [REG_1] [S0002] (원문 미기재) (확인 필요) (추정 불가) (기록 없음) (정보 부족) (EMR 원문 기준) (참고: 합성 메모) [negated] [historical] [uncertain]',
      '※ 내부 작업 메모 줄',
      '## H.1 상세내용',
    ].join('\n');
    const result = sanitizeClinicalDetail(input);
    expect(result).toContain('(정상치 0-40)');
    expect(result).toContain('(eGFR 38 mL/min)');
    expect(result).toContain('(2026-03-12 시작)');
    expect(result).toContain('(중단 후 3일째 호전)');
    expect(result).toContain('[PATIENT_1]');
    expect(result).toContain('[REG_1]');
    expect(result).toContain('원문 미기재');
    expect(result).toContain('확인 필요');
    expect(result).toContain('추정 불가');
    expect(result).toContain('기록 없음');
    expect(result).toContain('정보 부족');
    expect(result).toContain('EMR 원문 기준');
    expect(result).toContain('(합성 메모)');
    expect(result).toContain('(부정)');
    expect(result).toContain('(과거력)');
    expect(result).toContain('(불확실)');
    expect(result).toContain('내부 작업 메모 줄');
    expect(result).not.toMatch(/S0001|S0002|참고:|\[negated\]|\[historical\]|\[uncertain\]|negated|historical|uncertain|※|#|H\.1/);
  });

  test('sanitizeClinicalDetail은 메타 마크다운 제목 전용 줄을 통째로 제거한다', () => {
    const input = [
      '## 요약',
      '### 상세내용',
      '## 임상 경과',
      '## 경과 요약',
      '## 배경',
      '## 결론',
      '## H.1 상세내용',
      '68세 여성이 합성약 A 100mg 복용 후 발진이 발생하였다.',
      '## 별도 소제목',
      '투여 중단 후 3일째 호전되었다.',
    ].join('\n');
    const result = sanitizeClinicalDetail(input);
    expect(result.split('\n')).toEqual([
      '68세 여성이 합성약 A 100mg 복용 후 발진이 발생하였다.',
      '별도 소제목',
      '투여 중단 후 3일째 호전되었다.',
    ]);
    expect(result).not.toMatch(/요약|상세내용|임상 경과|배경|결론/);
  });

  test('auditDetailH1Coverage는 H.1 6요소 누락을 탐지한다', () => {
    const complete = '68세 여성, 고혈압 기저질환 및 기저치 eGFR 38 mL/min. 합성약 A 100mg을 2026-03-01부터 매일 복용하였다. 2026-03-05 전신 발진과 발열 38.5℃가 발생하였다. 투여를 중단하고 항히스타민제로 대증치료하였다. 3일 후 호전되었고 재투여는 하지 않았다. 병용약 합성약 B 복용력과 감염 등 비약물 요인을 감별하였다.';
    expect(auditDetailH1Coverage(complete, createBlankCase()).every((item) => item.present)).toBe(true);
    const sparse = auditDetailH1Coverage('발진이 생겼다.', createBlankCase());
    const missing = sparse.filter((item) => !item.present).map((item) => item.id);
    expect(missing).toEqual(expect.arrayContaining(['background', 'exposure', 'onset', 'action', 'outcome', 'alternative']));
  });

  test('최초 원시 EMR 리뷰는 상세내용을 정리해 직반영하고 원문 잠금·복원 지점·Undo·원문 복원을 제공한다', async () => {
    const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    const load = loadSavedCase({
      ...createBlankCase(),
      id: 'detail_distill_synth',
      isBlank: false,
      lastStep: 1,
      title: '상세내용 합성 사례',
      detail: RAW_EMR,
      rawEmr: '',
    });
    const { lookup, evaluate } = mockReviewBackends();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({ opinion: '합성 검토의견', detail: SANITIZED_DETAIL }) + '\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(createElement(App));
      const card = await screen.findByTestId('doc-card-detail_distill_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const editor = getDetailEditor(container);
      expect(editor).toHaveTextContent('작성자: 합성 기록자');

      openReviewFromToolbar();
      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('합성 검토의견'));
      const expectedDetail = '68세 여성 고혈압 기저치 (정상치 0-40), 합성약 A 100mg 복용 후 2026-03-05 발진 발생, 투여 중단 후 3일째 호전. (원문 미기재) (과거력)';
      await waitFor(() => expect(getDetailEditor(container).textContent).toBe(expectedDetail));

      await waitFor(() => {
        const saved = latestSavedCase(save, 'detail_distill_synth');
        expect(saved?.detail).toBe(expectedDetail);
      });
      const saved = latestSavedCase(save, 'detail_distill_synth')!;
      expect(saved.rawEmrLocked).toBe(true);
      expect(saved.rawEmr).toBe(RAW_EMR);
      expect(saved.originalDetail).toBe(RAW_EMR);
      expect(saved.detailDistilledOnce).toBe(true);
      expect(saved.checkpoints?.some((checkpoint) => checkpoint.label === '상세내용 자동 정리 전')).toBe(true);

      // Ctrl+Z Undo 스택 푸시: 리뷰 반영 직전 상세내용으로 되돌아간다.
      fireEvent.click(screen.getByTitle('실행 취소'));
      await waitFor(() => expect(getDetailEditor(container).textContent).toBe(RAW_EMR));
      fireEvent.click(screen.getByTitle('다시 실행'));
      await waitFor(() => expect(getDetailEditor(container).textContent).toBe(expectedDetail));

      // A4 3. 상세내용 헤더의 원문 복원으로 언제든 원문을 되돌린다.
      const restoreButton = await screen.findByRole('button', { name: '원문 복원' });
      fireEvent.click(restoreButton);
      await waitFor(() => expect(getDetailEditor(container).textContent).toBe(RAW_EMR));
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
      load.mockRestore();
      save.mockRestore();
    }
  });

  test('다시 리뷰는 상세내용을 덮어쓰지 않고 정리 제안만 교정 탭에 표시한다', async () => {
    const load = loadSavedCase({
      ...createBlankCase(),
      id: 'detail_distill_rerun',
      isBlank: false,
      lastStep: 1,
      detail: RAW_EMR,
      rawEmr: '',
    });
    const { lookup, evaluate } = mockReviewBackends();
    const firstDetail = '68세 여성 고혈압 기저치 (정상치 0-40), 합성약 A 복용 후 발진 발생, 중단 후 호전.';
    const secondDetail = '다시 리뷰가 제안한 다른 정리본 (확인 필요).';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true,
        data: { reply: '```adr-update\n' + JSON.stringify({ opinion: '첫 리뷰', detail: firstDetail }) + '\n```', providerUsed: 'test', phiMasked: false },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { reply: '```adr-update\n' + JSON.stringify({ opinion: '둘째 리뷰', detail: secondDetail }) + '\n```', providerUsed: 'test', phiMasked: false },
      });
    try {
      const { container } = render(createElement(App));
      const card = await screen.findByTestId('doc-card-detail_distill_rerun');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const editor = getDetailEditor(container);

      openReviewFromToolbar();
      await waitFor(() => expect(editor.textContent).toBe(firstDetail));
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('둘째 리뷰'));

      expect(editor.textContent).toBe(firstDetail);
      fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
      expect(within(document.getElementById('rightPane') as HTMLElement).getByText('본문 정리 제안 (EMR → ADR 보고서)')).toBeInTheDocument();
      expect(within(document.getElementById('rightPane') as HTMLElement).getByText('다시 리뷰가 제안한 다른 정리본 (확인 필요).')).toBeInTheDocument();
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
      load.mockRestore();
    }
  });

  test('사용자 서술문은 첫 리뷰에서도 자동 정리하지 않고 교정 제안으로만 노출한다', async () => {
    const prose = '68세 여성이 합성약 A 100mg을 2026-03-01부터 복용한 뒤 2026-03-05 전신 발진이 발생하여 복용을 중단하였고 3일 후 호전되었다.';
    const load = loadSavedCase({
      ...createBlankCase(),
      id: 'detail_distill_prose',
      isBlank: false,
      lastStep: 1,
      detail: prose,
      rawEmr: '',
    });
    const { lookup, evaluate } = mockReviewBackends();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({ opinion: '합성 검토의견', detail: '정리된 대체 본문 (확인 필요).' }) + '\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(createElement(App));
      const card = await screen.findByTestId('doc-card-detail_distill_prose');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const editor = getDetailEditor(container);

      openReviewFromToolbar();
      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('합성 검토의견'));
      expect(editor.textContent).toBe(prose);
      fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      expect(within(rightPane).getByText('본문 정리 제안 (EMR → ADR 보고서)')).toBeInTheDocument();
      expect(within(rightPane).getByText('정리된 대체 본문 (확인 필요).')).toBeInTheDocument();
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
      load.mockRestore();
    }
  });
});
