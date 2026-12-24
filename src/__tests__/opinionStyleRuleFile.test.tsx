import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { createBlankCase } from '../data/seedCases';
import * as tauriSave from '../services/tauri/save';
import * as tauriSettings from '../services/tauri/settings';
import type { CustomRule } from '../types/adr';
import { parseStyleRulesMd } from '../workspace/useReferencePersistence';
import {
  installWorkspaceTestHooks,
  openReportSettingsFromHeader,
  seedEvaluationProfileSettings,
  syntheticProfile,
} from './support/workspaceTestHarness';

installWorkspaceTestHooks();

const SETTINGS_KEY = 'adr_note_settings_v1';
const LAB = '간수치 추이를 날짜와 함께 적는다.';
const OFF = '표 제목은 짧게 쓴다.';
const NEW_RULE = "검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다.";
const QUESTION = '재투여 여부를 확인했는지 묻는다.';
const BEFORE = '합성약 A 투여 후 발진이 발생하여 가능함으로 판단된다.';
const AFTER = '합성약 A 투여 후 발진이 발생하여 가능함으로 평가합니다.';
const HEADER = '# ADR Note 자유 작성 규칙\n';

/** 앱을 닫았다 열어도 남는 규칙 파일. */
let ruleFile: string;

beforeEach(() => {
  ruleFile = HEADER;
  vi.spyOn(tauriSave, 'readStyleRulesSafe').mockImplementation(async () => ruleFile);
  vi.spyOn(tauriSave, 'saveStyleRulesSafe').mockImplementation(async (content) => { ruleFile = content; });
  vi.spyOn(tauriSave, 'loadCasesSafe').mockImplementation(async () => [JSON.stringify({
    ...createBlankCase(), id: 'synthetic', isBlank: false, lastStep: 3, reviewedAt: '2026-12-24T00:00:00.000Z',
    title: '합성 사례', detail: '합성약 A 투여 후 발진.', opinion: BEFORE, showOpinion: true,
  })]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const settings = () => JSON.parse(window.localStorage.getItem(SETTINGS_KEY)!);

function seedRules(rules: CustomRule[]) {
  seedEvaluationProfileSettings([]);
  const saved = settings();
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...saved, reportConfig: { ...saved.reportConfig, customRules: rules } }));
  ruleFile = HEADER + rules.map((rule) => `- [${rule.enabled ? 'x' : ' '}] ${rule.text}`).join('\n');
}

const state = (rules: Array<{ text: string; enabled: boolean }>) => rules.map(({ text, enabled }) => ({ text, enabled }));

/** 설정 JSON과 규칙 파일이 같은 규칙을 같은 순서로 담고 있는지 본다. */
function expectBothStores(expected: Array<{ text: string; enabled: boolean }>) {
  expect(state(settings().reportConfig.customRules)).toEqual(expected);
  expect(state(parseStyleRulesMd(ruleFile))).toEqual(expected);
}

async function openCase() {
  const view = render(<App />);
  const card = await screen.findByTestId('doc-card-synthetic');
  await act(async () => { fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement); });
  return view;
}

/** 검토의견을 직접 고친 뒤 규칙 저장 창을 연다. */
async function openRuleDrawer(edited = AFTER) {
  const editor = await screen.findByTestId('opinion-editor');
  fireEvent.focus(editor);
  editor.textContent = edited;
  fireEvent.blur(editor);
  fireEvent.click(await screen.findByRole('button', { name: '이 표현을 규칙으로 저장' }));
  return screen.findByRole('region', { name: '문장 미리보기 · 규칙 저장' });
}

const scopeRadio = (drawer: HTMLElement, name: string) =>
  within(within(drawer).getByRole('group', { name: '저장 범위' })).getByRole('radio', { name });

async function saveAsCommonRule(edited = AFTER) {
  const drawer = await openRuleDrawer(edited);
  fireEvent.click(scopeRadio(drawer, '공통 작성 규칙'));
  fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }));
}

async function rulesShownAfterRestart(): Promise<string[]> {
  cleanup();
  const { container } = await openCase();
  await act(async () => { openReportSettingsFromHeader(); });
  await waitFor(() => expect(container.ownerDocument.querySelector('.custom-rule-text')).toBeInTheDocument());
  return [...container.ownerDocument.querySelectorAll('span.custom-rule-text')].map((item) => item.textContent ?? '');
}

describe('문장 다듬기에서 저장한 공통 규칙', { timeout: 15000 }, () => {
  const before = [{ id: 'lab', text: LAB, enabled: true }, { id: 'off', text: OFF, enabled: false }];

  test('설정과 규칙 파일에 함께 저장되어 앱을 다시 열어도 순서대로 남는다', async () => {
    seedRules(before);
    await openCase();
    await saveAsCommonRule();
    expectBothStores([{ text: NEW_RULE, enabled: true }, ...state(before)]);
    expect(await rulesShownAfterRestart()).toEqual([NEW_RULE, LAB, OFF]);
  });

  test('되돌리면 설정과 규칙 파일이 함께 돌아가고 앱을 다시 열어도 그대로다', async () => {
    seedRules(before);
    await openCase();
    await saveAsCommonRule();
    // 다른 설정을 바꿔 새 규칙이 규칙 파일에도 적힌 뒤에 되돌린다.
    await act(async () => { openReportSettingsFromHeader(); });
    fireEvent.click(screen.getByRole('checkbox', { name: '등록번호 표시' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(screen.getByTestId('opinion-editor').textContent).toBe(BEFORE);
    expectBothStores(state(before));
    expect(await rulesShownAfterRestart()).toEqual([LAB, OFF]);
  });

  test('하나뿐인 규칙을 되돌리면 규칙 파일에서도 지워진다', async () => {
    seedRules([]);
    await openCase();
    await saveAsCommonRule();
    expectBothStores([{ text: NEW_RULE, enabled: true }]);
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expectBothStores([]);
  });

  test.each([
    ['사용자 정의 평가 방식이 없으면 공통 규칙', false, '공통 작성 규칙'],
    ['사용자 정의 평가 방식이 있으면 그 평가 방식', true, '현재 평가 방식'],
  ])('이 보고서를 고른 뒤 평가 확인 질문으로 바꾸면 %s에 저장하고 되돌린다', async (_label, hasProfile, scope) => {
    if (hasProfile) seedEvaluationProfileSettings([syntheticProfile({ id: 'p1', name: '합성 방식', criteria: '' })], 'p1');
    else seedRules(before);
    await openCase();
    const drawer = await openRuleDrawer();
    fireEvent.click(scopeRadio(drawer, '이 보고서'));
    fireEvent.click(within(drawer).getByRole('radio', { name: '평가 확인 질문' }));
    expect(scopeRadio(drawer, '이 보고서')).toBeDisabled();
    expect(scopeRadio(drawer, scope)).toBeChecked();
    fireEvent.change(within(drawer).getByRole('textbox', { name: '평가 확인 질문 내용' }), { target: { value: QUESTION } });
    const original = settings().reportConfig;
    if (within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }).hasAttribute('disabled')) {
      fireEvent.click(within(drawer).getByRole('button', { name: '미리보기' }));
      await waitFor(() => expect(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' })).toBeEnabled());
    }
    await act(async () => { fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' })); });
    if (hasProfile) {
      expect(settings().reportConfig.evaluationProfiles[0].criteria).toBe(`- ${QUESTION}`);
      expect(ruleFile).toBe(HEADER);
    } else expectBothStores([{ text: `[평가 확인] ${QUESTION}`, enabled: true }, ...state(before)]);

    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(settings().reportConfig.evaluationProfiles).toEqual(original.evaluationProfiles);
    if (!hasProfile) expectBothStores(state(before));
  });

  test.each([
    ['설정만', false],
    ['설정과 규칙 파일을', true],
  ])('%s 읽지 못한 동안 이어서 저장한 규칙은 다시 불러온 뒤 기존 규칙과 함께 남는다', async (_label, ruleFileFails) => {
    seedRules(before);
    const saved = settings();
    let unreadable = true;
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockImplementation(async () => {
      if (unreadable) throw new Error('합성 읽기 실패');
      return saved;
    });
    vi.mocked(tauriSave.readStyleRulesSafe).mockImplementation(async () => {
      if (unreadable && ruleFileFails) throw new Error('합성 읽기 실패');
      return ruleFile;
    });
    await openCase();
    await saveAsCommonRule();
    await saveAsCommonRule(AFTER.replace('평가합니다.', '사료됩니다.'));
    unreadable = false;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /다시 불러/ })); });
    await waitFor(() => expectBothStores([
      { text: "검토의견의 마지막 문장을 '사료됩니다.'로 끝냅니다.", enabled: true }, { text: NEW_RULE, enabled: true }, ...state(before),
    ]));
  });

  test('설정 화면에서 추가·해제·삭제한 공통 규칙도 두 곳에 같은 순서로 남는다', async () => {
    seedRules(before);
    await openCase();
    await act(async () => { openReportSettingsFromHeader(); });
    const input = screen.getByPlaceholderText(/WHO-UMC로 평가하되/);
    fireEvent.change(input, { target: { value: QUESTION } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expectBothStores([{ text: QUESTION, enabled: true }, ...state(before)]);
    const row = (text: string) => screen.getByText(text, { selector: '.custom-rule-text' }).parentElement as HTMLElement;
    fireEvent.click(within(row(LAB)).getByRole('checkbox'));
    expectBothStores([{ text: QUESTION, enabled: true }, { text: LAB, enabled: false }, { text: OFF, enabled: false }]);
    fireEvent.click(within(row(OFF)).getByRole('button', { name: '×' }));
    expectBothStores([{ text: QUESTION, enabled: true }, { text: LAB, enabled: false }]);
  });
});
