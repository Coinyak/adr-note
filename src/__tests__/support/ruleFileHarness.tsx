import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, vi } from 'vitest';
import { App } from '../../App';
import { createBlankCase } from '../../data/seedCases';
import * as tauriSave from '../../services/tauri/save';
import * as tauriSettings from '../../services/tauri/settings';
import type { CustomRule } from '../../types/adr';
import { parseStyleRulesMd } from '../../workspace/useReferencePersistence';
import { openReportSettingsFromHeader, seedEvaluationProfileSettings } from './workspaceTestHarness';

const SETTINGS_KEY = 'adr_note_settings_v1';
export const RULE_FILE_HEADER = '# ADR Note 자유 작성 규칙\n';
export const OPINION_BEFORE = '합성약 A 투여 후 발진이 발생하여 가능함으로 판단된다.';
export const OPINION_AFTER = '합성약 A 투여 후 발진이 발생하여 가능함으로 평가합니다.';
/** OPINION_AFTER로 고치면 규칙 저장 창이 제안하는 규칙. */
export const SUGGESTED_RULE = "검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다.";

type RuleState = { text: string; enabled: boolean };

/** 앱을 닫았다 열어도 남는 규칙 파일. `unreadable`에 넣은 파일은 읽을 때 실패한다. */
export const disk: { ruleFile: string | null; unreadable: Array<'settings' | 'rules'> } = { ruleFile: null, unreadable: [] };

export function installRuleFileDisk() {
  beforeEach(() => {
    disk.ruleFile = RULE_FILE_HEADER;
    disk.unreadable = [];
    const readSettings = tauriSettings.readSettingsSafe;
    const read = async <T,>(source: 'settings' | 'rules', value: () => T | Promise<T>): Promise<T> => {
      if (disk.unreadable.includes(source)) throw new Error('합성 읽기 실패');
      return value();
    };
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockImplementation(() => read('settings', readSettings));
    vi.spyOn(tauriSave, 'readStyleRulesSafe').mockImplementation(() => read('rules', () => disk.ruleFile));
    vi.spyOn(tauriSave, 'saveStyleRulesSafe').mockImplementation(async (content) => { disk.ruleFile = content; });
    vi.spyOn(tauriSave, 'loadCasesSafe').mockImplementation(async () => [JSON.stringify({
      ...createBlankCase(), id: 'synthetic', isBlank: false, lastStep: 3, reviewedAt: '2026-12-24T00:00:00.000Z',
      title: '합성 사례', detail: '합성약 A 투여 후 발진.', opinion: OPINION_BEFORE, showOpinion: true,
    })]);
  });
}

export const savedSettings = () => JSON.parse(window.localStorage.getItem(SETTINGS_KEY)!);

/** 설정 JSON과 규칙 파일에 규칙을 심는다. 규칙 파일 내용을 따로 주면 두 곳을 다르게 만든다. */
export function seedRules(rules: CustomRule[], fileRules = rules, profiles: Parameters<typeof seedEvaluationProfileSettings> = [[]]) {
  seedEvaluationProfileSettings(...profiles);
  const saved = savedSettings();
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...saved, reportConfig: { ...saved.reportConfig, customRules: rules } }));
  disk.ruleFile = RULE_FILE_HEADER + fileRules.map((rule) => `- [${rule.enabled ? 'x' : ' '}] ${rule.text}`).join('\n');
}

export const ruleStates = (rules: RuleState[]) => rules.map(({ text, enabled }) => ({ text, enabled }));
export const fileRules = () => ruleStates(parseStyleRulesMd(disk.ruleFile ?? ''));

/** 설정 JSON과 규칙 파일이 같은 규칙을 같은 순서로 담고 있는지 본다. */
export function expectBothStores(expected: RuleState[]) {
  expect(ruleStates(savedSettings().reportConfig.customRules)).toEqual(expected);
  expect(fileRules()).toEqual(expected);
}

export async function openCase() {
  render(<App />);
  const card = await screen.findByTestId('doc-card-synthetic');
  await act(async () => { fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement); });
}

/** 검토의견을 직접 고친 뒤 규칙 저장 창을 연다. */
export async function openRuleDrawer(edited = OPINION_AFTER) {
  const editor = await screen.findByTestId('opinion-editor');
  fireEvent.focus(editor);
  editor.textContent = edited;
  fireEvent.blur(editor);
  fireEvent.click(await screen.findByRole('button', { name: '이 표현을 규칙으로 저장' }));
  return screen.findByRole('region', { name: '문장 미리보기 · 규칙 저장' });
}

export const scopeRadio = (drawer: HTMLElement, name: string) =>
  within(within(drawer).getByRole('group', { name: '저장 범위' })).getByRole('radio', { name });

export async function saveAsCommonRule(edited = OPINION_AFTER) {
  const drawer = await openRuleDrawer(edited);
  fireEvent.click(scopeRadio(drawer, '공통 작성 규칙'));
  fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }));
}

async function openRuleSettings(): Promise<HTMLInputElement> {
  if (!screen.queryByPlaceholderText(/WHO-UMC로 평가하되/)) await act(async () => { openReportSettingsFromHeader(); });
  return screen.findByPlaceholderText(/WHO-UMC로 평가하되/);
}

export async function addRuleInSettings(text: string) {
  const input = await openRuleSettings();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

export const ruleRow = (text: string) =>
  screen.getByText(text, { selector: 'span.custom-rule-text' }).parentElement as HTMLElement;

/** 설정 화면에 보이는 공통 규칙. */
export async function shownRules(): Promise<RuleState[]> {
  await openRuleSettings();
  return [...document.querySelectorAll('.custom-rule-row')].map((row) => ({
    text: row.querySelector('span.custom-rule-text')!.textContent ?? '',
    enabled: row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
  }));
}

/** `다시 불러오기`를 누르고 끝날 때까지 기다린다. 넘긴 파일은 이번에도 읽지 못한다. */
export async function reloadSettings(...stillUnreadable: typeof disk.unreadable) {
  disk.unreadable = stillUnreadable;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' })); });
  if (stillUnreadable.length > 0) await waitFor(() => expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeEnabled());
  else await waitFor(() => expect(screen.queryByRole('button', { name: /다시 불러/ })).not.toBeInTheDocument());
}
