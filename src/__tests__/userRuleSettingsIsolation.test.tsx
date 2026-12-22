import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import * as tauriAi from '../services/tauri/ai';
import {
  installWorkspaceTestHooks,
  loadSamplesAndOpenFirstFromHome,
  openNewBlankInEditor,
  seedEvaluationProfileSettings,
  syntheticProfile,
} from './support/workspaceTestHarness';

installWorkspaceTestHooks();

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

function count(text: string, needle: string): number {
  return needle ? text.split(needle).length - 1 : 0;
}

function seedVersionedSettings() {
  const legacyAcademic = {
    id: 'profile_legacy_academic',
    name: '구버전 학술 방식',
    criteria: '구버전 학술 기준 A',
    policy: 'academic',
    evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
    opinionParts: { clinical: true, concomDiff: false, literature: false, causality: true, severity: false, rechallenge: false },
    ending: 'concise',
  };
  const active = syntheticProfile({
    id: 'profile_active_b',
    name: '활성 방식 B',
    criteria: '현재 활성 기준 B만 사용한다.',
    ending: 'polite',
  });
  window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
    onboardingDone: true,
    policy: 'clinical',
    reportConfig: {
      evaluationProfiles: [legacyAcademic, active],
      activeEvaluationProfileId: active.id,
      customRules: [
        { id: 'rule_on', text: '검토의견은 존댓말로 유지한다.', enabled: true },
        { id: 'rule_off', text: '검토의견은 간결체로 쓴다.', enabled: false },
      ],
    },
    writingSettings: {
      format: 'timeline',
      length: 'standard',
      instructions: '저장된 쓰기 지침을 유지한다.',
    },
  }));
}

async function runReviewAndCapturePrompt(send: ReturnType<typeof vi.spyOn>, callIndex: number) {
  loadSamplesAndOpenFirstFromHome();
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(screen.getByRole('button', { name: '② 리뷰' })).toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
  fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(callIndex + 1));
  return (send.mock.calls[callIndex] as unknown[])[0] as { systemPrompt: string };
}

describe('B4 — 격리된 합성 설정의 저장·전환·재시작 보존', { timeout: 15000 }, () => {
  test('재시작 뒤에도 활성 평가 방식·개별 규칙 상태·쓰기 설정을 보존하고 최신 활성값만 다음 요청에 쓴다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '검토 완료\n```adr-update\n{"opinion":"합성 검토 결과입니다."}\n```',
        providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false,
      },
    });
    seedVersionedSettings();
    const first = render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    // 구버전 academic 프로필은 기존 정규화대로 clinical로 저장되고, 활성 선택은 유지된다.
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.reportConfig.evaluationProfiles[0].policy).toBe('clinical');
      expect(saved.reportConfig.evaluationProfiles.some((p: { policy?: string }) => p.policy === 'academic')).toBe(false);
      expect(saved.reportConfig.activeEvaluationProfileId).toBe('profile_active_b');
    });
    const prompt1 = await runReviewAndCapturePrompt(send, 0);
    expect(count(prompt1.systemPrompt, '현재 활성 기준 B만 사용한다.')).toBe(1);
    expect(prompt1.systemPrompt).not.toContain('구버전 학술 기준 A');
    expect(count(prompt1.systemPrompt, '검토의견은 존댓말로 유지한다.')).toBe(1);
    expect(prompt1.systemPrompt).not.toContain('검토의견은 간결체로 쓴다.');
    expect(count(prompt1.systemPrompt, '저장된 쓰기 지침을 유지한다.')).toBe(1);
    expect(prompt1.systemPrompt).toContain('[선택한 평가 방식: 활성 방식 B]');

    // 앱을 완전히 내렸다가 다시 열어(재시작 모사) 같은 설정이 복원되는지 확인한다.
    first.unmount();
    const second = render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const prompt2 = await runReviewAndCapturePrompt(send, 1);
    expect(count(prompt2.systemPrompt, '현재 활성 기준 B만 사용한다.')).toBe(1);
    expect(prompt2.systemPrompt).not.toContain('구버전 학술 기준 A');
    expect(count(prompt2.systemPrompt, '검토의견은 존댓말로 유지한다.')).toBe(1);
    expect(prompt2.systemPrompt).not.toContain('검토의견은 간결체로 쓴다.');
    expect(count(prompt2.systemPrompt, '저장된 쓰기 지침을 유지한다.')).toBe(1);
    second.unmount();
  });

  test('선택한 평가 도구만 완료 메시지·쌍별 표·로컬 대체 의견에 표시하고 내부 계산은 유지한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '검토 완료\n```adr-update\n{"opinion":"합성 검토 결과입니다."}\n```',
        providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false,
      },
    });
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      policy: 'clinical',
      reportConfig: {
        evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
        ending: 'polite',
      },
    }));
    render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
    fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 두통' } });
    fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
    fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '합성약 A' } });
    fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
    fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));
    await waitFor(() => expect(send).toHaveBeenCalled(), { timeout: 5000 });
    const chatPane = document.getElementById('chatPane') as HTMLElement;
    await waitFor(() => expect(within(chatPane).getByText(/리뷰 완료/)).toBeInTheDocument(), { timeout: 5000 });
    const messageBubble = chatPane.querySelector('.msg.ai .msg-bubble') as HTMLElement;
    const bubbleClone = messageBubble.cloneNode(true) as HTMLElement;
    bubbleClone.querySelectorAll('.msg-context-snapshot').forEach((node) => node.remove());
    const chatText = bubbleClone.textContent || '';
    expect(chatText).toContain('WHO-UMC');
    expect(chatText).toContain('Naranjo');
    expect(chatText).not.toContain('한국형');
    const rightPane = document.getElementById('rightPane') as HTMLElement;
    const pairList = rightPane.querySelector('.pair-eval-list') as HTMLElement;
    expect(pairList.textContent).toContain('Naranjo');
    expect(pairList.textContent).not.toContain('한국형 v2.0');
    expect(pairList.textContent).not.toContain('CTCAE');
    // 선택하지 않은 도구도 내부 계산값은 보존한다.
    const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    expect(saved.reportConfig.evalTools).toEqual({ who: true, kor: false, naranjo: true, ctcae: false });
  }, 20000);

  test('활성 기준 선택을 유지하고 문서별 임시 규칙은 다른 문서로 번지지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '초안을 정리했어요.\n```adr-update\n{"detail":"합성 초안 본문입니다."}\n```',
        providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false,
      },
    });
    seedEvaluationProfileSettings([syntheticProfile({ id: 'profile_base', name: '기본 합성', criteria: '기본 기준 유지' })], 'profile_base');
      const view = render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    openNewBlankInEditor();
    const composer = document.querySelector('#chatInput') as HTMLElement;
    // 문서 A: 이번 문서에만 적용되는 임시 규칙.
    composer.textContent = '이번 문서만 존댓말로 써줘.';
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(screen.getByText(/이 보고서에 한해 다음 작성부터 적용할게요/)).toBeInTheDocument());

    // 활성 기준은 저장 전까지 바뀌지 않는다(문서 A의 다음 요청에도 기존 방식만).
    composer.textContent = '합성 경과를 보고서 초안으로 작성해줘.';
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const promptA = (send.mock.calls[0] as unknown[])[0] as { systemPrompt: string };
    expect(promptA.systemPrompt).toContain('[선택한 평가 방식: 기본 합성]');
    expect(count(promptA.systemPrompt, '기본 기준 유지')).toBe(1);
    expect(promptA.systemPrompt).toContain('- [case] 존댓말로 써줘.');

    // 문서 B: 문서 A의 임시 규칙이 섞이지 않는다.
    fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
    await waitFor(() => expect(document.querySelector('#chatInput')).toBeInTheDocument());
    const composerB = document.querySelector('#chatInput') as HTMLElement;
    composerB.textContent = '다른 합성 경과를 보고서 초안으로 작성해줘.';
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const promptB = (send.mock.calls[1] as unknown[])[0] as { systemPrompt: string };
    expect(promptB.systemPrompt).not.toContain('존댓말로 써줘.');
    expect(promptB.systemPrompt).toContain('기본 기준 유지');

    // 저장된 활성 선택(activeEvaluationProfileId)은 두 문서에서 그대로 유지된다.
    const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    expect(saved.reportConfig.activeEvaluationProfileId).toBe('profile_base');
    expect(saved.reportConfig.activeEvaluationCriteria).toBe('기본 기준 유지');
    view.unmount();
  });
});
