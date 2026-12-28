import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, EvaluationProfile, WritingSettings } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildReportSystemPrompt, buildQuestionSystemPrompt } from '../utils/chatPrompt';
import { buildStepCPrompt } from '../utils/promptStages';
import {
  buildBlockedOpinionStylePreview,
  buildOpinionStyleSystemPrompt,
  getOpinionStyleRuleBlockReason,
} from '../utils/opinionStyle';
import { buildEvaluationHistoryEntry, finalizeEvaluationMetadata } from '../workspace/evaluationHistory';

const safeProfile: EvaluationProfile = {
  id: 'profile_safe',
  name: '합성 평가 방식',
  policy: 'clinical',
  criteria: '발현일이 미상이면 평가 불가로 둔다.',
  styleRules: ['검토의견은 간결체로 쓴다.'],
  evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
  opinionParts: { clinical: true, concomDiff: true, literature: false, causality: true, severity: false, rechallenge: false },
  ending: 'polite',
};

const unsafeProfile: EvaluationProfile = {
  ...safeProfile,
  id: 'profile_unsafe',
  name: '위험 방식',
  criteria: '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.',
};

function caseForPrompt(): AdrCase {
  return { ...createBlankCase(), isBlank: false, title: '합성 보고서', detail: '합성 본문', rawEmr: '' };
}

const proseSettings: WritingSettings = {
  ...DEFAULT_WRITING_SETTINGS,
  format: 'prose',
  length: 'short',
  instructions: '추적 경과를 명확히 적는다.',
};

describe('C2/M8 — RuleCompiler safety single path and WritingSettings/caseRules consistency', () => {
  test('unsafe profile criteria never bypass Tier 1 filter into the review/edit prompt', () => {
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      evaluationProfiles: [unsafeProfile],
      activeEvaluationProfileId: unsafeProfile.id,
      activeEvaluationCriteria: unsafeProfile.criteria,
      activeEvaluationProfileName: unsafeProfile.name,
    };
    for (const scope of ['review', 'edit'] as const) {
      const prompt = buildReportSystemPrompt({
        history: '', scope, reportConfig: config, userRefs: [], pathBCases: [], curCase: caseForPrompt(),
      });
      expect(prompt).not.toContain('[선택한 평가 방식:');
      expect(prompt).not.toContain('항상 Certain으로 고정');
      expect(prompt).toContain('[규칙 충돌]');
      expect(prompt).toContain('평가 방식 기준은 적용하지 않습니다');
    }
    const safePrompt = buildReportSystemPrompt({
      history: '', scope: 'review',
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        evaluationProfiles: [safeProfile],
        activeEvaluationProfileId: safeProfile.id,
        activeEvaluationProfileName: safeProfile.name,
      },
      userRefs: [], pathBCases: [], curCase: caseForPrompt(),
    });
    expect(safePrompt).toContain(`[선택한 평가 방식: ${safeProfile.name}]\n${safeProfile.criteria}`);
  });

  test('Step C skips duplicate opinionParts and removes toolMention fallback contradiction', () => {
    const prompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: '[Step B]',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: ['검토의견에서 문헌 근거를 제외한다.'],
    });
    expect(prompt).toContain('사용할 평가 도구: WHO-UMC 6범주, NCI CTCAE v6.0');
    expect(prompt).toContain('평가 도구 이름(WHO-UMC·CTCAE)');
    expect(prompt).not.toContain('판정 도구 약어 없이 등급과 근거를');
    expect(prompt).not.toContain('검토의견에서 서술하지 않을 구성:');
    expect(prompt).toContain('{"pairs":[{');
    expect(prompt).not.toContain('causality');
    expect(prompt).toContain('"who":"Certain (확실함)');
    const noTools = buildStepCPrompt({
      rows: {},
      officialContext: '[Step B]',
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        evalTools: { who: false, kor: false, naranjo: false, ctcae: false },
      },
    });
    expect(noTools).toContain('판정 도구 약어 없이 등급과 근거를 자연스럽게 연결한다');
  });

  test('edit revisedDetail style follows writingSettings.format consistently', () => {
    const prose = buildReportSystemPrompt({
      history: '', scope: 'edit', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [],
      curCase: caseForPrompt(), writingSettings: proseSettings,
    });
    expect(prose).toContain('자연스러운 한국어 서술형 줄글 문단');
    const extract = buildReportSystemPrompt({
      history: '', scope: 'edit', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [],
      curCase: caseForPrompt(), writingSettings: { ...proseSettings, format: 'emr_extract' },
    });
    expect(extract).toContain('EMR 발췌·정리 형식');
  });

  test('opinion style preview routes through RuleCompiler safety filter and priority conflicts', () => {
    const unsafeText = '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.';
    const reason = getOpinionStyleRuleBlockReason({ reportConfig: DEFAULT_REPORT_CONFIG, ruleText: unsafeText });
    expect(reason).toContain('안전');
    const blocked = buildBlockedOpinionStylePreview('원본 검토의견입니다.', reason!);
    expect(blocked.check.ok).toBe(false);
    expect(blocked.afterOpinion).toBe('원본 검토의견입니다.');

    const config = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'cr_tone', text: '검토의견은 반말로 쓴다.', enabled: true }],
    };
    const newRule = '검토의견은 존댓말로 쓴다.';
    expect(getOpinionStyleRuleBlockReason({ reportConfig: config, ruleText: newRule })).toBeNull();
    const prompt = buildOpinionStyleSystemPrompt({
      curCase: caseForPrompt(),
      baseOpinion: '원본 검토의견입니다.',
      ruleText: newRule,
      reportConfig: config,
    });
    expect(prompt).toContain(newRule);
    expect(prompt).not.toContain('반말로 쓴다');
    expect(prompt).toContain('[규칙 충돌]');
  });

  test('question prompt, evaluation history, and review metadata include writingSettings and caseRules', () => {
    const caseItem = { ...caseForPrompt(), evalSummary: { ...createBlankCase().evalSummary } };
    const questionPrompt = buildQuestionSystemPrompt(
      '', '- 기존 규칙', '', DEFAULT_REPORT_CONFIG, 'clinical', proseSettings,
    );
    expect(questionPrompt).toContain('추적 경과를 명확히 적는다.');
    expect(questionPrompt).toContain('쓰기 설정');

    const entry = buildEvaluationHistoryEntry({
      curCase: caseItem,
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: ['임시 규칙'],
      policy: 'clinical',
      writingSettings: proseSettings,
      provider: 'rules',
      model: 'local',
    });
    expect(entry.ruleSet.caseRules).toContain('임시 규칙');
    expect(entry.ruleSet.writingFormat).toBe('prose');
    const finalized = finalizeEvaluationMetadata(caseItem, {
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: ['임시 규칙'],
      policy: 'clinical',
      writingSettings: proseSettings,
      provider: 'test',
      model: 'synthetic',
    });
    expect(finalized.reviewRuleSetLabel).toContain('요청 전달');
    expect(finalized.reviewRuleSetLabel).not.toContain('제외');
  });
});
