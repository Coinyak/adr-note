import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { useEvaluationSettingsState } from '../components/modals/settings/useEvaluationSettingsState';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { withdrawRule } from '../domain/governance/ruleOrder';
import * as tauriSave from '../services/tauri/save';
import * as tauriSettings from '../services/tauri/settings';
import type { ChatRuleCommand } from '../domain/chatActions';
import type { ReportConfig } from '../types/adr';
import { applyChatRuleCommand } from '../workspace/ai/chatRuleCommand';
import { useAppSettings } from '../workspace/useAppSettings';
import { baseLlmConfig } from './support/useAiWorkflowHarness';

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
    act(() => { result.current.updateStyleRules([{ id: 'new', text: POLITE, enabled: true }]); });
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

test('넣은 규칙을 거두면 원래 자리로 돌리고 그 뒤에 바뀐 다른 규칙은 남긴다', () => {
  const isPolite = (rule: string) => rule === POLITE;
  expect(withdrawRule([CONCISE, LAB, POLITE], [CONCISE, LAB], isPolite)).toEqual([CONCISE, LAB]);
  expect(withdrawRule([CONCISE, LAB, POLITE], [POLITE, CONCISE, LAB], isPolite)).toEqual([POLITE, CONCISE, LAB]);
  expect(withdrawRule([CONCISE, POLITE, '새 규칙'], [POLITE, CONCISE, LAB], isPolite)).toEqual([POLITE, CONCISE, '새 규칙']);
});
