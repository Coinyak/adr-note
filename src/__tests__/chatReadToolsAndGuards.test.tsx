import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ChatRequestPreview } from '../components/chat/ChatRequestPreview';
import { ChatComposer } from '../components/chat/ChatComposer';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseChatRuleCommand, planLocalChat } from '../domain/chatActions';
import { parseReadRequest } from '../domain/chatReadTools';
import { requestsDocumentAction } from '../domain/chatRequest';
import { splitMeddraInstruction } from '../domain/meddraChatBoundary';
import * as meddraDb from '../services/tauri/meddra';
import { previewPhiMaskLocal } from '../utils/phiMask';
import { answerWithReadTools } from '../workspace/ai/chatReadTools';
import { runChatMeddraBranch } from '../workspace/ai/chatMeddraBranch';
import React from 'react';
import { makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('PR #251 전송 전 마스킹 및 도구 응답 경계', () => {
  test('본문에만 있는 등록번호가 줄바꿈을 거쳐도 1차·2차 전송 모두에서 마스킹된다', async () => {
    const report = {
      ...createBlankCase(),
      regNo: '',
      meta: [],
      detail: '등록번호:\n98765432\n등록번호: 12345678\n경과: 투여 2일 후 발진 발생, 38.2℃.',
    };
    const captured: Array<{ systemPrompt: string; messages?: Array<{ role: string; content: string }> }> = [];
    let call = 0;
    const res = await answerWithReadTools({
      report,
      config: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      input: '상세내용 보여줘',
      active: () => true,
      send: async (opts) => {
        call += 1;
        captured.push({ systemPrompt: opts.systemPrompt, messages: opts.messages });
        return {
          ok: true,
          data: {
            reply: call === 1 ? '{"adr_query":["detail"],"output":"answer"}' : '확인 완료',
            providerUsed: 'stub',
            phiMasked: true,
          },
        };
      },
    }, {
      systemPrompt: '시스템 지시',
      userPrompt: '상세내용 보여줘',
      messages: [{ role: 'assistant', content: '등록번호:\n87654321\n일반 안내 문장' }],
      patientNames: [],
      injectStreamReviewBrief: false,
    });

    expect(res.live?.ok).toBe(true);
    expect(captured).toHaveLength(2);
    const firstAssistant = captured[0].messages?.[0].content ?? '';
    expect(firstAssistant).toContain('등록번호:\n87654321');
    const maskedFirst = previewPhiMaskLocal(firstAssistant, [], [], []);
    expect(maskedFirst.maskedText).not.toContain('87654321');
    expect(maskedFirst.maskedText).toContain('일반 안내 문장');

    const secondSys = captured[1].systemPrompt;
    expect(secondSys).toContain('등록번호:\n98765432');
    expect(secondSys).toContain('등록번호: 12345678');
    expect(secondSys).not.toContain('등록번호:\\n98765432');
    const maskedSecond = previewPhiMaskLocal(secondSys, [], [], []);
    expect(maskedSecond.maskedText).not.toContain('98765432');
    expect(maskedSecond.maskedText).not.toContain('12345678');
    expect(maskedSecond.maskedText).toContain('경과: 투여 2일 후 발진 발생, 38.2℃.');
  });

  test('일반 설명에 언급된 "adr_query"는 오류로 오인하지 않는다', () => {
    expect(parseReadRequest('"adr_query"는 조회할 항목을 지정하는 키입니다.', 'adr_query가 뭐야?')).toBeNull();
    expect(parseReadRequest('```json\n{"adr_query": ["bad"\n```', '조회')).toBe('invalid');
    expect(parseReadRequest('{"adr_query": ["rawEmr"]}', '조회')).toBe('invalid');
  });
});

describe('PR #251 실행 권한·미리보기·전송 상태·악성 응답 차단', () => {
  test.each([
    '본문은 어떤 방식으로 수정해 줄 수 있나요?',
    '본문은 어떤 방식으로 수정해 줄 수 있나요',
    '이 문장은 어떻게 고쳐 줄래?',
    '이 약의 인과성은 왜 그렇게 평가해?',
  ])('방법 질문은 물음표 유무와 무관하게 실행 권한을 얻지 않는다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(false);
  });

  test.each([
    '본문 작성 부탁드려요',
    '상세내용 수정 부탁해요',
    '부탁해요\n본문 작성해줘\n고마워',
    '본문 수정해 줄 수 있나요?',
    '언제 발현됐는지 본문에 추가해 줘',
  ])('정중한 작성 요청과 짧은 다중 줄 요청은 실행으로 인식한다 · %s', (text) => {
    expect(requestsDocumentAction(text)).toBe(true);
  });

  test('실행 모드에서 질문만 했는데 AI가 잘못된 adr-update JSON을 돌려줘도 문서·설정이 바뀌지 않는다', async () => {
    const curCase = makeCase({ detail: '기존 본문 유지', opinion: '기존 의견 유지' });
    const updateReportConfig = vi.fn();
    const send = vi.fn(async () => ({
      ok: true as const,
      data: {
        reply: '```adr-update\n{"detail":"덮어쓰기 금지","opinion":"오류 의견"}\n```',
        providerUsed: 'stub',
        phiMasked: false,
      },
    }));
    const h = setupWithStatefulChat({
      curCase,
      chatScope: 'edit',
      sendChatRequest: send,
      updateReportConfig,
    });
    await act(async () => {
      await h.result.current.handleSendChat('본문은 어떤 방식으로 수정해 줄 수 있나요?', [], [], [], {});
    });
    expect(h.callAiWithAdrJsonRetry).not.toHaveBeenCalled();
    expect(h.updateCaseById).not.toHaveBeenCalled();
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  test('첨삭 모드에서 문장 없이 파일만 첨부하면 미리보기도 실행 요청을 표시한다', () => {
    render(
      <ChatRequestPreview
        context={{ mentionedDrugs: [], mentionedConditions: [] }}
        draft=""
        scope="edit"
        attached={true}
        includeReport={false}
        onInclude={vi.fn()}
        onExecute={vi.fn()}
      />,
    );
    expect(screen.getByText('현재 보고서 · 실행 요청')).toBeTruthy();
  });

  test('작업 진행 중 전송이 거부되면 includeReport 선택을 유지한다', () => {
    const submit = vi.fn(() => false);
    const composerRef = React.createRef<HTMLDivElement>();
    const wrapRef = React.createRef<HTMLDivElement>();
    const fileRef = React.createRef<HTMLInputElement>();
    const imgRef = React.createRef<HTMLInputElement>();
    render(
      <ChatComposer
        composerRef={composerRef}
        composerWrapRef={wrapRef}
        fileInputRef={fileRef}
        imageInputRef={imgRef}
        pop={null}
        setPop={vi.fn()}
        chatScope="ask"
        setChatScope={vi.fn()}
        attachments={[]}
        setAttachments={vi.fn()}
        editingMessageId={null}
        editingAttachments={[]}
        cancelEditing={vi.fn()}
        activity="answer"
        cancelCurrentWork={vi.fn()}
        submit={submit}
        llmConfig={{ provider: 'auto', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', enabledProviders: [], visibleModels: {}, visibleModelModes: {}, fallbackOrder: [], maskPhiForCloud: true, confirmPhiBeforeSend: true }}
        providerStatuses={[]}
        onSelectLlm={vi.fn()}
        onChangeReasoningEffort={vi.fn()}
        onRefreshProviders={vi.fn(async () => {})}
        onOpenLlmSettings={vi.fn()}
        onOpenWiki={vi.fn()}
        workspacePath=""
        structuredContext={{ mentionedDrugs: [], mentionedConditions: [] }}
      />,
    );
    const editor = composerRef.current!;
    editor.innerText = '아스피린의 흔한 부작용은 뭐야?';
    fireEvent.input(editor);
    const includeBtn = screen.getByRole('button', { name: '현재 보고서 참고' });
    fireEvent.click(includeBtn);
    expect(screen.getByRole('button', { name: '자동 선택으로' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(submit).toHaveBeenCalledWith(true);
    expect(screen.getByRole('button', { name: '자동 선택으로' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('PR #251 규칙 분리·날짜 대조 결합·MedDRA 후속 조회', () => {
  test('서로 다른 규칙 범위와 인용문 밖의 후속 요청을 분리한다', () => {
    const mixed = parseChatRuleCommand('앞으로 모든 보고서는 존댓말로 쓰고 이 보고서만 간결하게 써줘');
    expect(mixed).toMatchObject({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 쓰고',
      reportText: '간결하게 써줘',
    });

    const quoted = parseChatRuleCommand('앞으로 모든 보고서는 "존댓말"로 쓰고 본문 작성해줘');
    expect(quoted?.scope).toBe('global');
    expect(quoted?.text).toContain('"존댓말"');
    expect(quoted?.text).not.toContain('본문 작성해줘');
    expect(quoted?.remainingRequest).toBe('본문 작성해줘');
  });

  test('날짜 값 조회와 본문 대조를 함께 요청하면 두 결과를 합친다', () => {
    const report = {
      ...createBlankCase(),
      detail: '2026-09-18 발진 발생',
      adrRows: [{ term: '발진', startDate: '2026-09-17', endDate: '', timeNote: '', outcome: '', sae: '', action: '', meddra: '' }],
    };
    const plan = planLocalChat('발현일 언제인지 알려주고 본문과 표 날짜도 대조해줘', [], report);
    expect(plan.complete).toBe(true);
    expect(plan.results.length).toBeGreaterThanOrEqual(2);
    expect(plan.results.map((r) => r.reply).join('\n')).toContain('2026-09-17');
    expect(plan.results.map((r) => r.reply).join('\n')).toContain('2026-09-18');
  });

  test('MedDRA 지시문 앞의 임상 용어 끝 단어를 보존한다', () => {
    expect(splitMeddraInstruction('약물 금단 증상 메드라 코드 알려줘')).toEqual({
      hasDirective: true,
      content: '약물 금단 증상',
    });
  });

  test('후속 다어절 공백 정규화와 물음표 없는 조사를 일관되게 처리한다', async () => {
    const dict = [
      { code: '10029354', ptCode: '10029354', currency: 'Y', lang: 'ko', term: '호중구감소증' },
      { code: '10047700', ptCode: '10047700', currency: 'Y', lang: 'ko', term: '구토' },
    ];
    vi.spyOn(meddraDb, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    vi.spyOn(meddraDb, 'searchMeddraSafe').mockImplementation(async (q) => {
      const key = q.replace(/\s+/g, '').toLowerCase();
      return dict.filter((item) => item.term.replace(/\s+/g, '').toLowerCase() === key) as meddraDb.MeddraSearchHit[];
    });

    const append = vi.fn();
    const send = vi.fn();
    const baseArgs = {
      targetCaseSnap: createBlankCase(),
      targetCaseId: 'c1',
      threadId: 't1',
      afterUser: [],
      appendReplyToThread: append,
      showToast: vi.fn(),
      startMascotWork: () => () => {},
      updateMascotWorkBanner: vi.fn(),
      showReviewProgress: vi.fn(),
      sendChatRequest: send,
    };

    const r1 = await runChatMeddraBranch({
      ...baseArgs,
      text: '호중구 감소증',
      meddraFollowUp: { kind: 'lookup', terms: ['호중구 감소증'] },
    });
    expect(r1).toBeUndefined();
    expect(append.mock.calls[0][2].meddraTable?.rows[0]?.code).toBe('10029354');
    expect(send).not.toHaveBeenCalled();

    const r2 = await runChatMeddraBranch({
      ...baseArgs,
      text: '구토는',
      meddraFollowUp: { kind: 'lookup', terms: ['구토는'] },
    });
    expect(r2).toBeUndefined();
    expect(append.mock.calls[1][2].meddraTable?.rows[0]?.code).toBe('10047700');
    expect(send).not.toHaveBeenCalled();
  });
});
