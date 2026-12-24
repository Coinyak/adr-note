import { expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { PersistedSettings } from '../services/tauri/settings';
import type { EvaluationProfile, ReportConfig } from '../types/adr';
import { mergePendingReportConfig, queueSettingsPatch, type PendingSettings } from '../workspace/pendingSettings';

const profile = (id: string): EvaluationProfile => ({
  id, name: id, criteria: '', policy: 'clinical', ending: 'concise',
  evalTools: DEFAULT_REPORT_CONFIG.evalTools, opinionParts: DEFAULT_REPORT_CONFIG.opinionParts,
});
const rule = (text: string) => ({ id: text, text, enabled: true });

/** 설정을 읽지 못한 동안 이어서 저장한 설정들을 모은다. */
function queue(...edits: Array<(config: ReportConfig) => ReportConfig>): PendingSettings {
  let latest: PersistedSettings = { onboardingDone: true, reportConfig: DEFAULT_REPORT_CONFIG };
  let pending: PendingSettings = {};
  for (const edit of edits) {
    const patch = { reportConfig: edit(latest.reportConfig!) };
    pending = queueSettingsPatch(pending, latest, patch);
    latest = { ...latest, ...patch };
  }
  return pending;
}

const saved: ReportConfig = {
  ...DEFAULT_REPORT_CONFIG, ending: 'polite', showRegNo: !DEFAULT_REPORT_CONFIG.showRegNo,
  evaluationProfiles: [profile('saved')], activeEvaluationProfileId: 'saved', customRules: [rule('저장된 규칙')],
};

test('읽지 못한 동안 바꾼 항목만 저장된 설정에 얹는다', () => {
  const pending = queue(
    (config) => ({ ...config, customRules: [rule('새 규칙')] }),
    (config) => ({ ...config, detailStyle: 'prose' }),
  );
  expect(pending.reportConfig).toEqual({ customRules: [rule('새 규칙')], detailStyle: 'prose' });
  expect(mergePendingReportConfig(saved, pending.reportConfig)).toEqual({
    ...saved, detailStyle: 'prose', customRules: [rule('새 규칙'), rule('저장된 규칙')],
  });
});

test('바꿨다가 되돌린 항목은 마지막에 고른 값을 쓴다', () => {
  const pending = queue((config) => ({ ...config, ending: 'polite' }), (config) => ({ ...config, ending: 'concise' }));
  expect(mergePendingReportConfig(saved, pending.reportConfig).ending).toBe('concise');
});

test('읽지 못한 동안 만든 평가 방식은 저장된 평가 방식과 함께 남는다', () => {
  const pending = queue((config) => ({ ...config, evaluationProfiles: [profile('new')], activeEvaluationProfileId: 'new' }));
  const merged = mergePendingReportConfig(saved, pending.reportConfig);
  expect(merged.evaluationProfiles.map((item) => item.id)).toEqual(['new', 'saved']);
  expect(merged.activeEvaluationProfileId).toBe('new');
});

test('보고서 설정을 바꾸지 않았으면 저장된 설정을 그대로 쓴다', () => {
  const pending = queueSettingsPatch({}, { onboardingDone: true, reportConfig: DEFAULT_REPORT_CONFIG }, { theme: 'clean' });
  expect(pending).toEqual({ theme: 'clean' });
  expect(mergePendingReportConfig(saved, pending.reportConfig)).toBe(saved);
});

test('띄어쓰기 수만 다른 규칙은 합칠 때 두 번 넣지 않고 새로 저장한 것을 남긴다', () => {
  const stored = { ...saved, customRules: [rule('존댓말로  쓴다'), rule('저장된 규칙')] };
  expect(mergePendingReportConfig(stored, { customRules: [rule('존댓말로 쓴다')] }).customRules)
    .toEqual([rule('존댓말로 쓴다'), rule('저장된 규칙')]);
});
