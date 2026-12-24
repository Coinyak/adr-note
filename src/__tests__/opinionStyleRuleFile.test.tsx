import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  addRuleInSettings, disk, expectBothStores, installRuleFileDisk, openCase, openRuleDrawer, OPINION_BEFORE, RULE_FILE_HEADER,
  ruleRow, ruleStates, savedSettings, saveAsCommonRule, scopeRadio, seedRules, shownRules, SUGGESTED_RULE,
} from './support/ruleFileHarness';
import { installWorkspaceTestHooks, openReportSettingsFromHeader, syntheticProfile } from './support/workspaceTestHarness';

installWorkspaceTestHooks();
installRuleFileDisk();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const LAB = '간수치 추이를 날짜와 함께 적는다.';
const OFF = '표 제목은 짧게 쓴다.';
const QUESTION = '재투여 여부를 확인했는지 묻는다.';
const NEW = { text: SUGGESTED_RULE, enabled: true };
const LAB_ON = { text: LAB, enabled: true };

async function rulesShownAfterRestart() {
  cleanup();
  await openCase();
  return shownRules();
}

describe('문장 다듬기에서 저장한 공통 규칙', { timeout: 15000 }, () => {
  const before = [{ id: 'lab', text: LAB, enabled: true }, { id: 'off', text: OFF, enabled: false }];

  test('설정과 규칙 파일에 함께 저장되어 앱을 다시 열어도 순서대로 남는다', async () => {
    seedRules(before);
    await openCase();
    await saveAsCommonRule();
    expectBothStores([NEW, ...ruleStates(before)]);
    expect(await rulesShownAfterRestart()).toEqual([NEW, ...ruleStates(before)]);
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
    expect(screen.getByTestId('opinion-editor').textContent).toBe(OPINION_BEFORE);
    expectBothStores(ruleStates(before));
    expect(await rulesShownAfterRestart()).toEqual(ruleStates(before));
  });

  test.each([
    ['그대로 두면 원래 자리로 돌아간다', true, () => {}, [LAB_ON, NEW]],
    ['꺼져 있던 규칙이면 꺼진 채 원래 자리로 돌아간다', false, () => {}, [LAB_ON, { ...NEW, enabled: false }]],
    ['지웠으면 되살리지 않는다', true, () => { fireEvent.click(within(ruleRow(SUGGESTED_RULE)).getByRole('button', { name: '×' })); }, [LAB_ON]],
    ['껐으면 다시 켜지 않는다', true, () => { fireEvent.click(within(ruleRow(SUGGESTED_RULE)).getByRole('checkbox')); }, [LAB_ON, { ...NEW, enabled: false }]],
    ['새 규칙을 더했으면 그 규칙을 남긴다', true, () => addRuleInSettings(QUESTION), [{ text: QUESTION, enabled: true }, LAB_ON, NEW]],
  ])('이미 있던 규칙을 다시 저장한 뒤 되돌리기: 그 사이 설정에서 %s', async (_label, wasEnabled, changeInSettings, expected) => {
    seedRules([{ id: 'lab', ...LAB_ON }, { id: 'again', text: SUGGESTED_RULE, enabled: wasEnabled }]);
    await openCase();
    await saveAsCommonRule();
    expectBothStores([NEW, LAB_ON]);
    await shownRules();
    await changeInSettings();
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expectBothStores(expected);
    expect(await rulesShownAfterRestart()).toEqual(expected);
  });

  test('하나뿐인 규칙을 되돌리면 규칙 파일에서도 지워진다', async () => {
    seedRules([]);
    await openCase();
    await saveAsCommonRule();
    expectBothStores([NEW]);
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expectBothStores([]);
  });

  test.each([
    ['사용자 정의 평가 방식이 없으면 공통 규칙', false, '공통 작성 규칙'],
    ['사용자 정의 평가 방식이 있으면 그 평가 방식', true, '현재 평가 방식'],
  ])('이 보고서를 고른 뒤 평가 확인 질문으로 바꾸면 %s에 저장하고 되돌린다', async (_label, hasProfile, scope) => {
    if (hasProfile) seedRules([], [], [[syntheticProfile({ id: 'p1', name: '합성 방식', criteria: '' })], 'p1']);
    else seedRules(before);
    await openCase();
    const drawer = await openRuleDrawer();
    fireEvent.click(scopeRadio(drawer, '이 보고서'));
    fireEvent.click(within(drawer).getByRole('radio', { name: '평가 확인 질문' }));
    expect(scopeRadio(drawer, '이 보고서')).toBeDisabled();
    expect(scopeRadio(drawer, scope)).toBeChecked();
    fireEvent.change(within(drawer).getByRole('textbox', { name: '평가 확인 질문 내용' }), { target: { value: QUESTION } });
    const original = savedSettings().reportConfig;
    const save = within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' });
    await waitFor(() => expect(save).toBeEnabled());
    await act(async () => { fireEvent.click(save); });
    if (hasProfile) {
      expect(savedSettings().reportConfig.evaluationProfiles[0].criteria).toBe(`- ${QUESTION}`);
      expect(disk.ruleFile).toBe(RULE_FILE_HEADER);
    } else expectBothStores([{ text: `[평가 확인] ${QUESTION}`, enabled: true }, ...ruleStates(before)]);

    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(savedSettings().reportConfig.evaluationProfiles).toEqual(original.evaluationProfiles);
    if (!hasProfile) expectBothStores(ruleStates(before));
  });

  test('설정 화면에서 추가·해제·삭제한 공통 규칙도 두 곳에 같은 순서로 남는다', async () => {
    seedRules(before);
    await openCase();
    await addRuleInSettings(QUESTION);
    expectBothStores([{ text: QUESTION, enabled: true }, ...ruleStates(before)]);
    fireEvent.click(within(ruleRow(LAB)).getByRole('checkbox'));
    expectBothStores([{ text: QUESTION, enabled: true }, { text: LAB, enabled: false }, { text: OFF, enabled: false }]);
    fireEvent.click(within(ruleRow(OFF)).getByRole('button', { name: '×' }));
    expectBothStores([{ text: QUESTION, enabled: true }, { text: LAB, enabled: false }]);
  });
});
