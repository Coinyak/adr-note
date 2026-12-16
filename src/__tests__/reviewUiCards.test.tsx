import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { EmrSpanSearchHit } from '../types/emrIndex';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';
import { RulePriorityBox } from '../components/modals/settings/RulePriorityBox';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

afterEach(() => cleanup());

const hit: EmrSpanSearchHit = {
  span: {
    spanId: 'S0007', sourceId: 'src', caseId: 'case', seq: 7, nodeLevel: 0, docType: 'note',
    sectionKind: 'ros', charStart: 0, charEnd: 12, lineStart: 1, lineEnd: 1,
    rawExcerpt: 'ROS: 발진 없음',
  },
  annotation: {
    sourceId: 'src', spanId: 'S0007', polarity: 'negated', temporality: 'current',
    adminStatus: 'unknown', experiencer: 'patient', entities: [], riskSignals: [],
  },
  pool: 'folded',
  snippet: 'ROS: 발진 없음',
};

describe('Review verification summary card and rule priority wiring', () => {
  test('shows violations, V1 blocked rows, comparison cards, conflicts, questions, and repull actions', () => {
    const onApplyCausalityFix = vi.fn();
    const onPromoteSpan = vi.fn();
    const summary: ReviewVerificationSummary = {
      caseId: 'case_ui', source: 'decomposed',
      violations: [{
        code: 'V1', severity: 'error', message: '발진이 부정 스팬만 인용해 승격할 수 없습니다.',
        rowKey: '발진', spanId: 'S0007',
      }],
      comparisonCards: [{
        kind: 'llm_vs_rule', scope: 'causality', llmGrade: 'Probable (상당히 확실함)',
        ruleGrade: 'Conditional (평가곤란)', llmSpans: [], missingCriteria: ['시간적 선후관계'],
        whatIf: [{ condition: '추가 확인', current: 'Conditional', ifSatisfied: 'Possible', missingCriteria: ['중단 후 호전'] }],
        actionable: 'choose',
      }],
      questions: [{ question: '발진 발현일을 확인했나요?', reason: '시간관계' }],
      repullHits: [hit],
      blockedRowKeys: ['발진'],
      causalityConflicts: [{
        pairKey: '합성약 A::발진', term: '발진', drug: '합성약 A', field: 'who',
        found: 'Certain', expected: 'Possible (가능함)', sentence: '합성약 A는 Certain이다.',
        reason: '불일치', applied: false,
      }],
    };
    render(<VerificationSummaryCard summary={summary} onApplyCausalityFix={onApplyCausalityFix} onPromoteSpan={onPromoteSpan} />);
    const card = screen.getByRole('region', { name: '교차검증 · 검증 요약' });
    expect(card).toHaveTextContent('V1 근거 검증에서 차단된 표 행: 발진');
    expect(card).toHaveTextContent('발진이 부정 스팬만 인용해 승격할 수 없습니다.');
    expect(card).toHaveTextContent('AI: Probable (상당히 확실함)');
    expect(card).toHaveTextContent('공식 규칙: Conditional (평가곤란)');
    expect(card).toHaveTextContent('미충족 기준: 시간적 선후관계');
    expect(card).toHaveTextContent('발진 발현일을 확인했나요?');
    expect(card).toHaveTextContent('[S0007]');
    expect(card).toHaveTextContent('접힘');

    fireEvent.click(within(card).getByRole('button', { name: '평가표 등급으로 검토의견 동기화' }));
    expect(onApplyCausalityFix).toHaveBeenCalledWith('case_ui');
    fireEvent.click(within(card).getByRole('button', { name: '보고서에 편입' }));
    expect(onPromoteSpan).toHaveBeenCalledWith(hit);
  });

  test('RuleApplicationSection and RulePriorityBox include writingSettings and caseRules in priority', () => {
    const writingSettings = {
      ...DEFAULT_WRITING_SETTINGS,
      instructions: '합성 쓰기 지침',
    };
    render(
      <>
        <RuleApplicationSection
          reportConfig={DEFAULT_REPORT_CONFIG}
          reportScopedRules={['합성 임시 규칙']}
          policy="clinical"
          writingSettings={writingSettings}
        />
        <RulePriorityBox
          reportConfig={DEFAULT_REPORT_CONFIG}
          policy="clinical"
          writingSettings={writingSettings}
          caseRules={['합성 임시 규칙']}
        />
      </>,
    );
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 결과' });
    expect(section).toHaveTextContent('이번 보고서 규칙');
    expect(section).toHaveTextContent('쓰기 설정');
    expect(section).toHaveTextContent('합성 임시 규칙');
    expect(section).toHaveTextContent('합성 쓰기 지침');
    const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
    expect(box).toHaveTextContent('이번 보고서 규칙');
    expect(box).toHaveTextContent('쓰기 설정');
  });
});
