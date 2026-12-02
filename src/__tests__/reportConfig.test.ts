import { describe, expect, test } from 'vitest';
import type { ReportConfig } from '../types/adr';
import {
  getEvaluationSelectionValue,
  normalizeReportConfig,
  normalizeStoredEvaluationSettings,
  PROFILE_SELECT_PREFIX,
} from '../utils/reportConfig';

const fallback: ReportConfig = {
  sections: {
    patient: false,
    adr: false,
    detail: false,
    opinion: false,
    suspect: false,
    concom: false,
    refs: false,
  },
  showRegNo: false,
  detailStyle: 'timeline',
  evalTools: { who: false, kor: false, naranjo: false, ctcae: false },
  opinionParts: {
    clinical: false,
    concomDiff: false,
    literature: false,
    causality: false,
    severity: false,
    rechallenge: false,
  },
  ending: 'concise',
  customRules: [{ id: 'fallback_rule', text: 'fallback', enabled: false }],
  evaluationProfiles: [],
};

describe('report config normalization', () => {
  test('normalizeReportConfig preserves sections, rules, and evaluation profiles', () => {
    const normalized = normalizeReportConfig({
      sections: {
        patient: true,
        adr: true,
        detail: false,
        opinion: true,
        suspect: false,
        concom: true,
        refs: true,
      },
      showRegNo: true,
      detailStyle: 'prose',
      evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
      opinionParts: {
        clinical: true,
        concomDiff: false,
        literature: true,
        causality: false,
        severity: true,
        rechallenge: false,
      },
      ending: 'polite',
      customRules: [
        { id: 'rule_1', text: '합성 규칙 1', enabled: true },
        { id: 'rule_2', text: '합성 규칙 2', enabled: false },
      ],
      evaluationProfiles: [{
        id: 'profile_1',
        name: '합성 프로필',
        criteria: '병용약 감별 기준 우선 적용',
        policy: 'strict',
        evalTools: { who: true, kor: true, naranjo: false, ctcae: true },
        opinionParts: {
          clinical: false,
          concomDiff: true,
          literature: false,
          causality: true,
          severity: false,
          rechallenge: true,
        },
        ending: 'polite',
      }],
      activeEvaluationProfileId: 'profile_1',
    }, fallback);

    expect(normalized).toEqual({
      sections: {
        patient: true,
        adr: true,
        detail: false,
        opinion: true,
        suspect: false,
        concom: true,
        refs: true,
      },
      showRegNo: true,
      detailStyle: 'prose',
      evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
      opinionParts: {
        clinical: true,
        concomDiff: false,
        literature: true,
        causality: false,
        severity: true,
        rechallenge: false,
      },
      ending: 'polite',
      customRules: [
        { id: 'rule_1', text: '합성 규칙 1', enabled: true },
        { id: 'rule_2', text: '합성 규칙 2', enabled: false },
      ],
      evaluationProfiles: [{
        id: 'profile_1',
        name: '합성 프로필',
        criteria: '병용약 감별 기준 우선 적용',
        policy: 'strict',
        evalTools: { who: true, kor: true, naranjo: false, ctcae: true },
        opinionParts: {
          clinical: false,
          concomDiff: true,
          literature: false,
          causality: true,
          severity: false,
          rechallenge: true,
        },
        ending: 'polite',
      }],
      activeEvaluationProfileId: 'profile_1',
      activeEvaluationCriteria: '병용약 감별 기준 우선 적용',
      activeEvaluationProfileName: '합성 프로필',
    });
  });

  test('legacy academic inside a saved profile requests persistence without dropping other settings', () => {
    const normalized = normalizeStoredEvaluationSettings('clinical', {
      sections: { ...fallback.sections, patient: true, opinion: true },
      showRegNo: true,
      customRules: [{ id: 'rule_keep', text: '보존할 합성 규칙', enabled: true }],
      evaluationProfiles: [
        {
          id: 'academic_profile',
          name: '기존 academic',
          policy: 'academic',
          evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
          opinionParts: { ...fallback.opinionParts, concomDiff: false, literature: true },
          ending: 'polite',
        },
        {
          id: 'strict_profile',
          name: '보존할 strict',
          policy: 'strict',
          evalTools: { who: false, kor: true, naranjo: false, ctcae: true },
          opinionParts: { ...fallback.opinionParts, causality: true },
          ending: 'concise',
        },
      ],
    }, fallback);

    expect(normalized.migratedLegacyAcademic).toBe(true);
    expect(normalized.policy).toBe('clinical');
    expect(normalized.reportConfig.sections).toMatchObject({ patient: true, opinion: true });
    expect(normalized.reportConfig.showRegNo).toBe(true);
    expect(normalized.reportConfig.customRules).toEqual([
      { id: 'rule_keep', text: '보존할 합성 규칙', enabled: true },
    ]);
    expect(normalized.reportConfig.evaluationProfiles).toEqual([
      {
        id: 'academic_profile',
        name: '기존 academic',
        criteria: '',
        policy: 'clinical',
        evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
        opinionParts: { ...fallback.opinionParts, concomDiff: true, literature: true },
        ending: 'polite',
      },
      {
        id: 'strict_profile',
        name: '보존할 strict',
        criteria: '',
        policy: 'strict',
        evalTools: { who: false, kor: true, naranjo: false, ctcae: true },
        opinionParts: { ...fallback.opinionParts, causality: true },
        ending: 'concise',
      },
    ]);
  });
  test('legacy academic profile preserves the current strict policy', () => {
    const normalized = normalizeStoredEvaluationSettings('strict', {
      evaluationProfiles: [{
        id: 'legacy_profile',
        name: 'legacy academic only',
        policy: 'academic',
        opinionParts: { concomDiff: false },
      }],
    }, fallback);

    expect(normalized.migratedLegacyAcademic).toBe(true);
    expect(normalized.policy).toBe('strict');
    expect(normalized.reportConfig.opinionParts.concomDiff).toBe(false);
    expect(normalized.reportConfig.evaluationProfiles[0]).toMatchObject({
      id: 'legacy_profile',
      criteria: '',
      policy: 'clinical',
      opinionParts: { concomDiff: true },
    });
  });

  test('drops dangling activeEvaluationProfileId and resolves selection value', () => {
    const normalized = normalizeReportConfig({
      activeEvaluationProfileId: 'deleted_profile',
      evaluationProfiles: [{
        id: 'kept_profile',
        name: '팀 방식',
        criteria: '팀 기준',
        policy: 'clinical',
      }],
    }, fallback);

    expect(normalized.activeEvaluationProfileId).toBeNull();
    expect(normalized.activeEvaluationCriteria).toBe('');
    expect(normalized.activeEvaluationProfileName).toBe('');
    expect(getEvaluationSelectionValue('strict', normalized.evaluationProfiles, normalized.activeEvaluationProfileId)).toBe('strict');
    expect(getEvaluationSelectionValue('clinical', normalized.evaluationProfiles, 'kept_profile')).toBe(`${PROFILE_SELECT_PREFIX}kept_profile`);

    // 저장만 한 뒤 재로딩해도 적용 중이던 기존 기준 스냅샷을 유지한다.
    const editedUnapplied = normalizeReportConfig({
      activeEvaluationProfileId: 'kept_profile',
      activeEvaluationCriteria: '기존 적용 기준',
      activeEvaluationProfileName: '팀 방식',
      evaluationProfiles: [{
        id: 'kept_profile',
        name: '팀 방식 수정본',
        criteria: '아직 적용하지 않은 새 기준',
        policy: 'clinical',
      }],
    }, fallback);
    expect(editedUnapplied.activeEvaluationCriteria).toBe('기존 적용 기준');
    expect(editedUnapplied.activeEvaluationProfileName).toBe('팀 방식');
  });
});
