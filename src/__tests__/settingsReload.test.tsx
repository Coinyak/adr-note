import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import * as tauriSave from '../services/tauri/save';
import {
  addRuleInSettings, disk, expectBothStores, fileRules, installRuleFileDisk, openCase, OPINION_AFTER, reloadSettings,
  ruleRow, savedSettings, saveAsCommonRule, seedRules, shownRules, SUGGESTED_RULE,
} from './support/ruleFileHarness';
import { installWorkspaceTestHooks, openNewBlankInEditor, syntheticProfile } from './support/workspaceTestHarness';

installWorkspaceTestHooks();
installRuleFileDisk();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const on = (text: string) => ({ id: text, text, enabled: true });
const off = (text: string) => ({ id: text, text, enabled: false });
const state = (...rules: Array<{ text: string; enabled: boolean }>) => rules.map(({ text, enabled }) => ({ text, enabled }));

const LAB = on('간수치 추이를 날짜와 함께 적는다.');
const TITLE = off('표 제목은 짧게 쓴다.');
const OLD = on('설정에만 남은 예전 규칙을 쓴다.');
const NEW = on('약물명은 성분명으로 적는다.');

describe('읽지 못한 설정을 다시 불러올 때의 공통 규칙', { timeout: 15000 }, () => {
  describe('설정만 읽지 못했으면', () => {
    test('규칙 파일의 규칙을 그대로 쓰고, 다음 편집에서도 지우지 않는다', async () => {
      seedRules([OLD], [LAB, TITLE]);
      disk.unreadable = ['settings'];
      await openCase();
      expect(await shownRules()).toEqual(state(LAB, TITLE));
      await reloadSettings();
      expect(await shownRules()).toEqual(state(LAB, TITLE));
      expect(fileRules()).toEqual(state(LAB, TITLE));
      await addRuleInSettings(NEW.text);
      expect(await shownRules()).toEqual(state(NEW, LAB, TITLE));
      expectBothStores(state(NEW, LAB, TITLE));
    });

    test('그동안 추가하고 해제한 규칙이 예전 값으로 돌아가지 않는다', async () => {
      seedRules([OLD], [LAB, TITLE]);
      disk.unreadable = ['settings'];
      await openCase();
      await addRuleInSettings(NEW.text);
      fireEvent.click(within(ruleRow(LAB.text)).getByRole('checkbox'));
      const edited = state(NEW, off(LAB.text), TITLE);
      await reloadSettings();
      expect(await shownRules()).toEqual(edited);
      expectBothStores(edited);
    });

    test('그동안 모두 지운 규칙이 되살아나지 않는다', async () => {
      seedRules([OLD], [LAB]);
      disk.unreadable = ['settings'];
      await openCase();
      await shownRules();
      fireEvent.click(within(ruleRow(LAB.text)).getByRole('button', { name: '×' }));
      await reloadSettings();
      expect(await shownRules()).toEqual([]);
      expectBothStores([]);
    });

    test.each([['비어 있으면', []], ['없으면', null]])('규칙 파일이 %s 설정의 규칙을 쓴다', async (_label, file) => {
      seedRules([OLD], []);
      if (file === null) disk.ruleFile = null;
      disk.unreadable = ['settings'];
      await openCase();
      await reloadSettings();
      expect(await shownRules()).toEqual(state(OLD));
      await addRuleInSettings(NEW.text);
      expectBothStores(state(NEW, OLD));
    });

    test.each([
      ['설정만', ['settings']],
      ['규칙 파일까지', ['settings', 'rules']],
    ] as const)('규칙 파일이 비어 있고 %s 읽지 못한 동안 추가한 규칙은 설정의 규칙과 합친다', async (_label, unreadable) => {
      seedRules([OLD], []);
      disk.unreadable = [...unreadable];
      await openCase();
      await addRuleInSettings(NEW.text);
      await reloadSettings();
      expect(await shownRules()).toEqual(state(NEW, OLD));
      expectBothStores(state(NEW, OLD));
    });

    test('그동안 공통 규칙을 저장해도 저장된 평가 방식과 표현 설정을 지우지 않는다', async () => {
      const profile = syntheticProfile({ id: 'p1', name: '합성 방식', criteria: '동시 중단 한계를 적는다.', ending: 'polite' });
      seedRules([LAB], [LAB], [[profile], 'p1']);
      const before = savedSettings().reportConfig;
      disk.unreadable = ['settings'];
      await openCase();
      await saveAsCommonRule();
      await reloadSettings();
      const after = savedSettings().reportConfig;
      expect(after.evaluationProfiles.map((item: { name: string }) => item.name)).toEqual(['합성 방식']);
      expect(after).toMatchObject({ activeEvaluationProfileId: 'p1', evalTools: before.evalTools, opinionParts: before.opinionParts });
      expectBothStores(state(on(SUGGESTED_RULE), LAB));

      fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
      expect(savedSettings().reportConfig.evaluationProfiles).toEqual(after.evaluationProfiles);
      expectBothStores(state(LAB));
    });
  });

  describe('규칙 파일만 읽지 못했으면', () => {
    test('다시 읽은 규칙이 화면에 나오고, 다음 편집에서도 지워지지 않는다', async () => {
      seedRules([OLD], [LAB, TITLE]);
      disk.unreadable = ['rules'];
      await openCase();
      expect(await shownRules()).toEqual(state(OLD));
      await reloadSettings();
      expect(await shownRules()).toEqual(state(LAB, TITLE));
      await addRuleInSettings(NEW.text);
      expect(await shownRules()).toEqual(state(NEW, LAB, TITLE));
      expectBothStores(state(NEW, LAB, TITLE));
    });

    test('그동안 추가한 규칙은 다시 읽은 규칙과 합쳐 화면과 파일에 남는다', async () => {
      seedRules([LAB], [LAB, TITLE]);
      disk.unreadable = ['rules'];
      await openCase();
      await addRuleInSettings(NEW.text);
      await reloadSettings();
      expect(await shownRules()).toEqual(state(NEW, LAB, TITLE));
      expect(fileRules()).toEqual(state(NEW, LAB, TITLE));
    });

    test('규칙 파일이 비어 있으면 설정의 규칙을 그대로 쓴다', async () => {
      seedRules([OLD], []);
      disk.unreadable = ['rules'];
      await openCase();
      await reloadSettings();
      expect(await shownRules()).toEqual(state(OLD));
    });
  });

  test('다시 불러오기가 나눠서 성공해도 그 사이에 추가한 규칙과 저장된 규칙이 모두 남는다', async () => {
    seedRules([LAB], [LAB, TITLE]);
    disk.unreadable = ['settings', 'rules'];
    await openCase();
    await addRuleInSettings(NEW.text);
    await reloadSettings('settings', 'rules');
    expect(await shownRules()).toEqual(state(NEW));
    await reloadSettings('rules');
    expect(await shownRules()).toEqual(state(NEW, LAB));
    const LATER = on('검사 수치에는 단위를 적는다.');
    await addRuleInSettings(LATER.text);
    await reloadSettings();
    expect(await shownRules()).toEqual(state(LATER, NEW, LAB, TITLE));
    expect(fileRules()).toEqual(state(LATER, NEW, LAB, TITLE));
  });

  test('문서만 읽지 못했으면 다시 불러와도 그동안 바꾼 규칙과 설정이 그대로다', async () => {
    seedRules([LAB, TITLE]);
    vi.mocked(tauriSave.loadCasesSafe).mockRejectedValueOnce(new Error('합성 읽기 실패'));
    render(<App />);
    await screen.findByRole('button', { name: '다시 불러오기' });
    openNewBlankInEditor();
    await addRuleInSettings(NEW.text);
    fireEvent.click(screen.getByRole('checkbox', { name: '등록번호 표시' }));
    const before = savedSettings().reportConfig;
    await reloadSettings();
    expect(await shownRules()).toEqual(state(NEW, LAB, TITLE));
    expect(screen.getByRole('checkbox', { name: '등록번호 표시' })).toHaveProperty('checked', before.showRegNo);
    expectBothStores(state(NEW, LAB, TITLE));
  });

  test.each([
    ['설정만', ['settings']],
    ['설정과 규칙 파일을', ['settings', 'rules']],
  ] as const)('%s 읽지 못한 동안 이어서 저장한 규칙은 기존 규칙과 함께 남는다', async (_label, unreadable) => {
    seedRules([LAB, TITLE]);
    disk.unreadable = [...unreadable];
    await openCase();
    await saveAsCommonRule();
    await saveAsCommonRule(OPINION_AFTER.replace('평가합니다.', '사료됩니다.'));
    await reloadSettings();
    const all = state(on("검토의견의 마지막 문장을 '사료됩니다.'로 끝냅니다."), on(SUGGESTED_RULE), LAB, TITLE);
    expect(await shownRules()).toEqual(all);
    expectBothStores(all);
  });
});

