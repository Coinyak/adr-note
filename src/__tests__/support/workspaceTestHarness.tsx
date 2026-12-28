import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { EvaluationProfile } from '../../types/adr';

export async function waitForChatPaneTextGone(pattern: RegExp) {
  const chatPane = document.getElementById('chatPane') as HTMLElement;
  await waitFor(() => expect(within(chatPane).queryByText(pattern)).not.toBeInTheDocument());
}

export async function flushChatSend() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

export function getMascotStatus() {
  return document.querySelector('.chat-mascot-status') as HTMLElement;
}

export function getTopPolicySelect() {
  const topShell = document.querySelector('.top-shell') as HTMLElement;
  return within(topShell).getByRole('combobox', { name: '평가 방식' }) as HTMLSelectElement;
}

export function openNewBlankInEditor() {
  fireEvent.click(screen.getByTestId('home-new-doc'));
}

export function loadSamplesAndOpenFirstFromHome() {
  fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
  const openBtn = screen.getByTestId('doc-card-c1').querySelector('.doc-card-open') as HTMLButtonElement;
  fireEvent.click(openBtn);
}

export function openReportSettingsFromHeader() {
  const actionsLeft = document.querySelector('.actions-left') as HTMLElement;
  fireEvent.click(within(actionsLeft).getByRole('button', { name: '평가 방식 · 규칙' }));
}

export async function openDetailedReportSettings() {
  fireEvent.click(screen.getByRole('button', { name: '설정' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '자세한 설정' })); });
  fireEvent.click(within(screen.getByTestId('detailed-settings-modal')).getByRole('button', { name: '평가 방식 · 규칙' }));
}

export function syntheticProfile(overrides: Partial<EvaluationProfile> = {}): EvaluationProfile {
  return {
    id: 'profile_default', name: '합성 프로필', criteria: '', policy: 'clinical',
    evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
    opinionParts: { clinical: true, concomDiff: false, literature: false, causality: true, severity: false, rechallenge: false },
    ending: 'concise', ...overrides,
  };
}

export function seedEvaluationProfileSettings(profiles: EvaluationProfile[], activeId: string | null = null) {
  window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
    onboardingDone: true, policy: 'clinical',
    reportConfig: {
      evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
      opinionParts: { clinical: true, concomDiff: false, literature: false, causality: true, severity: false, rechallenge: false },
      ending: 'concise', evaluationProfiles: profiles,
      ...(activeId ? { activeEvaluationProfileId: activeId } : {}),
    },
  }));
}

export function installWorkspaceTestHooks() {
  let actWarnings: string[];
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    actWarnings = [];
    const originalError = console.error;
    consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
      if (String(args[0]).includes('not wrapped in act(')) actWarnings.push(`${String(args[1])}: ${String(args[0])}`);
      else originalError(...args);
    });
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });
  afterEach(() => {
    cleanup();
    consoleError.mockRestore();
    expect(actWarnings).toEqual([]);
  });
}

export function openReviewStep() {
  fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
}

export function openProofreadTab() {
  openReviewStep();
  fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
}

export function startProofreadFromWrite() {
  openProofreadTab();
  fireEvent.click(screen.getByRole('button', { name: '교정 실행' }));
}

export function startProofreadInReview() {
  openReviewStep();
  fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
  fireEvent.click(screen.getByRole('button', { name: '교정 실행' }));
}

export function startReviewFromWrite() {
  const toolbar = document.querySelector('.workspace-toolbar') as HTMLElement;
  fireEvent.click(within(toolbar).getByRole('button', { name: '리뷰 →' }));
}

type SentRequest = { systemPrompt: string; userPrompt: string };
type SendSpy = { mock: { calls: unknown[][] } };
const sentRequests = (send: SendSpy) => send.mock.calls.map(([params]) => params as SentRequest);
const isLabelPick = ({ systemPrompt }: SentRequest) => systemPrompt.startsWith('당신은 의약품 라벨에서 문장을 찾는');

/** 리뷰 요청. 리뷰를 반영한 뒤 따로 도는 근거 문장 찾기는 세지 않는다. */
export const reviewRequests = (send: SendSpy) => sentRequests(send).filter((request) => !isLabelPick(request));
export const labelPickRequests = (send: SendSpy) => sentRequests(send).filter(isLabelPick);
