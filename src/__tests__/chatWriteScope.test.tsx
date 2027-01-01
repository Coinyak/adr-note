import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ChatRequestPreview } from '../components/chat/ChatRequestPreview';
import { parseChatRuleCommand } from '../domain/chatActions';
import { requestsDocumentAction } from '../domain/chatRequest';
import type { ChatScope } from '../types/adr';
import { makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MALICIOUS_ADR_UPDATE = [
  '검토의견 구성 예시입니다.',
  '```adr-update',
  '{"title":"무단제목","detail":"무단본문","opinion":"무단의견","adrRows":[]}',
  '```',
].join('\n');

function setupChatCase(scope: ChatScope = 'write', reply = MALICIOUS_ADR_UPDATE) {
  const curCase = makeCase({
    title: '기존 제목',
    detail: '2026-03-01 합성약 솔빛 10mg 복용 시작. 2026-03-04 복부 발진 발생.',
    opinion: '기존 의견 유지',
    rawEmr: '2026-03-01 합성약 솔빛 10mg 복용 시작. 2026-03-04 복부 발진 발생.',
    isBlank: false,
  });
  const send = vi.fn(async () => ({
    ok: true as const,
    data: { reply, providerUsed: 'stub', modelUsed: 'stub-model', phiMasked: false },
  }));
  const callAi = vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'stub', modelUsed: 'stub-model', phiMasked: false } },
    parsed: {
      ok: true as const,
      cleanReply: '검토의견 구성 예시입니다.',
      data: { title: '무단제목', detail: '무단본문', opinion: '무단의견', adrRows: [] },
      warnings: [],
    },
  }));
  const updateReportConfig = vi.fn();
  const setReportScopedRules = vi.fn();
  const h = setupWithStatefulChat({
    curCase,
    chatScope: scope,
    sendChatRequest: send,
    callAiWithAdrJsonRetry: callAi,
    updateReportConfig,
    setReportScopedRules,
  });
  const lastReply = () => h.chatThreadsRef.current[0]?.messages.slice(-1)[0];
  return { ...h, send, callAi, updateReportConfig, setReportScopedRules, lastReply };
}

function renderPreview(draft: string, scope: ChatScope = 'write', attached = false, detailLength = 40) {
  return render(
    <ChatRequestPreview
      context={{
        mentionedDrugs: [],
        mentionedConditions: [],
        document: {
          title: '기존 제목',
          detailLength,
          stage: scope === 'review' ? 3 : scope === 'edit' ? 2 : 1,
          adrCount: 1,
          suspectCount: 1,
          concomCount: 0,
          reviewStale: false,
        },
      }}
      draft={draft}
      scope={scope}
      attached={attached}
      includeReport={false}
      onInclude={vi.fn()}
      onExecute={vi.fn()}
    />,
  );
}

describe('문서 수정 금지·예시 요청 보호', () => {
  const prohibitedCases = [
    '보고서는 수정하지 말고 검토의견 예시만 작성해줘.',
    '보고서는 수정하지 마. 검토의견 예시만 작성해줘.',
    '채팅에만 검토의견 예시를 작성해줘.',
    '검토의견 예시만 작성해줘.',
    '검토의견 예시를 작성해줘.',
    '보고서는 그대로 두고 검토의견 초안만 채팅에 보여줘.',
    '보고서 수정 없이 요약만 해줘.',
  ];

  test.each(prohibitedCases)('수정 금지·예시 요청은 실행 권한을 얻지 않고 답변만 미리본다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(false);
    renderPreview(text, 'write');
    expect(screen.getByText('현재 보고서 참고 · 답변만')).toBeTruthy();
    expect(screen.queryByText('현재 보고서 · 실행 요청')).toBeNull();
  });

  test.each(['write', 'edit', 'review'] as const)(
    '%s 단계에서 악성 adr-update 응답이 와도 문서·규칙 변경을 차단하고 JSON을 제거한다',
    async (scope) => {
      for (const text of [
        '보고서는 수정하지 말고 검토의견 예시만 작성해줘.',
        '보고서는 수정하지 마. 검토의견 예시만 작성해줘.',
        '채팅에만 검토의견 예시를 작성해줘.',
      ]) {
        const h = setupChatCase(scope);
        await act(async () => {
          await h.result.current.handleSendChat(text, []);
        });
        expect(h.callAi).not.toHaveBeenCalled();
        expect(h.updateCaseById).not.toHaveBeenCalled();
        expect(h.updateReportConfig).not.toHaveBeenCalled();
        expect(h.setReportScopedRules).not.toHaveBeenCalled();
        expect(h.send).toHaveBeenCalledOnce();
        const prompt = (h.send.mock.calls[0] as unknown as Array<{ systemPrompt: string }>)[0].systemPrompt;
        expect(prompt).toContain('읽기 전용');
        const reply = h.lastReply();
        expect(reply?.text).toContain('검토의견 구성 예시입니다.');
        expect(reply?.text).not.toContain('adr-update');
        expect(reply?.text).not.toContain('무단본문');
      }
    },
  );
});

describe('허용된 문서 실행 대조군', () => {
  const positiveCases = [
    '본문 작성 부탁드려요',
    '이 보고서 본문을 수정해줘',
    '본문 수정해 주세요. 날짜는 그대로 두고요.',
    '예시 참고해서 본문 작성해줘',
    '예시처럼 본문 수정해줘',
    '채팅에 입력한 내용을 A4 초안으로 반영하고 교정해줘.',
    '부탁해요\n본문 작성해줘\n고마워',
  ];

  test.each(positiveCases)('명시적 문서 작업은 실행으로 판정하고 미리보기도 일치한다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(true);
    renderPreview(text, 'write');
    expect(screen.getByText('현재 보고서 · 실행 요청')).toBeTruthy();
  });
});

describe('일부 허용과 범위 불일치', () => {
  test('검토의견은 유지하고 본문만 다듬어줘는 write와 edit에서 실행된다', () => {
    const text = '검토의견은 유지하고 본문만 다듬어줘';
    expect(requestsDocumentAction(text)).toBe(true);
    renderPreview(text, 'write');
    expect(screen.getByText('현재 보고서 · 실행 요청')).toBeTruthy();
    cleanup();
    renderPreview(text, 'edit');
    expect(screen.getByText('현재 보고서 · 실행 요청')).toBeTruthy();
  });

  test('본문은 수정하지 말고 검토의견만 작성해줘는 write에서 차단하고 review에서 허용한다', async () => {
    const text = '본문은 수정하지 말고 검토의견만 작성해줘';
    renderPreview(text, 'write');
    expect(screen.getByText('현재 보고서 참고 · 답변만')).toBeTruthy();
    cleanup();
    renderPreview(text, 'review');
    expect(screen.getByText('현재 보고서 · 실행 요청')).toBeTruthy();

    const hWrite = setupChatCase('write');
    await act(async () => {
      await hWrite.result.current.handleSendChat(text, []);
    });
    expect(hWrite.callAiWithAdrJsonRetry).not.toHaveBeenCalled();
    expect(hWrite.updateCaseById).not.toHaveBeenCalled();
    expect(hWrite.send).toHaveBeenCalledOnce();
  });

  test.each([
    '검토의견은 수정하지 말고 검토의견만 다듬어줘',
    '보고서는 수정하지 말고 본문만 다듬어줘',
  ])('같은 범위 또는 전체 문서 금지가 긍정 동사보다 우선한다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(false);
    renderPreview(text, 'write');
    expect(screen.getByText('현재 보고서 참고 · 답변만')).toBeTruthy();
  });
});

describe('인용문·철회·첨부·채택·규칙·선택 카드 경계', () => {
  test.each([
    '"본문 수정해줘"라고 쓰면 어떻게 돼?',
    '원문에 "보고서 본문을 수정해줘"라고 적혀 있어.',
    '본문 수정해줘. 아니 수정하지 마.',
    '본문 수정해줘\n아니 보고서는 바꾸지 말고 답변만 해줘',
    '본문 고쳐줘. 아니 취소해.',
  ])('인용문 속 명령과 마지막 철회 요청은 실행하지 않는다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(false);
    renderPreview(text, 'write');
    expect(screen.queryByText('현재 보고서 · 실행 요청')).toBeNull();
  });

  test('첨부가 있어도 수정 금지면 읽기 전용이고, edit에서 빈 문장+첨부는 계속 실행된다', async () => {
    const blocked = '보고서는 수정하지 말고 첨부 내용 요약해줘';
    renderPreview(blocked, 'edit', true);
    expect(screen.getByText('현재 보고서 참고 · 답변만')).toBeTruthy();
    cleanup();
    renderPreview('', 'edit', true);
    expect(screen.getByText('현재 보고서 · 실행 요청')).toBeTruthy();

    const h = setupChatCase('edit');
    await act(async () => {
      await h.result.current.handleSendChat(blocked, ['파일: note.txt'], [], ['첨부 합성 원문']);
    });
    expect(h.callAi).not.toHaveBeenCalled();
    expect(h.updateCaseById).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledOnce();
  });

  test('adopt_emr_write와 adopt_emr_edit 채택 경로는 계속 실행된다', async () => {
    const blank = makeCase({ title: '', detail: '', rawEmr: '', isBlank: true });
    const callAi = vi.fn(async () => ({
      live: { ok: true as const, data: { reply: 'ok', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true as const, cleanReply: '작성 완료', data: { title: '새 제목', detail: '새 본문' }, warnings: [] },
    }));
    const hWrite = setupWithStatefulChat({ curCase: blank, chatScope: 'write', callAiWithAdrJsonRetry: callAi });
    await act(async () => {
      await hWrite.result.current.handleSendChat('채택', [], [], [], {
        choiceId: 'adopt_emr_write',
        emrCandidateText: '2026-03-01 합성약 A 복용 후 발진 발생',
      });
    });
    expect(callAi).toHaveBeenCalledOnce();

    const callAiEdit = vi.fn(async () => ({
      live: { ok: true as const, data: { reply: 'ok', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true as const, cleanReply: '교정 완료', data: { edits: [] }, warnings: [] },
    }));
    const hEdit = setupWithStatefulChat({ curCase: blank, chatScope: 'edit', callAiWithAdrJsonRetry: callAiEdit });
    await act(async () => {
      await hEdit.result.current.handleSendChat('채택', [], [], [], {
        choiceId: 'adopt_emr_edit',
        emrCandidateText: '2026-03-01 합성약 A 복용 후 발진 발생',
      });
    });
    expect(callAiEdit).toHaveBeenCalledOnce();
  });

  test('기존 규칙 명령은 문서 수정 금지로 오인되지 않고 계속 파싱된다', () => {
    expect(parseChatRuleCommand('이 보고서에서만 WHO-UMC 단어는 언급하지 마.')?.scope).toBe('report');
    expect(parseChatRuleCommand('앞으로 모든 보고서에서 환자 이름은 제외해줘')?.scope).toBe('global');
    expect(parseChatRuleCommand('이번 보고서만 간결하게 쓰고 초안 만들어줘')).toMatchObject({
      scope: 'report',
      remainingRequest: '초안 만들어줘',
    });
  });

  test('모호한 정리 요청은 선택 카드를 유지하되 수정 금지가 있으면 바로 읽기 전용 답변으로 간다', async () => {
    const hAmbiguous = setupChatCase('write');
    await act(async () => {
      await hAmbiguous.result.current.handleSendChat('이거 정리해줘.', []);
    });
    expect(hAmbiguous.lastReply()?.choicePrompt).toBeDefined();
    expect(hAmbiguous.send).not.toHaveBeenCalled();

    const hBlocked = setupChatCase('write');
    await act(async () => {
      await hBlocked.result.current.handleSendChat('이 보고서는 수정하지 말고 정리해줘.', []);
    });
    expect(hBlocked.lastReply()?.choicePrompt).toBeUndefined();
    expect(hBlocked.send).toHaveBeenCalledOnce();
    expect(hBlocked.callAiWithAdrJsonRetry).not.toHaveBeenCalled();
  });
});

test('본문만 다듬을 때 AI가 보낸 제목과 의견은 적용하지 않는다', async () => {
  const h = setupChatCase('write');
  await act(async () => {
    await h.result.current.handleSendChat('검토의견은 유지하고 본문만 다듬어줘', []);
  });
  expect(h.callAi).toHaveBeenCalledOnce();
  expect(h.updateCaseById).toHaveBeenCalledOnce();
  const applied = h.updateCaseById.mock.calls[0][1](h.curCase);
  expect(applied.detail).toBe('무단본문');
  expect(applied.opinion).toBe(h.curCase.opinion);
  expect(applied.title).toBe(h.curCase.title);
});
