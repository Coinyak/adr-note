import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { useEvaluationSettingsState } from '../components/modals/settings/useEvaluationSettingsState';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { addNewestCustomRule, addNewestRuleText, withdrawRule } from '../domain/governance/ruleOrder';
import * as tauriSave from '../services/tauri/save';
import * as tauriSettings from '../services/tauri/settings';
import type { ChatRuleCommand } from '../domain/chatActions';
import type { ReportConfig } from '../types/adr';
import { applyChatRuleCommand } from '../workspace/ai/chatRuleCommand';
import { useAppSettings } from '../workspace/useAppSettings';
import { baseLlmConfig, makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const POLITE = '검토의견은 존댓말로 쓴다.';
const CONCISE = '검토의견은 간결 보고체로 쓴다.';
const LAB = '간수치 추이를 날짜와 함께 적는다.';

/** 존댓말 규칙을 먼저, 간결체 규칙을 나중에 저장한 공통 규칙 목록. */
const saved: ReportConfig = {
  ...DEFAULT_REPORT_CONFIG,
  customRules: [
    { id: 'concise', text: CONCISE, enabled: true },
    { id: 'lab', text: LAB, enabled: true },
    { id: 'polite', text: POLITE, enabled: true },
  ],
};
const withoutPolite: ReportConfig = { ...saved, customRules: saved.customRules.filter((rule) => rule.text !== POLITE) };

function appliedUserRules(reportConfig: ReportConfig, caseRules: string[] = []): string[] {
  return compileRules({ reportConfig, caseRules }).applied.filter((item) => item.source !== 'system').map((item) => item.text);
}

function runChatRule(ruleCommand: ChatRuleCommand, reportConfig: ReportConfig, caseRules: string[] = []) {
  return applyChatRuleCommand({
    ruleCommand, sourceText: ruleCommand.text, targetCaseSnap: createBlankCase(),
    activeReportConfig: reportConfig, activeCaseReportRules: caseRules,
    reportScopedRulesRef: { current: {} }, setReportScopedRules: vi.fn(), updateReportConfig: vi.fn(),
    threadId: 'thread', afterUser: [], appendReplyToThread: vi.fn(), showToast: vi.fn(),
  });
}

function addInSettings(reportConfig: ReportConfig): ReportConfig {
  const setReportConfig = vi.fn();
  const { result } = renderHook(() => useEvaluationSettingsState({
    activeModal: 'settings', isReportPanelVisible: true, curCase: createBlankCase(),
    reportConfig, setReportConfig, onApplyEvaluationConfig: vi.fn(), onToast: vi.fn(),
  }));
  act(() => result.current.addCustomRule(POLITE));
  expect(setReportConfig).not.toHaveBeenCalled();
  act(() => result.current.commonRules.question!.useNew());
  return setReportConfig.mock.calls[0][0];
}

function addInOnboarding(reportConfig: ReportConfig): ReportConfig {
  vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockReturnValue(new Promise(() => {}));
  const setReportConfig = vi.fn();
  render(
    <OnboardingWizard
      onClose={vi.fn()} onFinish={vi.fn()} llmConfig={baseLlmConfig} setLlmConfig={vi.fn()} providerStatuses={[]}
      onRefreshProviders={vi.fn()} onLoginCodex={vi.fn()} policy="clinical" onChangePolicy={vi.fn()}
      reportConfig={reportConfig} setReportConfig={setReportConfig} pathBCases={[]} setPathBCases={vi.fn()} onToast={vi.fn()}
    />,
  );
  for (let step = 0; step < 6; step += 1) fireEvent.click(screen.getByRole('button', { name: '다음 →' }));
  const input = document.querySelector('#modalQuiz input.field-inp') as HTMLInputElement;
  fireEvent.change(input, { target: { value: POLITE } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(setReportConfig).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '새 규칙 사용' }));
  return setReportConfig.mock.calls[0][0];
}

describe('방금 추가한 규칙은 어느 화면에서 넣어도 같은 목록의 반대 규칙보다 우선한다', () => {
  test.each([
    ['채팅', (config: ReportConfig) => runChatRule({ scope: 'global', text: POLITE }, config).activeReportConfig],
    ['설정', addInSettings],
    ['온보딩', addInOnboarding],
  ])('%s에서 공통 규칙을 새로 넣거나 다시 넣는다', (_label, add) => {
    for (const before of [withoutPolite, saved]) {
      expect(appliedUserRules(before)).toEqual([CONCISE, LAB]);
      const after = add(before);
      expect(after.customRules.map((rule) => rule.text)).toEqual([POLITE, CONCISE, LAB]);
      expect(appliedUserRules(after)).toEqual([POLITE, LAB]);
      cleanup();
    }
  });

  test('채팅에서 이번 보고서 규칙을 새로 넣거나 다시 넣는다', () => {
    for (const before of [[CONCISE, LAB], [POLITE, CONCISE, LAB]]) {
      const { activeCaseReportRules } = runChatRule({ scope: 'report', text: POLITE }, DEFAULT_REPORT_CONFIG, before);
      expect(activeCaseReportRules).toEqual([CONCISE, LAB, POLITE]);
      expect(appliedUserRules(DEFAULT_REPORT_CONFIG, activeCaseReportRules)).toEqual([LAB, POLITE]);
    }
  });

  test('규칙 파일을 읽기 전에 넣은 규칙은 읽은 규칙보다 최근 규칙으로 합친다', async () => {
    const saveRules = vi.spyOn(tauriSave, 'saveStyleRulesSafe').mockResolvedValue(undefined);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical', initialReportConfig: DEFAULT_REPORT_CONFIG, waitForPersistedSettings: true,
    }));
    act(() => { result.current.persistSettings({ reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'new', text: POLITE, enabled: true }] } }); });
    let loaded: ReturnType<typeof result.current.applyLoadedReferences> = null;
    await act(async () => {
      loaded = result.current.applyLoadedReferences({
        savedRulesMd: `# ADR Note 자유 작성 규칙\n- [x] ${CONCISE}\n- [x] ${LAB}`,
        savedDict: null, savedPathB: null, savedRefs: null, savedSettings: null,
      }, []);
    });
    expect(loaded!.map((rule) => rule.text)).toEqual([POLITE, CONCISE, LAB]);
    expect(saveRules).toHaveBeenCalledWith(`# ADR Note 자유 작성 규칙\n- [x] ${POLITE}\n- [x] ${CONCISE}\n- [x] ${LAB}`);
    expect(appliedUserRules({ ...DEFAULT_REPORT_CONFIG, customRules: loaded! })).toEqual([POLITE, LAB]);
  });
});

describe('채팅에서 규칙으로 오인한 말을 취소하면 규칙 목록이 말하기 전으로 돌아간다', () => {
  async function sendThenCancel(before: string[], change?: (rules: string[]) => string[]) {
    const curCase = makeCase();
    const reportScopedRulesRef = { current: { [curCase.id]: before } as Record<string, string[]> };
    const { result, chatThreadsRef } = setupWithStatefulChat({ curCase, reportScopedRulesRef });
    await act(async () => { await result.current.handleSendChat('이번 보고서만 존댓말로 써줘', []); });
    const applied = reportScopedRulesRef.current[curCase.id];
    if (change) reportScopedRulesRef.current = { [curCase.id]: change(applied) };
    const card = chatThreadsRef.current[0].messages.find((message) => message.ruleConfirm)!;
    await act(async () => { result.current.handleResolveChatChoice(card.id, 'rule_answer', '규칙 취소하고 답변받기'); });
    return { applied, cancelled: reportScopedRulesRef.current[curCase.id] };
  }

  test('이미 있던 규칙은 원래 자리로 돌아가고, 새로 넣은 규칙은 빠진다', async () => {
    expect(await sendThenCancel(['존댓말로 써줘', LAB])).toEqual({
      applied: [LAB, '존댓말로 써줘'], cancelled: ['존댓말로 써줘', LAB],
    });
    expect(await sendThenCancel([LAB])).toEqual({ applied: [LAB, '존댓말로 써줘'], cancelled: [LAB] });
  });

  async function sendAll(before: string[], texts: string[]) {
    const curCase = makeCase();
    const reportScopedRulesRef = { current: { [curCase.id]: before } as Record<string, string[]> };
    const { result, chatThreadsRef } = setupWithStatefulChat({ curCase, reportScopedRulesRef });
    for (const text of texts) await act(async () => { await result.current.handleSendChat(text, []); });
    const cards = chatThreadsRef.current[0].messages.filter((message) => message.ruleConfirm);
    return {
      rules: () => reportScopedRulesRef.current[curCase.id],
      cancel: (index: number) => act(async () => { result.current.handleResolveChatChoice(cards[index].id, 'rule_answer', '규칙 취소하고 답변받기'); }),
    };
  }

  test('다른 규칙이 그 뒤에 움직였어도 취소한 규칙만 원래 순서로 돌린다', async () => {
    const chat = await sendAll(['간결하게 써줘', '존댓말로 써줘', LAB], ['이번 보고서만 존댓말로 써줘', '이번 보고서만 간결하게 써줘']);
    expect(chat.rules()).toEqual([LAB, '존댓말로 써줘', '간결하게 써줘']);
    await chat.cancel(0);
    expect(chat.rules()).toEqual(['존댓말로 써줘', LAB, '간결하게 써줘']);
  });

  test('같은 말을 두 번 했어도 자리를 옮긴 첫 카드를 취소하면 원래 자리로 돌아가고, 남은 카드는 더 바꾸지 않는다', async () => {
    const chat = await sendAll(['존댓말로 써줘', LAB], ['이번 보고서만 존댓말로 써줘', '이번 보고서만 존댓말로 써줘']);
    await chat.cancel(0);
    expect(chat.rules()).toEqual(['존댓말로 써줘', LAB]);
    await chat.cancel(1);
    expect(chat.rules()).toEqual(['존댓말로 써줘', LAB]);
  });

  test('띄어쓰기만 다른 규칙을 다시 말하면 두 번 넣지 않고 최근 자리로 옮긴다', async () => {
    const chat = await sendAll(['존댓말로  써줘', LAB], ['이번 보고서만 존댓말로 써줘']);
    expect(chat.rules()).toEqual([LAB, '존댓말로 써줘']);
    await chat.cancel(0);
    expect(appliedUserRules(DEFAULT_REPORT_CONFIG, chat.rules())).toEqual(['존댓말로 써줘', LAB]);
  });

  test('그 사이 목록에서 사라진 규칙을 취소로 되살리지 않는다', async () => {
    expect((await sendThenCancel(['존댓말로 써줘', LAB], () => [])).cancelled).toEqual([]);
  });
});

test('앞뒤 공백이 섞여 들어와도 같은 규칙을 두 번 넣지 않는다', () => {
  expect(addNewestCustomRule([{ id: 'p', text: POLITE, enabled: false }], ` ${POLITE} `)).toEqual([{ id: 'p', text: POLITE, enabled: true }]);
  expect(addNewestRuleText([POLITE, LAB], ` ${POLITE} `)).toEqual([LAB, POLITE]);
});

test('넣은 규칙을 거두면 원래 자리로 돌리고 그 뒤에 바뀐 다른 규칙은 남긴다', () => {
  const undo = (current: string[], previous: string[]) => withdrawRule('case', current, previous, POLITE);
  expect(undo([CONCISE, LAB, POLITE], [CONCISE, LAB])).toEqual([CONCISE, LAB]);
  expect(undo([CONCISE, LAB, POLITE], [POLITE, CONCISE, LAB])).toEqual([POLITE, CONCISE, LAB]);
  expect(undo([CONCISE, POLITE, '새 규칙'], [POLITE, CONCISE, LAB])).toEqual([POLITE, CONCISE, '새 규칙']);
  // 원래 가장 최근이던 규칙은 그 뒤에 더한 규칙 앞에 그대로 둔다.
  expect(undo([CONCISE, POLITE, '새 규칙'], [CONCISE, POLITE])).toEqual([CONCISE, POLITE, '새 규칙']);
  expect(undo([CONCISE, LAB], [POLITE, CONCISE, LAB])).toEqual([CONCISE, LAB]);
});
