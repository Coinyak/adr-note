import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { EmrSpanSearchHit } from '../types/emrIndex';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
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

function baseSummary(): ReviewVerificationSummary {
  return {
    caseId: 'case_ui', source: 'decomposed', violations: [], comparisonCards: [], questions: [],
    repullHits: [], blockedRowKeys: [], causalityConflicts: [],
  };
}

describe('간결한 검증 요약 카드와 규칙 우선순위 연결', () => {
  test('추가 확인 사항이 없으면 카드를 렌더링하지 않는다', () => {
    const { container } = render(<VerificationSummaryCard summary={baseSummary()} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('region', { name: '검증 요약' })).toBeNull();
  });

  test('자연어 요약과 1단계 상세로 검증 결과·비교 카드·등급 동기화·Re-pull을 보여 준다', () => {
    const onApplyCausalityFix = vi.fn();
    const onOpenSpan = vi.fn();
    const summary: ReviewVerificationSummary = {
      ...baseSummary(),
      source: 'decomposed',
      violations: [{
        code: 'V1', severity: 'error', message: '발진의 인용 근거가 스팬 S0007 원문과 일치하지 않습니다.',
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
    render(<VerificationSummaryCard summary={summary} onApplyCausalityFix={onApplyCausalityFix} onOpenSpan={onOpenSpan} />);
    const card = screen.getByRole('region', { name: '검증 요약' });
    expect(card).toHaveTextContent('AI 판단과 공식 규칙 차이');
    expect(card).toHaveTextContent('보수적 규칙 계산 Conditional (평가곤란)');
    expect(card).toHaveTextContent('AI 임상 판단 Probable (상당히 확실함)');
    expect(card).toHaveTextContent('원문 문맥 확인 필요 1건');
    expect(card).toHaveTextContent('검토의견 등급 표기 확인 1건');
    expect(card).toHaveTextContent('추가 확인 질문 1건');
    expect(card).toHaveTextContent('원문에서 추가로 확인한 내용 1건');
    expect(card.textContent).not.toMatch(/\bV[1-6]\b|\[S0007\]|분해 리뷰|· 차단|스팬:/);

    const details = card.querySelector('details') as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.querySelectorAll('details')).toHaveLength(0);
    expect(card).toHaveTextContent('‘발진’의 인용 근거가 원문 내용과 일치하지 않습니다.');
    expect(card).toHaveTextContent('원문 문맥을 확인해야 하는 표 항목: 발진');
    expect(card).toHaveTextContent('부족한 기준: 시간적 선후관계');
    expect(card).toHaveTextContent('발진 발현일을 확인했나요?');
    expect(card).toHaveTextContent('원문에서 추가로 확인한 내용 1건');

    expect(card).toHaveTextContent('원문: “합성약 A는 Certain이다.”');
    fireEvent.click(within(card).getByRole('button', { name: '평가표 등급으로 검토의견 동기화' }));
    expect(onApplyCausalityFix).toHaveBeenCalledWith('case_ui');
    fireEvent.click(within(card).getByRole('button', { name: '원문에서 추가로 확인한 내용 1건' }));
    expect(onOpenSpan).toHaveBeenCalledWith('S0007');
  });

  test('error가 없고 비교 카드만 있으면 조용한 참고 문구와 초록 점으로 표시한다', () => {
    const summary: ReviewVerificationSummary = {
      ...baseSummary(),
      comparisonCards: [{
        kind: 'llm_vs_rule', scope: 'causality', llmGrade: 'Probable (상당히 확실함)',
        ruleGrade: 'Conditional (평가곤란)', llmSpans: [], missingCriteria: ['시간적 선후관계'],
        whatIf: [], actionable: 'choose',
      }],
    };
    const { container } = render(<VerificationSummaryCard summary={summary} />);
    const card = screen.getByRole('region', { name: '검증 요약' });
    expect(card).toHaveTextContent(
      '평가 관점 참고 · 보수적 규칙 계산 Conditional (평가곤란) · AI 임상 판단 Probable (상당히 확실함)',
    );
    expect(card).not.toHaveTextContent('AI 판단과 공식 규칙 차이');
    expect(container.querySelector('.dot-ind')).toHaveClass('green');
  });

  test('투약 여부 확인 안내(오류 아님)를 약 이름과 함께 amber 확인 상태로 보여 준다', () => {
    const { violations } = verifySpanConTextGuard({
      concomRows: ['합성약 B', '합성약 K'].map((drug) => ({ drug, evidenceSpans: [{ spanId: drug }] })),
      spans: ['합성약 B', '합성약 K'].map((drug) => ({ spanId: drug, rawExcerpt: drug })),
      annotations: [{ spanId: '합성약 B', adminStatus: 'ordered_only' }, { spanId: '합성약 K', adminStatus: 'held' }],
    });
    // 오류가 아닌 실제 확인 요청이므로 amber로 표시하되, 실제 오류로 승격하지 않는다.
    expect(violations.every((v) => v.severity === 'warning')).toBe(true);
    const { container } = render(<VerificationSummaryCard summary={{ ...baseSummary(), violations }} />);
    expect(screen.getByRole('region', { name: '검증 요약' })).toHaveTextContent('원문을 확인해 주세요. 투약 여부: 합성약 B, 합성약 K.');
    expect(container.querySelector('.dot-ind')).toHaveClass('amber');
  });

  test('RuleApplicationSection과 RulePriorityBox는 쓰기 설정과 이번 보고서 규칙을 우선순위에 포함한다', () => {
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
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('이번 보고서 규칙');
    expect(section).toHaveTextContent('쓰기 설정');
    expect(section).toHaveTextContent('합성 임시 규칙');
    expect(section).toHaveTextContent('합성 쓰기 지침');
    const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
    expect(box).toHaveTextContent('이번 보고서 규칙');
    expect(box).toHaveTextContent('쓰기 설정');
  });
});
