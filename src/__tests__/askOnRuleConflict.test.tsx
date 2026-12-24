import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { A4OpinionStyleEditor, useOpinionStyleDrawer } from '../components/a4/A4OpinionStyleEditor';
import { EvaluationSettingsPanel } from '../components/modals/settings/EvaluationSettingsPanel';
import { useEvaluationSettingsState } from '../components/modals/settings/useEvaluationSettingsState';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriSettings from '../services/tauri/settings';
import type { CustomRule, EvaluationProfile, ReportConfig } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import type { AdrJsonRetryResult } from '../workspace/usePhiGate';
import type { UseAiWorkflowOptions } from '../workspace/useAiWorkflow';
import { baseLlmConfig, makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const POLITE = '검토의견은 존댓말로 쓴다.';
const CONCISE = '검토의견은 간결 보고체로 쓴다.';
const LAB = '간수치 추이를 날짜와 함께 적는다.';

const rule = (id: string, text: string, enabled = true): CustomRule => ({ id, text, enabled });
const configWith = (...customRules: CustomRule[]): ReportConfig => ({ ...DEFAULT_REPORT_CONFIG, customRules });
const summary = (config: ReportConfig) => config.customRules.map((item) => `${item.enabled ? '켜짐' : '꺼짐'} ${item.text}`);

function renderSettings(initial: ReportConfig) {
  const saved: ReportConfig[] = [];
  function Harness() {
    const [config, setConfig] = useState(initial);
    const setReportConfig = (next: ReportConfig) => { saved.push(next); setConfig(next); };
    const state = useEvaluationSettingsState({
      activeModal: 'settings', isReportPanelVisible: true, curCase: makeCase(), reportConfig: config,
      setReportConfig, onApplyEvaluationConfig: vi.fn(), onToast: vi.fn(),
    });
    return (
      <EvaluationSettingsPanel state={state} policy="clinical" onChangePolicy={vi.fn()} reportConfig={config}
        setReportConfig={setReportConfig} onToast={vi.fn()} />
    );
  }
  render(<Harness />);
  const input = screen.getByPlaceholderText(/검토의견에 WHO-UMC로/);
  return {
    saved,
    input,
    add: (text: string) => {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: '+ 규칙 추가' }));
    },
  };
}

const question = () => screen.queryByRole('group', { name: '어긋나는 규칙 확인' });
const answer = (name: '새 규칙 사용' | '기존 규칙 유지') => fireEvent.click(within(question()!).getByRole('button', { name }));
const row = (text: string) => screen.getAllByText(text).map((item) => item.closest('.custom-rule-row')).find(Boolean) as HTMLElement;

describe('설정에서 어긋나는 공통 규칙이 생기면 저장하기 전에 묻는다', () => {
  test('새 규칙을 쓰기로 하면 저장하고 기존 규칙은 목록에 제외됨으로 남긴다', () => {
    const { saved, add, input } = renderSettings(configWith(rule('c', CONCISE), rule('l', LAB)));
    add(POLITE);
    expect(saved).toHaveLength(0);
    expect(question()).toHaveTextContent(POLITE);
    expect(question()).toHaveTextContent(CONCISE);
    expect(question()).not.toHaveTextContent(LAB);

    answer('새 규칙 사용');
    expect(question()).toBeNull();
    expect(summary(saved[0])).toEqual([`켜짐 ${POLITE}`, `켜짐 ${CONCISE}`, `켜짐 ${LAB}`]);
    expect(row(POLITE)).toHaveTextContent('적용중');
    expect(row(CONCISE)).toHaveTextContent('제외됨');
    expect(row(LAB)).toHaveTextContent('적용중');
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
  });

  test('기존 규칙을 유지하기로 하면 아무것도 저장하지 않고 입력한 문장을 남긴다', () => {
    const { saved, add, input } = renderSettings(configWith(rule('c', CONCISE)));
    add(POLITE);
    answer('기존 규칙 유지');
    expect(question()).toBeNull();
    expect(saved).toHaveLength(0);
    expect(input).toHaveValue(POLITE);
  });

  test('어긋나지 않거나 꺼진 규칙과만 어긋나면 묻지 않고 저장한다', () => {
    const { saved, add } = renderSettings(configWith(rule('c', CONCISE, false), rule('l', LAB)));
    add(POLITE);
    expect(question()).toBeNull();
    expect(summary(saved[0])).toEqual([`켜짐 ${POLITE}`, `꺼짐 ${CONCISE}`, `켜짐 ${LAB}`]);
  });

  test('꺼 둔 규칙을 다시 켤 때도 묻고, 새 규칙을 쓰면 가장 최근 규칙이 된다', () => {
    const initial = configWith(rule('c', CONCISE), rule('p', POLITE, false));
    const { saved } = renderSettings(initial);
    const toggle = () => fireEvent.click(within(row(POLITE)).getByRole('checkbox'));
    toggle();
    answer('기존 규칙 유지');
    expect(saved).toHaveLength(0);
    expect(within(row(POLITE)).getByRole('checkbox')).not.toBeChecked();
    toggle();
    answer('새 규칙 사용');
    expect(summary(saved[0])).toEqual([`켜짐 ${POLITE}`, `켜짐 ${CONCISE}`]);
  });

  test('문장을 고쳐서 어긋나게 될 때도 묻고, 유지하면 고치던 문장을 그대로 둔다', () => {
    const { saved } = renderSettings(configWith(rule('c', CONCISE), rule('l', LAB)));
    fireEvent.click(screen.getByRole('button', { name: `${LAB} 수정` }));
    const edit = screen.getByRole('textbox', { name: '작성 규칙 수정' });
    fireEvent.change(edit, { target: { value: POLITE } });
    fireEvent.click(screen.getByRole('button', { name: '규칙 수정 저장' }));
    answer('기존 규칙 유지');
    expect(saved).toHaveLength(0);
    expect(edit).toHaveValue(POLITE);
    expect(edit).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '규칙 수정 저장' }));
    answer('새 규칙 사용');
    expect(saved[0].customRules).toEqual([rule('l', POLITE), rule('c', CONCISE)]);
  });

  const startEdit = (from: string, to: string) => {
    fireEvent.click(screen.getByRole('button', { name: `${from} 수정` }));
    fireEvent.change(screen.getByRole('textbox', { name: '작성 규칙 수정' }), { target: { value: to } });
  };
  const saveEdit = () => fireEvent.click(screen.getByRole('button', { name: '규칙 수정 저장' }));

  test('적용 중인 규칙의 표현만 다듬으면 이미 제외된 규칙과 어긋난다고 묻지 않는다', () => {
    const { saved } = renderSettings(configWith(rule('p', POLITE), rule('c', CONCISE), rule('l', LAB)));
    expect(row(CONCISE)).toHaveTextContent('제외됨');
    startEdit(POLITE, '검토의견은 존댓말로 작성한다.');
    saveEdit();
    expect(question()).toBeNull();
    expect(saved[0].customRules).toEqual([rule('p', '검토의견은 존댓말로 작성한다.'), rule('c', CONCISE), rule('l', LAB)]);

    // 적용 중인 다른 규칙과 새로 어긋나게 고치면 계속 묻는다.
    startEdit('검토의견은 존댓말로 작성한다.', '검토의견은 존댓말로 쓰고 간수치는 목록으로 적는다.');
    saveEdit();
    expect(question()).toBeNull();
    startEdit(LAB, CONCISE.replace('쓴다', '적는다'));
    saveEdit();
    expect(question()).toHaveTextContent('기존 규칙: 검토의견은 존댓말로 쓰고 간수치는 목록으로 적는다.');
    expect(question()).not.toHaveTextContent(`기존 규칙: ${CONCISE}`);
  });

  test('질문이 떠 있을 때 다른 규칙을 고치거나 입력을 바꾸면 예전 질문을 닫아 엉뚱한 수정이 저장되지 않는다', () => {
    const { saved, add, input } = renderSettings(configWith(rule('c', CONCISE), rule('l', LAB), rule('x', '투여 경로를 적는다.')));
    startEdit(LAB, POLITE);
    saveEdit();
    expect(question()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '투여 경로를 적는다. 수정' }));
    expect(question()).toBeNull();
    expect(screen.getByRole('textbox', { name: '작성 규칙 수정' })).toHaveValue('투여 경로를 적는다.');

    startEdit(LAB, POLITE);
    saveEdit();
    fireEvent.change(screen.getByRole('textbox', { name: '작성 규칙 수정' }), { target: { value: '간수치만 적는다.' } });
    expect(question()).toBeNull();

    add(POLITE);
    expect(question()).not.toBeNull();
    fireEvent.change(input, { target: { value: '투여 용량을 적는다.' } });
    expect(question()).toBeNull();
    expect(saved).toHaveLength(0);
  });

  test('같은 문장이 두 번 저장돼 있어도 누른 규칙만 켜고 다른 규칙은 지우지 않는다', () => {
    const { saved } = renderSettings(configWith(rule('c', CONCISE), rule('p1', POLITE, false), rule('p2', ` ${POLITE}`, false)));
    const rows = screen.getAllByText(POLITE).map((item) => item.closest('.custom-rule-row')).filter(Boolean) as HTMLElement[];
    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    answer('새 규칙 사용');
    expect(saved[0].customRules).toEqual([rule('p2', ` ${POLITE}`), rule('c', CONCISE), rule('p1', POLITE, false)]);
  });
});

test('온보딩에서도 저장하기 전에 묻는다', () => {
  vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockReturnValue(new Promise(() => {}));
  const setReportConfig = vi.fn();
  render(
    <OnboardingWizard
      onClose={vi.fn()} onFinish={vi.fn()} llmConfig={baseLlmConfig} setLlmConfig={vi.fn()} providerStatuses={[]}
      onRefreshProviders={vi.fn()} onLoginCodex={vi.fn()} policy="clinical" onChangePolicy={vi.fn()}
      reportConfig={configWith(rule('c', CONCISE))} setReportConfig={setReportConfig} pathBCases={[]} setPathBCases={vi.fn()} onToast={vi.fn()}
    />,
  );
  for (let step = 0; step < 6; step += 1) fireEvent.click(screen.getByRole('button', { name: '다음 →' }));
  fireEvent.change(screen.getByPlaceholderText(/WHO-UMC로 평가하되/), { target: { value: POLITE } });
  fireEvent.click(screen.getByRole('button', { name: '+ 추가' }));
  expect(setReportConfig).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '← 이전' }));
  fireEvent.click(screen.getByRole('button', { name: '다음 →' }));
  expect(question()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '+ 추가' }));
  answer('새 규칙 사용');
  expect(summary(setReportConfig.mock.calls[0][0])).toEqual([`켜짐 ${POLITE}`, `켜짐 ${CONCISE}`]);
});

test('평가 방식을 고치는 폼은 저장하기 전에 어떤 표현 규칙이 빠질지 보여 준다', () => {
  const profile: EvaluationProfile = {
    id: 'p1', name: '합성 방식', policy: 'clinical', criteria: '', ending: 'concise', styleRules: [`검토의견은  ${CONCISE.slice(6)} `, LAB, POLITE],
    evalTools: DEFAULT_REPORT_CONFIG.evalTools, opinionParts: DEFAULT_REPORT_CONFIG.opinionParts,
  };
  renderSettings({ ...DEFAULT_REPORT_CONFIG, evaluationProfiles: [profile] });
  fireEvent.click(screen.getByRole('button', { name: '평가 방식 편집 합성 방식' }));
  const items = within(screen.getByRole('list', { name: '평가 방식 표현 규칙' })).getAllByRole('listitem');
  expect(items[0]).toHaveTextContent(`나중에 추가한 ‘${POLITE}’ 규칙과 어긋나 제외함`);
  expect(items[1]).not.toHaveTextContent('제외함');
  expect(items[2]).not.toHaveTextContent('제외함');
});

test('문장 다듬기는 고른 저장 범위의 기존 규칙과 어긋나면 적용하기 전에 알려 준다', () => {
  const reportConfig = configWith(rule('c', CONCISE));
  const curCase = makeCase({ opinion: '발진이 발생함.' });
  function Harness() {
    const drawer = useOpinionStyleDrawer({ curCase, reportConfig, reportScopedRules: [LAB] });
    return (
      <>
        <button type="button" onClick={drawer.togglePolishDrawer}>열기</button>
        <A4OpinionStyleEditor drawer={drawer} curCase={curCase} activeProfile={null} opinionStyleBusy={false}
          ruleSuggestBusy={false} canUndoOpinionStyle={false} onApplyOpinionStyle={vi.fn()} />
      </>
    );
  }
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: '열기' }));
  fireEvent.change(screen.getByRole('textbox', { name: '표현 규칙 내용' }), { target: { value: POLITE } });
  const notice = `저장하면 기존 규칙 ‘${CONCISE}’ 대신 이 규칙을 씁니다.`;
  expect(screen.queryByText(notice)).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: '공통 작성 규칙' }));
  expect(screen.getByText(notice)).toBeInTheDocument();
});

describe('채팅에서 어긋나는 규칙을 말하면 확인 카드로 묻는다', () => {
  const reply = {
    live: { ok: true, data: { reply: '초안 완료', providerUsed: 'stub', phiMasked: false } },
    parsed: { ok: true, cleanReply: '초안 완료', data: { title: '합성 제목', detail: '합성 초안 본문' }, warnings: [] },
  } as unknown as AdrJsonRetryResult;

  function setup(caseRules: string[], reportConfig: ReportConfig = DEFAULT_REPORT_CONFIG, overrides: Partial<UseAiWorkflowOptions> = {}) {
    const curCase = makeCase();
    const reportScopedRulesRef = { current: { [curCase.id]: caseRules } as Record<string, string[]> };
    const callAi = vi.fn().mockResolvedValue(reply);
    const updateReportConfig = vi.fn();
    const chat = setupWithStatefulChat({
      curCase, reportConfig, reportScopedRulesRef, updateReportConfig, callAiWithAdrJsonRetry: callAi,
      latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig } }, ...overrides,
    });
    const messages = () => chat.chatThreadsRef.current[0].messages;
    return {
      callAi, updateReportConfig, messages,
      rules: () => reportScopedRulesRef.current[curCase.id],
      send: (text: string) => act(async () => { await chat.result.current.handleSendChat(text, []); }),
      card: () => messages().find((message) => message.ruleConfirm?.status === 'pending'),
      choose: (id: 'rule_save' | 'rule_cancel') => {
        const card = messages().find((message) => message.ruleConfirm?.status === 'pending')!;
        const option = card.choicePrompt!.options.find((item) => item.id === id)!;
        act(() => chat.result.current.handleResolveChatChoice(card.id, id, option.label));
      },
    };
  }

  test('이번 보고서 규칙은 고른 뒤에 저장하고, 함께 부탁한 초안을 이어서 쓴다', async () => {
    const chat = setup(['간결 보고체로']);
    await chat.send('이번 보고서만 존댓말로 쓰고 초안 만들어줘');
    expect(chat.rules()).toEqual(['간결 보고체로']);
    expect(chat.callAi).not.toHaveBeenCalled();
    expect(chat.card()?.choicePrompt?.originalRequest).toContain('기존 규칙: 간결 보고체로');
    expect(chat.card()?.choicePrompt?.options.map((option) => option.label)).toEqual(['새 규칙 사용', '기존 규칙 유지', '저장하지 않고 답변받기']);

    chat.choose('rule_save');
    expect(chat.rules()).toEqual(['간결 보고체로', '존댓말로']);
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.callAi.mock.calls[0][0].systemPrompt).toContain('- [case] 존댓말로');
    expect(chat.callAi.mock.calls[0][0].systemPrompt).not.toContain('- [case] 간결 보고체로');
  });

  test('기존 규칙을 유지해도 함께 부탁한 초안은 기존 규칙으로 쓴다', async () => {
    const chat = setup(['간결 보고체로']);
    await chat.send('이번 보고서만 존댓말로 쓰고 초안 만들어줘');
    chat.choose('rule_cancel');
    expect(chat.rules()).toEqual(['간결 보고체로']);
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.callAi.mock.calls[0][0].systemPrompt).toContain('- [case] 간결 보고체로');
    expect(chat.messages().some((message) => message.text.includes('기존 규칙을 유지했어요'))).toBe(true);
  });

  test.each(['rule_save', 'rule_cancel'] as const)('리뷰 단계에서 %s를 골라도 함께 부탁한 초안은 쓰기로 처리한다', async (choice) => {
    const chat = setup(['간결 보고체로'], DEFAULT_REPORT_CONFIG, { chatScope: 'review' });
    await chat.send('이번 보고서만 존댓말로 쓰고 초안 만들어줘');
    chat.choose(choice);
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.callAi.mock.calls[0][0].systemPrompt).toContain('쓰기 (초안 작성)');
  });

  test('이번 보고서 규칙과 공통 규칙을 함께 말하면 어느 범위의 기존 규칙과 어긋나는지 나눠 적는다', async () => {
    const text = '이번 보고서만 존댓말로 써줘. 앞으로 모든 보고서는 존댓말로 작성해줘.';
    const details = (chat: ReturnType<typeof setup>) => chat.card()!.choicePrompt!;

    const onlyReport = setup([CONCISE], configWith(rule('l', LAB)));
    await onlyReport.send(text);
    expect(details(onlyReport).question).toBe('이번 보고서에 어느 규칙을 쓸까요?');
    expect(details(onlyReport).originalRequest).toContain(`이번 보고서의 기존 규칙: ${CONCISE}`);
    expect(details(onlyReport).originalRequest).not.toContain('기존 공통 규칙:');
    expect(details(onlyReport).originalRequest).toContain('기존 규칙을 유지하면 위의 새 규칙은 모두 저장하지 않습니다.');

    const both = setup([CONCISE], configWith(rule('c', CONCISE)));
    await both.send(text);
    expect(details(both).question).toBe('어느 규칙을 쓸까요?');
    expect(details(both).originalRequest).toContain(`기존 공통 규칙: ${CONCISE}`);
    expect(details(both).originalRequest).toContain(`이번 보고서의 기존 규칙: ${CONCISE}`);
  });

  test('취소라고 입력해도 카드에는 고른 선택지의 이름이 남는다', async () => {
    const chat = setup(['간결 보고체로']);
    await chat.send('이번 보고서만 존댓말로 써줘');
    await chat.send('규칙 저장 취소해줘');
    const card = chat.messages().find((message) => message.ruleConfirm?.conflict)!;
    expect(card.ruleConfirm?.status).toBe('cancelled');
    expect(card.choicePrompt?.resolvedRequest).toBe('기존 규칙 유지');
    expect(chat.rules()).toEqual(['간결 보고체로']);
  });

  test('어긋나지 않는 이번 보고서 규칙은 지금처럼 바로 적용한다', async () => {
    const chat = setup([LAB]);
    await chat.send('이번 보고서만 존댓말로 써줘');
    expect(chat.card()).toBeUndefined();
    expect(chat.rules()).toEqual([LAB, '존댓말로 써줘']);
  });

  test('공통 규칙 카드는 대신 빠질 기존 규칙을 적고 새 규칙과 기존 규칙 중에서 고르게 한다', async () => {
    const chat = setup([], configWith(rule('c', CONCISE), rule('l', LAB)));
    await chat.send('앞으로 모든 보고서는 존댓말로 작성해줘');
    expect(chat.card()?.choicePrompt?.originalRequest).toContain(`기존 공통 규칙: ${CONCISE}`);
    expect(chat.card()?.choicePrompt?.originalRequest).not.toContain(LAB);
    expect(chat.card()?.choicePrompt?.options.map((option) => option.label)).toEqual(['새 규칙 사용', '기존 규칙 유지', '저장하지 않고 답변받기']);
    chat.choose('rule_save');
    expect(summary(chat.updateReportConfig.mock.calls[0][0])).toEqual([
      '켜짐 앞으로 모든 보고서는 존댓말로 작성해줘', `켜짐 ${CONCISE}`, `켜짐 ${LAB}`,
    ]);
  });

  test('공통 규칙 카드에서 기존 규칙을 골라도 함께 부탁한 초안은 이어서 쓴다', async () => {
    const chat = setup([], configWith(rule('c', CONCISE)));
    await chat.send('앞으로 모든 보고서는 존댓말로 작성하고 초안 만들어줘');
    chat.choose('rule_cancel');
    expect(chat.updateReportConfig).not.toHaveBeenCalled();
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.callAi.mock.calls[0][0].systemPrompt).toContain(`- [global] ${CONCISE}`);
  });

  test('어긋나는 규칙이 없는 공통 규칙 카드를 취소하면 지금처럼 작업도 멈춘다', async () => {
    const chat = setup([], configWith(rule('l', LAB)));
    await chat.send('앞으로 모든 보고서는 존댓말로 작성하고 초안 만들어줘');
    expect(chat.card()?.choicePrompt?.options.map((option) => option.label)).toEqual(['공통 규칙 저장', '저장하지 않고 답변받기', '공통 규칙 저장 취소']);
    chat.choose('rule_cancel');
    await act(async () => { await Promise.resolve(); });
    expect(chat.callAi).not.toHaveBeenCalled();
  });
});
