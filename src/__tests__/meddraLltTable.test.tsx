import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { MeddraLltRow } from '../types/meddra';
import { MeddraLltTable } from '../components/meddra/MeddraLltTable';
import { MeddraChatResult } from '../components/meddra/MeddraChatResult';
import { ChatMessageList } from '../components/chat/ChatMessageList';
import type { ChatMessage } from '../types/adr';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mockClipboard(writeText = vi.fn(async (_text: string) => {})) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

function sampleRows(): MeddraLltRow[] {
  return [
    {
      id: 'r1',
      original: 'Reflux esophagitis, minimal',
      code: '10038262',
      koName: '역류성 식도염',
      enName: 'Reflux esophagitis',
      status: 'confirmed',
      role: 'general',
      ptCode: '10038262',
      groupKey: 'g1',
    },
    {
      id: 'r2',
      original: 'Reflux oesophagitis',
      code: '10038263',
      koName: '역류성 식도염',
      enName: 'Reflux oesophagitis',
      status: 'candidate',
      role: 'general',
      note: '동일 이름의 복수 코드 — 선택 필요',
      groupKey: 'g2',
    },
    {
      id: 'r3',
      original: 'Chronic superficial gastritis CLO Negative',
      code: '10008882',
      koName: '만성 표재성 위염',
      enName: 'Chronic superficial gastritis',
      status: 'confirmed',
      role: 'general',
      note: '확인 참고',
      sourceLabel: '입력',
      ptCode: '10009999',
      ptTerm: '위염',
      groupKey: 'g3',
    },
    {
      id: 'r4',
      original: 'R/O Lt L5 radiculopathy',
      code: '10000001',
      koName: '신경근병증',
      enName: 'Radiculopathy',
      status: 'needs-check',
      role: 'general',
      note: '확인 필요',
      groupKey: 'g4',
    },
    {
      id: 'r5',
      original: 'English only term',
      code: '10022222',
      enName: 'English only',
      status: 'confirmed',
      role: 'general',
      groupKey: 'g5',
    },
    {
      id: 'r6',
      original: '완전없는용어',
      status: 'unmatched',
      role: 'general',
      note: '로컬 DB 일치 항목 없음',
      groupKey: 'g6',
    },
  ];
}

describe('MeddraLltTable display, copy and accessibility', () => {
  test('shows original, Korean (code) and English together in every row without unfolding', () => {
    mockClipboard();
    const { container } = render(<MeddraLltTable rows={sampleRows()} ariaLabel="MedDRA LLT 조회 결과" />);
    const headers = Array.from(container.querySelectorAll('th')).map((th) => th.textContent?.trim());
    expect(headers).toEqual(['원문', '한글 LLT명 (코드)', '영문 LLT명', '행 복사']);
    const rows = container.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(6);
    expect(rows[0].textContent).toContain('Reflux esophagitis, minimal');
    expect(rows[0].textContent).toContain('역류성 식도염 (10038262)');
    expect(rows[0].textContent).toContain('Reflux esophagitis');
    expect(rows[1].textContent).toContain('Reflux oesophagitis');
    expect(rows[1].textContent).toContain('역류성 식도염 (10038263)');
    expect(rows[1].textContent).toContain('Reflux oesophagitis');
    expect(rows[4].textContent).toContain('한글명 미등록 (10022222)');
    expect(rows[4].textContent).toContain('English only');
    expect(rows[5].textContent).toContain('완전없는용어');
    expect(rows[5].textContent).toContain('로컬 DB 일치 항목 없음');
    // PT and extra info are collapsible details, not main visible columns.
    const details = rows[2].querySelector('details') as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('상위 PT: 위염 (10009999)');
  });

  test('row copy icon copies exactly the Korean LLT name and code for that row, with code-specific accessible names', async () => {
    const writeText = mockClipboard();
    render(<MeddraLltTable rows={sampleRows()} ariaLabel="MedDRA LLT 조회 결과" />);
    const first = screen.getByRole('button', { name: '역류성 식도염 (10038262) 복사' });
    const second = screen.getByRole('button', { name: '역류성 식도염 (10038263) 복사' });
    expect(first).not.toBe(second);
    expect(first.tagName).toBe('BUTTON');
    await act(async () => {
      fireEvent.click(second);
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toBe('역류성 식도염 (10038263)');
    expect(writeText.mock.calls[0][0]).not.toContain('Reflux');
    expect(writeText.mock.calls[0][0]).not.toContain('oesophagitis');
    expect(writeText.mock.calls[0][0]).not.toContain('\n');

    // Only the clicked row button switches to the check icon.
    await waitFor(() => {
      expect(second.querySelector('path[d^="M5 12.5"]')).toBeTruthy();
    });
    expect(first.querySelector('path[d^="M5 12.5"]')).toBeNull();
  });

  test('copy resets the check icon after a short time and reports clipboard failure briefly', async () => {
    vi.useFakeTimers();
    const writeText = mockClipboard();
    render(<MeddraLltTable rows={sampleRows()} ariaLabel="MedDRA LLT 조회 결과" />);
    const button = screen.getByRole('button', { name: '역류성 식도염 (10038262) 복사' });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('역류성 식도염 (10038262)');
    await act(async () => {
      await Promise.resolve();
    });
    expect(button.querySelector('path[d^="M5 12.5"]')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1700);
    });
    expect(button.querySelector('path[d^="M5 12.5"]')).toBeNull();

    writeText.mockRejectedValueOnce(new Error('denied'));
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('복사에 실패했습니다.')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3300);
    });
    expect(screen.queryByText('복사에 실패했습니다.')).toBeNull();
  });

  test('list and table bulk copy exclude unconfirmed/missing-Korean rows, report counts and never include originals', async () => {
    const writeText = mockClipboard();
    render(<MeddraLltTable rows={sampleRows()} ariaLabel="MedDRA LLT 조회 결과" />);
    expect(screen.getByText('미확정 3건 · 한글명 미등록 1건 제외')).toBeInTheDocument();
    const listButton = screen.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' });
    const tableButton = screen.getByRole('button', { name: '확정한 MedDRA 표 복사' });
    await act(async () => {
      fireEvent.click(listButton);
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toBe('역류성 식도염 (10038262)\n만성 표재성 위염 (10008882)');
    expect(writeText.mock.calls[0][0]).not.toContain('Reflux');
    expect(writeText.mock.calls[0][0]).not.toContain('minimal');
    expect(writeText.mock.calls[0][0]).not.toContain('10038263');
    expect(writeText.mock.calls[0][0]).not.toContain('신경근병증');

    await act(async () => {
      fireEvent.click(tableButton);
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1][0]).toBe([
      '구분\t한글명 (코드)\t영문 LLT명',
      '용어\t역류성 식도염 (10038262)\tReflux esophagitis',
      '용어\t만성 표재성 위염 (10008882)\tChronic superficial gastritis',
    ].join('\n'));
    expect(writeText.mock.calls[1][0]).not.toContain('Reflux esophagitis, minimal');
    expect(writeText.mock.calls[1][0]).not.toContain('Chronic superficial gastritis CLO Negative');
    expect(writeText.mock.calls[1][0]).not.toContain('복사');
  });

  test('ambiguous same-name candidates are not auto-confirmed and can be selected for bulk copy', async () => {
    const writeText = mockClipboard();
    const rows: MeddraLltRow[] = [
      {
        id: 'k1', original: '역류성 식도염', code: '10038262', koName: '역류성 식도염', enName: 'Reflux esophagitis',
        status: 'candidate', role: 'general', groupKey: 'same', note: '동일 이름의 복수 코드 — 선택 필요',
      },
      {
        id: 'k2', original: '역류성 식도염', code: '10038263', koName: '역류성 식도염', enName: 'Reflux oesophagitis',
        status: 'candidate', role: 'general', groupKey: 'same', note: '동일 이름의 복수 코드 — 선택 필요',
      },
    ];
    render(<MeddraLltTable rows={rows} ariaLabel="동일 한글명 후보" />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios.every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    const listButton = screen.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' });
    expect(listButton).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: '후보 선택: 역류성 식도염 (10038263)' }));
    expect(screen.getByRole('radio', { name: '후보 선택: 역류성 식도염 (10038263)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '후보 선택: 역류성 식도염 (10038262)' })).not.toBeChecked();
    expect(listButton).toBeEnabled();
    await act(async () => {
      fireEvent.click(listButton);
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('역류성 식도염 (10038263)'));
  });

  test('rows without official Korean name disable hospital copy with an accessible reason', () => {
    mockClipboard();
    render(<MeddraLltTable rows={sampleRows()} ariaLabel="MedDRA LLT 조회 결과" />);
    const disabled = screen.getByRole('button', { name: '10022222 복사 불가 — 공식 한글명 미등록' });
    expect(disabled).toBeDisabled();
    expect(disabled).toHaveAttribute('title', '공식 한글명이 없어 병원 입력용 값을 복사할 수 없습니다.');
  });

  test('keyboard focus can activate row copy', async () => {
    const writeText = mockClipboard();
    render(<MeddraLltTable rows={sampleRows()} ariaLabel="MedDRA LLT 조회 결과" />);
    const button = screen.getByRole('button', { name: '만성 표재성 위염 (10008882) 복사' });
    button.focus();
    expect(button).toHaveFocus();
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('만성 표재성 위염 (10008882)'));
  });

  test('MeddraChatResult shows notes-only responses and ChatMessageList keeps legacy markdown for old messages', () => {
    mockClipboard();
    const { rerender } = render(
      <MeddraChatResult
        table={{
          title: '로컬 MedDRA DB 조회 결과',
          rows: [],
          footer: '보고서 본문과 표는 수정하지 않았습니다.',
          notes: ['CLO 검사는 요소분해효소 검사입니다.'],
        }}
      />,
    );
    expect(screen.getByText('CLO 검사는 요소분해효소 검사입니다.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();

    const messages: ChatMessage[] = [
      { id: 'm1', sender: 'ai', text: '로컬 MedDRA DB 조회 결과\n\n1. **구역** → 구역 (`LLT 10028813`)', meta: '로컬 MedDRA 조회' },
      {
        id: 'm2',
        sender: 'ai',
        text: '표 메시지',
        meta: '로컬 MedDRA 조회',
        meddraTable: {
          title: '로컬 MedDRA DB 조회 결과',
          rows: [{
            id: 't1', original: 'Reflux esophagitis, minimal', code: '10038262', koName: '역류성 식도염',
            enName: 'Reflux esophagitis', status: 'confirmed', role: 'diagnosis',
          }],
          footer: '보고서 본문과 표는 수정하지 않았습니다.',
        },
      },
    ];
    rerender(
      <ChatMessageList
        messages={messages}
        messagesRef={{ current: null }}
        expandedMessages={{}}
        setExpandedMessages={() => {}}
        editingMessageId={null}
        onResolveChoice={() => {}}
        onOpenRules={() => {}}
        beginEditing={() => {}}
      />,
    );
    expect(screen.getAllByText(/구역/).length).toBeGreaterThan(0);
    const table = screen.getByRole('table');
    expect(within(table).getByText('Reflux esophagitis, minimal')).toBeInTheDocument();
    expect(within(table).getByText('역류성 식도염')).toBeInTheDocument();
    expect(table.textContent).toContain('역류성 식도염 (10038262)');
    expect(within(table).getByText('Reflux esophagitis')).toBeInTheDocument();
  });

  test('hides generic raw-text copy button for meddraTable messages while keeping it for legacy messages', () => {
    const onCopyText = vi.fn();
    const messages: ChatMessage[] = [
      { id: 'legacy', sender: 'ai', text: '이전 마크다운 응답', meta: '로컬 MedDRA 조회' },
      {
        id: 'table-msg',
        sender: 'ai',
        text: '원문 | 한글명 (코드) | 영문명',
        meta: '로컬 MedDRA 조회',
        meddraTable: {
          title: '로컬 MedDRA DB 조회 결과',
          rows: [{
            id: 't1', original: 'Reflux esophagitis, minimal', code: '10038262', koName: '역류성 식도염',
            enName: 'Reflux esophagitis', status: 'confirmed', role: 'diagnosis',
          }],
        },
      },
    ];
    render(
      <ChatMessageList
        messages={messages}
        messagesRef={{ current: null }}
        expandedMessages={{}}
        setExpandedMessages={() => {}}
        editingMessageId={null}
        onResolveChoice={() => {}}
        onOpenRules={() => {}}
        beginEditing={() => {}}
        onCopyText={onCopyText}
      />,
    );
    const copyButtons = screen.getAllByRole('button', { name: '응답 복사' });
    expect(copyButtons).toHaveLength(1);
    fireEvent.click(copyButtons[0]);
    expect(onCopyText).toHaveBeenCalledWith('이전 마크다운 응답');
  });

  test('needs-check and originalMissing rows never render candidate selection radios', () => {
    mockClipboard();
    const rows: MeddraLltRow[] = [
      {
        id: 'nc1', original: 'R/O 위염', code: '10003050', koName: '위염', enName: 'Gastritis',
        status: 'needs-check', role: 'diagnosis', groupKey: 'g-nc',
      },
      {
        id: 'om1', original: '원문 확인 필요', originalMissing: true, code: '10020772', koName: '고혈압',
        enName: 'Hypertension', status: 'candidate', role: 'diagnosis', groupKey: 'g-om',
      },
      {
        id: 'um1', original: '미일치', status: 'unmatched', role: 'diagnosis', groupKey: 'g-um',
      },
    ];
    render(<MeddraLltTable rows={rows} ariaLabel="선택 제한 확인" />);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeDisabled();
  });
});
