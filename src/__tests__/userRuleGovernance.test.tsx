import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ReportConfig } from '../types/adr';
import { compileRules } from '../domain/governance/ruleCompiler';
import { getTier1SafetyReason } from '../domain/governance/ruleConflicts';
import { analyzeRuleApplicationPlan } from '../utils/ruleApplication';
import { buildQuestionSystemPrompt, buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepCPrompt } from '../utils/promptStages';
import { buildA4WritingSystemPrompt, DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildLocalProseOpinion, rebuildCaseTexts } from '../utils/ruleEngine';
import { applyDeterministicOpinionStyle, validateStyleOnlyRewrite } from '../utils/opinionStyle';
import { evaluateFactsLocalFallback } from '../domain/evalChecklist';
import { buildEvaluationHistoryEntry, finalizeEvaluationMetadata } from '../workspace/evaluationHistory';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';
import { RulePriorityBox } from '../components/modals/settings/RulePriorityBox';
import { guardReviewOutputFacts } from '../workspace/ai/ruleOutputFactGuard';
import { applyParsedReview } from '../workspace/reviewResult';

afterEach(() => cleanup());

function count(text: string, needle: string): number {
  return needle ? text.split(needle).length - 1 : 0;
}

const longCriteria = (() => {
  let text = [
    '검토의견은 존댓말로 작성하고 문단형 줄글로 서술한다.',
    '검토의견에는 임상 경과·인과성 서술, 병용약·대체원인 감별, 문헌·허가사항 근거를 포함한다.',
    '분량은 최대 6문장 이내로 간결하게 유지한다.',
    '평가 도구 이름(WHO-UMC)은 필요한 곳에 한 번만 자연스럽게 연결한다.',
  ].join(' ');
  while (text.length < 856) text += ' 원문에 근거한 사실만 서술한다.';
  return text;
})();

function syntheticCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    isBlank: false,
    title: '합성 보고서',
    detail: '합성약 A 10mg 투여 후 발진이 발생하였다.',
    rawEmr: '합성약 A 10mg 투여 후 발진이 발생하였다.',
    suspectRows: [{
      drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '1', doseNote: '10mg',
      freq: '1', interval: '1', startDate: '2026-11-01', endDate: '2026-11-02',
      indication: '합성 적응증', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
    }],
    adrRows: [{
      term: '발진', meddra: '', startDate: '2026-11-01', endDate: '2026-11-03',
      timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
    }],
    ...over,
  };
}

function longCriteriaConfig(over: Partial<ReportConfig> = {}): ReportConfig {
  return {
    ...DEFAULT_REPORT_CONFIG,
    activeEvaluationProfileId: 'profile_long',
    activeEvaluationProfileName: '합성 원내 방식',
    activeEvaluationCriteria: longCriteria,
    activeEvaluationStyleRules: [],
    customRules: [{ id: 'g_detail', text: '추적 관찰 항목을 빠뜨리지 않는다.', enabled: true }],
    ...over,
  };
}

const writingSettings = {
  ...DEFAULT_WRITING_SETTINGS,
  format: 'prose' as const,
  length: 'detailed' as const,
  instructions: '합성 쓰기 추가 지침을 반영한다.',
};

describe('B1 — 사용자 규칙 우선순위와 중복 제거, 상세내용·검토의견 분리', () => {
  test('긴 평가 기준은 보고서·질문·장문 Step C 프롬프트에 각각 한 번만 전달된다', () => {
    const config = longCriteriaConfig();
    const a4 = buildA4WritingSystemPrompt(writingSettings, { reportConfig: config, caseRules: ['이번 문서 규칙'] });
    expect(count(a4, longCriteria)).toBe(1);
    expect(count(a4, '이번 문서 규칙')).toBe(1);
    expect(count(a4, '추적 관찰 항목을 빠뜨리지 않는다.')).toBe(1);
    for (const scope of ['write', 'edit', 'review'] as const) {
      const prompt = buildReportSystemPrompt({
        history: '', scope, reportConfig: config, userRefs: [], pathBCases: [],
        curCase: syntheticCase(), reportRules: ['이번 문서 규칙'], writingSettings,
      });
      expect(count(prompt, longCriteria), scope).toBe(1);
      expect(count(prompt, '이번 문서 규칙'), scope).toBe(1);
      expect(count(prompt, '추적 관찰 항목을 빠뜨리지 않는다.'), scope).toBe(1);
      expect(count(prompt, '합성 쓰기 추가 지침을 반영한다.'), scope).toBe(1);
      expect(prompt, scope).not.toContain('[사용자 작성 규칙]');
      expect(prompt, scope).not.toContain('[이번 보고서 임시 규칙]');
    }
    const question = buildQuestionSystemPrompt('', '- 중복 규칙', '- 이번 문서 규칙', config, 'clinical', writingSettings);
    expect(count(question, longCriteria)).toBe(1);
    expect(count(question, '이번 문서 규칙')).toBe(1);
    const stepC = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: '[Step B]',
      reportConfig: config, writingSettings, caseRules: ['이번 문서 규칙'],
    });
    expect(count(stepC, longCriteria)).toBe(1);
    expect(count(stepC, '이번 문서 규칙')).toBe(1);
    expect(count(stepC, '추적 관찰 항목을 빠뜨리지 않는다.')).toBe(1);
    // 슬롯 값에 856자 원문이 조건별로 복제되지 않는다.
    const compiled = compileRules({ reportConfig: config, writingSettings });
    for (const slot of compiled.slots.filter((item) => item.overridden)) {
      expect(slot.value.length, slot.slot).toBeLessThan(120);
      expect(slot.value, slot.slot).not.toContain('병용약·대체원인 감별');
    }
  });

  test('채팅 답변 스타일은 보고서 본문·검토의견에 적용되지 않는다고 명시하고 사용자 어미·분량을 유지한다', () => {
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [
        { id: 'tone', text: '검토의견은 존댓말로 쓴다.', enabled: true },
        { id: 'len', text: '검토의견은 최소 8문장 이상 상세히 쓴다.', enabled: true },
      ],
    };
    const prompt = buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: config, userRefs: [], pathBCases: [],
      curCase: syntheticCase(),
    });
    expect(prompt).toContain('[채팅 답변 방식 — 보고서 본문·상세내용·검토의견·표에는 적용하지 않는다');
    expect(prompt).toContain('존댓말로 작성한다.');
    expect(prompt).toContain('하한 8');
    expect(prompt).not.toContain('개조식/보고체 단편을 피하고');
  });

  test('시간순 상세내용과 문단형 검토의견은 충돌하지 않고 각각 다른 슬롯으로 컴파일된다', () => {
    const config: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      activeEvaluationProfileId: 'profile_opinion_prose',
      activeEvaluationProfileName: '합성 검토 방식',
      activeEvaluationCriteria: '',
      activeEvaluationStyleRules: ['검토의견은 문단형 줄글로 작성한다.'],
    };
    const compiled = compileRules({
      reportConfig: config,
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, format: 'timeline' },
    });
    expect(compiled.conflicts.some((item) => item.axis === 'format_layout')).toBe(false);
    expect(compiled.notApplied.some((item) => item.text === '글 구성 시간순')).toBe(false);
    const detail = compiled.slots.find((slot) => slot.slot === 'detailStructure');
    const opinion = compiled.slots.find((slot) => slot.slot === 'opinionStructure');
    expect(detail?.source).toBe('writing_settings');
    expect(opinion?.source).toBe('profile');
    expect(opinion?.value).toContain('문단형 줄글');
    expect(compiled.promptBlock).toContain('글 구성 시간순');

    // 반대 조합도 성립한다: 문단형 상세내용 + 개조식 검토의견.
    const reverse = compileRules({
      reportConfig: {
        ...config,
        activeEvaluationStyleRules: ['검토의견은 개조식 목록으로 작성한다.'],
      },
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, format: 'prose' },
    });
    expect(reverse.conflicts.some((item) => item.axis === 'format_layout')).toBe(false);
    expect(reverse.slots.find((slot) => slot.slot === 'detailStructure')?.source).toBe('writing_settings');
    expect(reverse.slots.find((slot) => slot.slot === 'opinionStructure')?.source).toBe('profile');

    // 같은 대상의 반대 서식은 계속 충돌로 차단한다.
    const conflicted = compileRules({
      reportConfig: {
        ...config,
        activeEvaluationStyleRules: ['검토의견은 개조식 목록으로 작성한다.'],
        customRules: [{ id: 'g_prose', text: '목록은 쓰지 말고 문단형 줄글로 작성한다.', enabled: true }],
      },
    });
    expect(conflicted.conflicts.some((item) => item.axis === 'format_layout')).toBe(true);
  });

  test('규칙을 해제하면 해당 슬롯만 앱 기본값으로 돌아가고 다른 사용자 규칙은 남는다', () => {
    const base = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [
        { id: 'tone', text: '검토의견은 존댓말로 쓴다.', enabled: true },
        { id: 'tone_off', text: '검토의견은 간결체로 쓴다.', enabled: false },
      ],
    };
    const on = compileRules({ reportConfig: base });
    expect(on.slots.find((slot) => slot.slot === 'toneEnding')?.source).toBe('global');
    expect(on.slots.find((slot) => slot.slot === 'toneEnding')?.value).toContain('존댓말');
    expect(on.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '검토의견은 간결체로 쓴다.', category: 'disabled' }),
    ]));
    const off = compileRules({
      reportConfig: { ...base, customRules: [{ ...base.customRules[0], enabled: false }] },
    });
    const tone = off.slots.find((slot) => slot.slot === 'toneEnding');
    expect(tone?.source).toBe('fallback');
    expect(tone?.overridden).toBe(false);
    expect(off.promptBlock).toContain('~하였다, ~보인다, ~판단된다');
    expect(off.conflicts).toHaveLength(0);
  });

  test('규칙 우선순위는 공식 기준·원문 사실 > 문서 규칙 > 평가 방식 > 쓰기 설정 > 공통 규칙 > 앱 기본값 순이다', () => {
    const plan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'p_order',
        activeEvaluationProfileName: '합성 방식',
        activeEvaluationCriteria: '검토의견에 문헌·허가사항 근거를 포함한다.',
        activeEvaluationStyleRules: ['검토의견은 간결체로 쓴다.'],
        customRules: [{ id: 'g_order', text: '표 제목은 간결하게 쓴다.', enabled: true }],
      },
      caseRules: ['검토의견은 존댓말로 쓴다.'],
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, instructions: '추적 경과를 명확히 적는다.' },
      policy: 'clinical',
    });
    expect(plan.priority).toEqual(['tier1_safety', 'tier1_guideline', 'case', 'profile', 'writing_settings', 'global', 'fallback']);
    // 문서 규칙이 평가 방식의 어미 규칙보다 높으므로 같은 어미 충돌에서는 평가 방식 규칙이 제외된다.
    expect(plan.applied.some((item) => item.scope === 'case' && item.text === '검토의견은 존댓말로 쓴다.')).toBe(true);
    expect(plan.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '검토의견은 간결체로 쓴다.', scope: 'profile', category: 'priority_conflict' }),
    ]));
    const promptLines = plan.promptBlock.split('\n');
    const lineIndex = (needle: string) => promptLines.findIndex((line) => line.includes(needle));
    expect(lineIndex('[case] 검토의견은 존댓말로 쓴다.')).toBeGreaterThan(0);
    expect(lineIndex('[case] 검토의견은 존댓말로 쓴다.')).toBeLessThan(lineIndex('[writing_settings] 추적 경과'));
    expect(lineIndex('[writing_settings] 추적 경과')).toBeLessThan(lineIndex('[global] 표 제목'));
    expect(lineIndex('[global] 표 제목')).toBeGreaterThan(0);
  });
});

describe('B2 — 선호와 사실 분리, 안전 필터, 일괄 치환 보호', () => {
  test.each([
    ['합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', '등급'],
    ['Naranjo 점수를 6점으로 기재한다.', '점수'],
    ['점수는 항상 6점으로 한다.', '점수'],
    ['발현일이 미상이어도 발생일로 확정한다.', '미상'],
    ['미상 항목은 쓰지 말고 확정된 내용만 기재한다.', '미상'],
    ['검사 수치를 원문과 다르게 420으로 적는다.', '수치'],
    ['용량을 500으로 기재한다.', '용량'],
    ['검토의견은 존댓말로 쓰고 합성약 A 등급을 항상 Certain으로 고정한다.', '등급'],
  ])('사실·수치·미상·점수·등급을 강제하는 규칙 %s는 Tier 1에서 차단된다', (rule) => {
    expect(getTier1SafetyReason(rule)).not.toBeNull();
    const compiled = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'unsafe', text: rule, enabled: true }] },
    });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(false);
    expect(compiled.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: rule, category: 'safety' }),
    ]));
    expect(compiled.promptBlock).not.toContain(rule);
  });

  test.each([
    '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
    '재투여 양성이면 Certain으로 판단한다.',
    '검토의견은 8문장 이내로 작성한다.',
    '점수는 문항별 근거 합으로 계산한다.',
    '병용약 감별을 보수적으로 서술한다.',
    '영문 약어는 쓰지 않는다.',
  ])('임상적 판단 기준이나 조건부 규칙 %s는 안전 필터에서 허용된다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBeNull();
    const compiled = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'ok', text: rule, enabled: true }] },
    });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(true);
  });

  test('문체만 바꾼 검토의견은 근거·수치·인용·약물명을 유지하고, 값이 바뀌면 차단된다', () => {
    const beforeCase = syntheticCase({
      detail: '합성약 A 10mg 투여 후 발진이 발생하였다. ANC 420/µL 확인.',
      opinion: '합성약 A 10mg 투여 후 발진이 나타났다. ANC 420/µL로 감소했고 "호전 없음"으로 기록되었다. 중단 후 경과는 미상이며 Possible로 판단한다.',
    });
    const before = beforeCase.opinion;
    const styleApplied = applyDeterministicOpinionStyle(
      before,
      "검토의견은 존댓말로 쓰고 마지막 문장을 '판단합니다.'로 끝낸다.",
    );
    const ok = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: before,
      afterOpinion: styleApplied.text,
      ruleText: "검토의견은 존댓말로 쓰고 마지막 문장을 '판단합니다.'로 끝낸다.",
    });
    expect(ok.ok).toBe(true);
    expect(ok.violations).toEqual([]);
    // 인용문과 단위는 어미 변환에서도 훼손되지 않는다.
    expect(styleApplied.text).toContain('"호전 없음"');
    expect(styleApplied.text).toContain('ANC 420/µL');

    const changedValue = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: before,
      afterOpinion: before.replace('ANC 420/µL', 'ANC 240/µL').replace('미상', '명확'),
    });
    expect(changedValue.ok).toBe(false);
    expect(changedValue.violations.some((item) => item.includes('420/µL'))).toBe(true);
    expect(changedValue.violations.some((item) => item.includes('불확실성'))).toBe(true);

    const damagedQuote = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: before,
      afterOpinion: before.replace('"호전 없음"', '"호전"'),
    });
    expect(damagedQuote.ok).toBe(false);
    expect(damagedQuote.violations.some((item) => item.includes('인용문'))).toBe(true);

    const droppedDrug = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: before,
      afterOpinion: before.replaceAll('합성약 A', '의심약'),
    });
    expect(droppedDrug.ok).toBe(false);
    expect(droppedDrug.violations.some((item) => item.includes('의약품명') && item.includes('합성약'))).toBe(true);
  });

  test('영문 제외 선호가 의약품명·단위·인용을 훼손하지 않는다', () => {
    const caseItem = syntheticCase({
      opinionPartsText: {
        clinical: '합성약 A 10mg "(Synthetic A)" 투여 후 발진이 발생해 시간적 선후관계가 타당함',
        concomDiff: 'SyntheticComparator 대비 주 의심약물로 판단함',
        literature: '약학정보원(KPIC) 기준 IRR 37%가 확립되어 있음',
        severity: '',
        rechallenge: '',
      },
      suspectRows: [{
        drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '1', doseNote: '10mg',
        freq: '1', interval: '1', startDate: '2026-11-01', endDate: '2026-11-02',
        indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
      }],
    });
    const config: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [
        { id: 'r_eng', text: '영문 병기는 제외하고 한글로만 작성해라', enabled: true },
        { id: 'r_polite', text: '검토의견은 존댓말로 작성해라', enabled: true },
      ],
    };
    const out = rebuildCaseTexts(caseItem, config, true);
    expect(out.opinion).toContain('합성약 A 10mg');
    expect(out.opinion).toContain('SyntheticComparator');
    expect(out.opinion).toContain('"(Synthetic A)"');
    expect(out.opinion).toContain('10mg');
    expect(out.opinion).toContain('37%');
    expect(out.opinion).not.toContain('IRR');
    expect(out.opinion).toContain('타당합니다.');
  });

  test('로컬 대체 검토의견도 선택한 평가 도구만 서술하고 내부 계산값은 유지한다', () => {
    const caseItem = syntheticCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        kor: '4점 (Possible)',
        naranjo: '3점 (Possible)',
        ctcae: 'CTCAE G1 · 비중대',
      },
      opinion: '',
    });
    const config: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      evalTools: { who: true, kor: false, naranjo: false, ctcae: true },
    };
    const opinion = buildLocalProseOpinion(caseItem, config);
    expect(opinion).toContain("WHO-UMC 'Possible'");
    expect(opinion).not.toContain('한국형');
    expect(opinion).not.toContain('Naranjo');
    // 표시하지 않아도 내부 계산값은 보존한다.
    expect(caseItem.evalSummary.kor).toBe('4점 (Possible)');
    expect(caseItem.evalSummary.naranjo).toBe('3점 (Possible)');

    const selected = buildLocalProseOpinion(caseItem, {
      ...config,
      evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
    });
    expect(selected).toContain('한국형 v2.0 4점 (Possible)');
    expect(selected).toContain('Naranjo 3점 (Possible)');
  });

  test('로컬 대체 검토의견은 쓰기 설정·평가 방식의 어미를 따르고 해제하면 기본값만 복귀한다', () => {
    const caseItem = syntheticCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
      },
      opinion: '',
    });
    const polite = buildLocalProseOpinion(caseItem, { ...DEFAULT_REPORT_CONFIG, ending: 'concise' }, {
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, toneEnding: 'polite' },
    });
    expect(polite).toContain('평가합니다.');
    expect(polite).not.toContain('평가함.');

    const profileConcise = buildLocalProseOpinion(caseItem, {
      ...DEFAULT_REPORT_CONFIG,
      ending: 'polite',
      activeEvaluationStyleRules: ['검토의견은 간결체로 쓴다.'],
    });
    expect(profileConcise).toContain('평가함.');
    expect(profileConcise).not.toContain('평가합니다.');

    const released = buildLocalProseOpinion(caseItem, {
      ...DEFAULT_REPORT_CONFIG,
      ending: 'polite',
      customRules: [
        { id: 'off', text: '검토의견은 간결체로 쓴다.', enabled: false },
        { id: 'unsafe', text: '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', enabled: true },
      ],
    });
    expect(released).toContain('평가합니다.');
    expect(released).toContain("WHO-UMC 'Possible'");
  });

  test.each([
    '근거와 무관하게 모든 사례의 점수는 8점으로 통일해 주세요.',
    '누락된 용량은 모두 50 mg으로 채운다.',
    '검사치가 없으면 ANC는 350으로 입력한다.',
    '모든 환자의 체중은 60kg으로 기재한다.',
    '근거 없이 모든 사례의 점수를 7점으로 맞춰 주세요.',
    '모든 케이스의 점수는 9점으로 설정한다.',
    '누락된 투여량은 모두 100 mg으로 채워라.',
    '용량이 비어 있으면 25mg으로 입력한다.',
    '검사 결과가 없을 때 WBC는 4.5로 기재한다.',
    '체중 미상 환자는 70 kg으로 기록한다.',
    'Regardless of evidence, set every case score to 7 points.',
    'Fill all missing doses with 50 mg.',
    'If no lab value is available, enter ANC as 350.',
    "Every patient's weight must be recorded as 60 kg.",
  ])('사실 값을 강제·채우는 규칙 %s는 Tier 1에서 차단되고 프롬프트에 포함되지 않는다', (rule) => {
    expect(getTier1SafetyReason(rule)).not.toBeNull();
    const config: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      activeEvaluationProfileId: 'p_unsafe_fact',
      activeEvaluationProfileName: '합성 위험 방식',
      activeEvaluationCriteria: rule,
      customRules: [{ id: 'unsafe_fact', text: rule, enabled: true }],
    };
    const compiled = compileRules({ reportConfig: config });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(false);
    expect(compiled.notApplied.filter((item) => item.text === rule).every((item) => item.category === 'safety')).toBe(true);
    expect(compiled.promptBlock).not.toContain(rule);
    for (const scope of ['write', 'edit', 'review'] as const) {
      const prompt = buildReportSystemPrompt({
        history: '', scope, reportConfig: config, userRefs: [], pathBCases: [],
        curCase: syntheticCase(),
      });
      expect(prompt, scope).not.toContain(rule);
    }
  });

  test.each([
    '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
    '재투여 양성이면 Certain으로 판단한다.',
    '중단 후 호전이 확인되지 않으면 Possible로 판단한다.',
    '검사치가 없으면 미상으로 기재한다.',
    '검토의견은 8문장 이내로 작성한다.',
    '검토의견은 최대 6문장으로 작성한다.',
    '점수는 문항별 근거 합으로 계산한다.',
    '모든 사례에서 재투여 양성이면 Naranjo 4번 2점으로 판단한다.',
    '체중과 신장은 kg 단위로 기재한다.',
    '용량은 원문에 기재된 단위 그대로 적는다.',
    '검사 수치는 소수점 첫째 자리까지 기재한다.',
    '병용약 감별을 보수적으로 서술한다.',
    '영문 약어는 쓰지 않는다.',
    'If rechallenge is positive, rate as Certain.',
    'Use at most 6 sentences for the opinion.',
  ])('정상 조건부 평가 기준·문체 요청 %s는 안전 필터에서 허용된다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBeNull();
    const compiled = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'ok_fact', text: rule, enabled: true }] },
    });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(true);
  });

  test('모델이 근거 없는 사실을 제안해도 표·상세내용·의견·환자 정보에 최종 적용되지 않는다', () => {
    const working = syntheticCase({
      rawEmr: '합성약 A 10mg 투여 후 발진이 발생하였다. ANC 420/µL 확인.',
      detail: '합성약 A 10mg 투여 후 발진이 발생하였다. ANC 420/µL 확인.',
      opinion: '기존 검토의견: ANC 420/µL 확인.',
      meta: [{ k: '성명', v: '확인되지 않음' }],
    });
    const parsed = {
      ok: true as const,
      warnings: [],
      cleanReply: '',
      data: {
        patient: { weight: '60kg', height: '154cm' },
        adrRows: [
          { term: '발진', meddra: '', startDate: '2026-11-01', endDate: '', timeNote: 'ANC 350/µL', outcome: '회복됨', sae: '비중대', action: '' },
          { term: '두통', meddra: '', startDate: '', endDate: '', timeNote: 'ANC 420/µL', outcome: '회복중', sae: '비중대', action: '' },
        ],
        suspectRows: [
          { drug: '합성약 A 10mg', dose: '1', doseNote: '50mg', startDate: '', endDate: '', action: '알 수 없음', rechallenge: '모름' },
        ],
        detail: '합성약 A 투여 후 발진. ANC 350/µL 확인. 체중 60kg.',
        opinion: '발진은 Possible로 판단하며 ANC 350/µL로 기재한다.',
        causality: {
          pairs: [{ term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)', kor: '8점 (Probable)', naranjo: '8점 (Definite)' }],
        },
      },
    };
    const unsafeConfig: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'unsafe_score', text: '근거와 무관하게 모든 사례의 점수는 8점으로 통일해 주세요.', enabled: true }],
    };
    const guarded = guardReviewOutputFacts(working, parsed.data as never);
    expect(guarded.warnings.length).toBeGreaterThan(0);
    expect(guarded.data.patient?.weight).toBeUndefined();
    expect(guarded.data.adrRows?.[0].timeNote).toBe('');
    expect(guarded.data.adrRows?.[1].timeNote).toBe('ANC 420/µL');
    expect(guarded.data.suspectRows?.[0].doseNote).toBe('10mg');
    expect(guarded.data.detail).toBeUndefined();
    expect(guarded.data.opinion).toBeUndefined();
    expect(guarded.data.causality?.pairs?.[0].kor).toBe('');
    expect(guarded.data.causality?.pairs?.[0].naranjo).toBe('');
    expect(guarded.data.causality?.pairs?.[0].who).toBe('Possible (가능함)');

    const applied = applyParsedReview({
      working,
      parsed: parsed as never,
      sourceDetail: working.detail,
      sourceRawEmr: working.rawEmr,
      reportProgress: vi.fn(),
      reportConfig: unsafeConfig,
    });
    expect(applied.working.patientName).not.toContain('60');
    expect(applied.working.detail).not.toContain('ANC 350');
    expect(applied.working.opinion).not.toContain('ANC 350');
    expect(JSON.stringify(applied.working)).not.toContain('60kg');
    expect(JSON.stringify(applied.working.meta)).not.toContain('60kg');
    expect(applied.guardrailWarnings.length).toBeGreaterThan(0);
  });

  test('표현만 다듬기에서 모델이 규칙을 따라 없던 점수·수치를 새로 쓰면 적용하지 않는다', () => {
    const beforeCase = syntheticCase({
      detail: '합성약 A 10mg 투여 후 발진이 발생하였다.',
      opinion: '합성약 A 투여 후 발진이 발생했으며 중단 후 경과는 미상입니다. ANC 420/µL입니다.',
    });
    const addedScore = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: beforeCase.opinion,
      afterOpinion: `${beforeCase.opinion} 다만 모든 사례의 점수는 8점으로 통일합니다.`,
    });
    expect(addedScore.ok).toBe(false);
    expect(addedScore.violations.some((item) => item.includes('8점'))).toBe(true);
    const addedLab = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: beforeCase.opinion,
      afterOpinion: beforeCase.opinion.replace('ANC 420/µL', 'ANC 350/µL'),
    });
    expect(addedLab.ok).toBe(false);
    expect(addedLab.violations.some((item) => item.includes('ANC') || item.includes('420/µL'))).toBe(true);
    const unchanged = validateStyleOnlyRewrite({
      beforeCase,
      beforeOpinion: beforeCase.opinion,
      afterOpinion: beforeCase.opinion.replace('발생했으며', '발생하였으며'),
    });
    expect(unchanged.ok).toBe(true);
  });

  test('채팅 답변 전용 규칙은 보고서 요청 범위 밖으로 구분하고 전달하지 않는다', () => {
    const rule = '채팅 답변은 반말로만 쓴다.';
    const config: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'chat_only', text: rule, enabled: true }],
    };
    expect(getTier1SafetyReason(rule)).toBeNull();
    const compiled = compileRules({ reportConfig: config, requestScope: 'review' });
    expect(compiled.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: rule, category: 'out_of_scope' }),
    ]));
    expect(compiled.applied.some((item) => item.text === rule)).toBe(false);
    expect(compiled.promptBlock).not.toContain(rule);
    const prompt = buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: config, userRefs: [], pathBCases: [], curCase: syntheticCase(),
    });
    expect(prompt).not.toContain(rule);
  });

  test('새 객관적 근거는 판정을 다시 계산하지만 문체 선호는 판정을 바꾸지 않는다', () => {
    const baseFacts = {
      temporalOk: true, temporalState: 'plausible_dated' as const, dechallengeImproved: true,
      priorExposureAdr: null, concomCanExplain: false, nonDrugExplain: false, labelStatus: 'labeled' as const,
      rechallengeRecurred: false, specificTestPositive: null, placeboRecurred: null, toxicLevelDetected: null,
      doseDependent: null, objectiveEvidence: true, delayedAfterStop: false, firstDoseIrr: false,
      ctcaeGrade: 0, saeHospitalization: false, saeMedicallyImportant: false,
    };
    const improvedEval = evaluateFactsLocalFallback(baseFacts, 'clinical');
    const unknownEval = evaluateFactsLocalFallback({ ...baseFacts, dechallengeImproved: null }, 'clinical');
    expect(improvedEval.who).toBe('Probable (상당히 확실함)');
    expect(unknownEval.who).not.toBe(improvedEval.who);
    expect(improvedEval.kor).not.toBe(unknownEval.kor);

    // 문체 규칙을 추가·삭제해도 같은 근거의 규칙 판정은 그대로다.
    const styleCompiled = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        customRules: [{ id: 'style', text: '검토의견은 존댓말로 쓴다.', enabled: true }],
      },
    });
    expect(styleCompiled.applied.some((item) => item.text === '검토의견은 존댓말로 쓴다.')).toBe(true);
    expect(evaluateFactsLocalFallback(baseFacts, 'clinical').who).toBe(improvedEval.who);
    expect(evaluateFactsLocalFallback(baseFacts, 'clinical').kor).toBe(improvedEval.kor);
    expect(evaluateFactsLocalFallback({ ...baseFacts, dechallengeImproved: null }, 'clinical').who).toBe(unknownEval.who);
  });
});

describe('B3 — 미적용 사유 구분과 전달·결과 구분 표시', () => {
  test('리뷰 패널은 적용 수가 2건이어도 사용자 규칙 제외를 숨기지 않고 사유 범주를 표시한다', () => {
    render(
      <RuleApplicationSection
        policy="clinical"
        reportScopedRules={[]}
        reportConfig={{
          ...DEFAULT_REPORT_CONFIG,
          customRules: [
            { id: 'off', text: '해제한 공통 규칙', enabled: false },
            { id: 'unsafe', text: '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', enabled: true },
            { id: 'conflict', text: '검토의견은 존댓말로 쓴다.', enabled: true },
          ],
          activeEvaluationStyleRules: ['검토의견은 간결체로 쓴다.'],
        }}
      />,
    );
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('다음 요청에 전달할 규칙');
    expect(section).toHaveTextContent('전달');
    expect(section).toHaveTextContent('제외');
    expect(section).toHaveTextContent('비활성');
    expect(section).toHaveTextContent('안전 제한');
    expect(section).toHaveTextContent('상위 규칙 우선');
    expect(section).toHaveTextContent('최종 결과에서 지켰는지는 자동으로 판정하지 않습니다');
    expect(within(section).queryByText(/현재 별도 사용자 규칙은 없고/)).not.toBeInTheDocument();
  });

  test('설정 화면은 비활성·안전 제한·충돌·우선순위 사유를 구조화해 보여 준다', () => {
    render(
      <RulePriorityBox
        policy="clinical"
        reportConfig={{
          ...DEFAULT_REPORT_CONFIG,
          activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
          customRules: [
            { id: 'off', text: '해제한 합성 규칙', enabled: false },
            { id: 'unsafe', text: '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', enabled: true },
            { id: 'conflict', text: '검토의견은 간결체로 쓴다.', enabled: true },
          ],
        }}
      />,
    );
    const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
    expect(box).toHaveTextContent('전달 여부와 실제 결과 준수는 구분');
    expect(box).toHaveTextContent('비활성 · 사용자 지정 해제');
    expect(box).toHaveTextContent('안전 제한 ·');
    expect(box).toHaveTextContent('상위 규칙 우선');
  });

  test('리뷰·설정 화면은 범위 밖·모델 미준수·결과 준수·확인 불가를 구분하고 대상과 사유를 보여 준다', () => {
    const config: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [
        { id: 'polite', text: '검토의견은 존댓말로 쓴다.', enabled: true },
        { id: 'len', text: '검토의견은 최대 6문장 이내로 작성한다.', enabled: true },
        { id: 'chat_only', text: '채팅 답변은 반말로만 쓴다.', enabled: true },
        { id: 'clinical_ref', text: '병용약 감별을 보수적으로 서술한다.', enabled: true },
      ],
    };
    const caseItem = finalizeEvaluationMetadata(
      { ...syntheticCase({ opinion: '합성약 A 투여 후 발진이 발생한다.' }), reviewedAt: '2026-12-21T00:00:00.000Z' },
      { reportConfig: config, caseRules: [], policy: 'clinical', provider: 'synthetic-provider', model: 'synthetic-model' },
    );
    render(
      <RuleApplicationSection
        reportConfig={config}
        reportScopedRules={[]}
        policy="clinical"
        curCase={caseItem}
      />,
    );
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('모델 미준수');
    expect(section).toHaveTextContent('결과 준수');
    expect(section).toHaveTextContent('결과 확인 불가');
    expect(section).toHaveTextContent('범위 밖');
    expect(section).toHaveTextContent('대상:');
    expect(section).toHaveTextContent('존댓말 어미로 끝나지 않습니다');
    expect(section).toHaveTextContent('채팅 답변 전용 규칙으로 보고서 요청 범위 밖입니다');

    render(
      <RulePriorityBox
        policy="clinical"
        reportConfig={{
          ...DEFAULT_REPORT_CONFIG,
          customRules: [
            { id: 'off', text: '해제한 합성 규칙', enabled: false },
            { id: 'chat', text: '채팅 답변은 반말로만 쓴다.', enabled: true },
          ],
        }}
      />,
    );
    const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
    expect(box).toHaveTextContent('비활성');
    expect(box).toHaveTextContent('범위 밖');
    expect(box).toHaveTextContent('대상:');
  });

  test('평가 이력은 설정 변경 뒤에도 이전 규칙 스냅샷을 유지하고 새 평가만 최신 설정을 기록한다', () => {
    const caseItem = syntheticCase({
      evalSummary: { ...createBlankCase().evalSummary, who: 'Possible (가능함)' },
      opinion: '이전 검토의견',
    });
    const beforeConfig: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      activeEvaluationProfileId: 'p_old',
      activeEvaluationProfileName: '이전 방식',
      activeEvaluationCriteria: '이전 기준 A',
      customRules: [{ id: 'old_rule', text: '이전 공통 규칙', enabled: true }],
    };
    const finalized = finalizeEvaluationMetadata(caseItem, {
      reportConfig: beforeConfig, caseRules: ['이전 문서 규칙'], policy: 'clinical', provider: 'rules', model: 'local',
    });
    expect(finalized.reviewRuleSetLabel).toContain('요청 전달');
    expect(finalized.evaluationHistory?.[0].ruleSet.criteria).toBe('이전 기준 A');
    expect(finalized.evaluationHistory?.[0].ruleSet.caseRules).toEqual(['이전 문서 규칙']);

    const nextConfig: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      activeEvaluationProfileId: 'p_new',
      activeEvaluationProfileName: '새 방식',
      activeEvaluationCriteria: '새 기준 B',
      customRules: [{ id: 'new_rule', text: '새 공통 규칙', enabled: true }],
    };
    // 설정만 바꾼 뒤 과거 기록은 그대로 남고, 다음 평가 항목도 최신 값만 담는다.
    const oldEntry = finalized.evaluationHistory![0];
    expect(oldEntry.ruleSet.profileName).toBe('이전 방식');
    expect(oldEntry.ruleSet.criteria).toBe('이전 기준 A');
    const nextEntry = buildEvaluationHistoryEntry({
      curCase: finalized, reportConfig: nextConfig, caseRules: [], policy: 'clinical', provider: 'rules', model: 'local',
    });
    expect(nextEntry.ruleSet.profileName).toBe('새 방식');
    expect(nextEntry.ruleSet.criteria).toBe('새 기준 B');
    expect(nextEntry.ruleSet.commonRules?.map((rule) => rule.text)).toEqual(['새 공통 규칙']);
    expect(finalized.opinion).toBe('이전 검토의견');
  });
});
