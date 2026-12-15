import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { RightPanel } from '../components/RightPanel';
import { EvaluationHistoryCompare } from '../components/rightpanel/EvaluationHistoryCompare';
import { buildEvaluationHistoryEntry, appendEvaluationHistory, finalizeEvaluationMetadata } from '../workspace/evaluationHistory';
import { finalizeReviewHash } from '../workspace/ai/reviewProgress';
import { computeReviewHash } from '../domain/adrUpdate';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';

test('evaluation history compares previous and current model, rules, pair grade, severity, and opinion', () => {
  const blank = createBlankCase();
  const curCase = {
    ...blank,
    id: 'synthetic_history',
    lastReviewModel: { provider: 'ollamaLocal', model: 'synthetic-b' },
    reviewedAt: '2026-12-14T01:02:03.000Z',
    evalSummary: {
      ...blank.evalSummary,
      who: 'Possible (가능함)',
      ctcae: 'CTCAE G2',
      pairEvals: [{
        id: 'pair_synthetic', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
        kor: '5점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'CTCAE G2',
        sae: '비중대', outcome: '회복중',
      }],
    },
    opinion: '현재 검토의견입니다.',
    evaluationHistory: [{
      id: 'eval_1', evaluatedAt: '2026-12-13T01:02:03.000Z',
      model: { provider: 'ollamaLocal', model: 'synthetic-a' },
      ruleSet: { commonRuleIds: ['rule_common'], caseRules: ['이번 문서 규칙'], profileRuleIds: [] },
      pairs: [{ key: '합성약 A::발진', term: '발진', drug: '합성약 A', who: 'Probable', sae: '중대 (입원/연장)' }],
      severity: 'G3', opinion: '이전 검토의견입니다.',
    }, {
      id: 'eval_2', evaluatedAt: '2026-12-14T01:02:03.000Z',
      model: { provider: 'ollamaLocal', model: 'synthetic-b' },
      ruleSet: { commonRuleIds: ['rule_common'], caseRules: ['이번 문서 규칙'], profileRuleIds: [] },
      pairs: [{ key: '합성약 A::발진', term: '발진', drug: '합성약 A', who: 'Possible', sae: '비중대' }],
      severity: 'CTCAE G2', opinion: '현재 검토의견입니다.',
    }],
  } as unknown as import('../types/adr').AdrCase;

  render(<EvaluationHistoryCompare curCase={curCase} />);
  expect(screen.getByRole('region', { name: '평가 이력 비교' })).toBeInTheDocument();
  expect(screen.getByText(/synthetic-a/)).toBeInTheDocument();
  expect(screen.getByText('이전 검토의견입니다.')).toBeInTheDocument();
  expect(screen.getByText('현재 검토의견입니다.', { selector: '.evaluation-history-opinions p' })).toBeInTheDocument();
  const pair = screen.getByTestId(/^evaluation-history-pair-/); expect(pair).toHaveTextContent(/Probable.*Possible/);
  expect(screen.getByText(/G3.*CTCAE G2/)).toBeInTheDocument();
});

test('stores each evaluation model and rule snapshot with that evaluation result', () => {
  const blank = createBlankCase();
  const before = {
    ...blank,
    id: 'history_atomic_synthetic',
    opinion: '가능함으로 평가합니다.',
    evalSummary: {
      ...blank.evalSummary,
      ctcae: 'CTCAE G2',
      pairEvals: [{
        id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
        kor: '5점', naranjo: '4점', ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복중',
      }],
    },
  };
  const after = {
    ...before,
    opinion: '상당히 확실함으로 평가합니다.',
    evalSummary: {
      ...before.evalSummary,
      ctcae: 'CTCAE G3',
      pairEvals: before.evalSummary.pairEvals?.map((pair) => ({ ...pair, who: 'Probable (상당히 확실함)', ctcae: 'CTCAE G3' })),
    },
  };
  const next = buildEvaluationHistoryEntry({
    curCase: after,
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: ['이번 문서 규칙'],
    provider: 'model-b',
    model: 'synthetic-b',
  });
  expect(next.model).toEqual({ provider: 'model-b', model: 'synthetic-b' });
  expect(next.pairs[0].who).toBe('Probable');
  expect(next.severity).toBe('CTCAE G3');
  expect(next.opinion).toBe('상당히 확실함으로 평가합니다.');
  expect(appendEvaluationHistory(before, next).evaluationHistory?.[0].id).toBe(next.id);
});

test('evaluation history records the criteria, policy, and common rule texts used for that run', () => {
  const blank = createBlankCase();
  const entry = buildEvaluationHistoryEntry({
    curCase: blank,
    reportConfig: {
      ...DEFAULT_REPORT_CONFIG,
      activeEvaluationProfileId: 'profile_snapshot',
      activeEvaluationProfileName: '합성 스냅샷 방식',
      activeEvaluationCriteria: '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
      activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
      customRules: [{ id: 'rule_snapshot', text: '문장은 한 문단으로 쓴다.', enabled: true }],
    },
    caseRules: ['이번 문서에서는 간결체로 쓴다.'],
    policy: 'strict',
    provider: 'rules',
    model: 'local',
  });
  expect(entry.ruleSet.criteria).toBe('중단 후 호전이 확인되지 않으면 미상으로 유지한다.');
  expect(entry.ruleSet.policy).toBe('strict');
  expect(entry.ruleSet.commonRules).toEqual([{ id: 'rule_snapshot', text: '문장은 한 문단으로 쓴다.' }]);
  expect(entry.ruleSet.profileRuleIds).toEqual(['검토의견은 존댓말로 쓴다.']);
  expect(entry.ruleSet.caseRules).toEqual(['이번 문서에서는 간결체로 쓴다.']);
  expect(entry.model).toEqual({ provider: 'rules', model: 'local' });
});

test('compare card uses the current evalSummary even when the latest stored history lags behind', () => {
  const blank = createBlankCase();
  const curCase = {
    ...blank,
    id: 'synthetic_recalc',
    evalSummary: {
      ...blank.evalSummary,
      who: 'Probable (상당히 확실함)',
      ctcae: 'CTCAE G3',
      pairEvals: [{
        id: 'pair_recalc', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'CTCAE G3',
        sae: '중대 (입원/연장)', outcome: '회복중',
      }],
    },
    opinion: '재계산된 현재 검토의견입니다.',
    evaluationHistory: [{
      id: 'eval_older', evaluatedAt: '2026-12-12T00:00:00.000Z',
      model: { provider: 'rules', model: 'local' },
      ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
      pairs: [{ key: '합성약 A::발진', term: '발진', drug: '합성약 A', who: 'Possible', sae: '비중대' }],
      severity: 'G2', opinion: '오래된 검토의견입니다.',
    }, {
      id: 'eval_old', evaluatedAt: '2026-12-13T00:00:00.000Z',
      model: { provider: 'rules', model: 'local' },
      ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
      pairs: [{ key: '합성약 A::발진', term: '발진', drug: '합성약 A', who: 'Possible', sae: '비중대' }],
      severity: 'G2', opinion: '오래된 검토의견입니다.',
    }],
  } as unknown as import('../types/adr').AdrCase;

  render(<EvaluationHistoryCompare curCase={curCase} />);
  expect(screen.getByText('재계산된 현재 검토의견입니다.', { selector: '.evaluation-history-opinions p' })).toBeInTheDocument();
  expect(screen.getByText(/G2.*CTCAE G3/)).toBeInTheDocument();
  const pair = screen.getByTestId(/^evaluation-history-pair-/);
  expect(pair).toHaveTextContent(/Possible.*Probable/);
  expect(pair).toHaveTextContent(/비중대.*중대/);
});

test('same grade is not highlighted while a real severity change still is', () => {
  const blank = createBlankCase();
  const makeHistory = (severity: string, ctcae: string) => {
    const value = {
      ...blank,
      evalSummary: { ...blank.evalSummary, ctcae, pairEvals: [] },
      evaluationHistory: [{
        id: 'before', evaluatedAt: '2026-12-13T00:00:00Z',
        model: { provider: 'rules', model: 'local' },
        ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
        pairs: [], severity, opinion: '이전',
      }, {
        id: 'after', evaluatedAt: '2026-12-14T00:00:00Z',
        model: { provider: 'rules', model: 'local' },
        ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
        pairs: [], severity: ctcae, opinion: '현재',
      }],
    } as unknown as import('../types/adr').AdrCase;
    return value;
  };
  const { unmount } = render(<EvaluationHistoryCompare curCase={makeHistory('G3', 'CTCAE G3')} />);
  expect(screen.getByText('G3 → CTCAE G3').closest('.evaluation-history-severity')?.querySelector('.is-changed')).toBeNull();
  unmount();
  render(<EvaluationHistoryCompare curCase={makeHistory('G2', 'CTCAE G3')} />);
  expect(screen.getByText('G2 → CTCAE G3')).toHaveClass('is-changed');
});

test('history append remains a pure helper for callers that already confirmed success', () => {
  const blank = createBlankCase();
  expect(appendEvaluationHistory(blank, {
    id: 'failed-only',
    evaluatedAt: '2026-12-14T00:00:00.000Z',
    model: { provider: 'none', model: 'none' },
    ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
    pairs: [],
    severity: '미평가',
    opinion: '',
  }).evaluationHistory).toHaveLength(1);
});


test('step 3 places 인과성 · 중증도 판정 before auxiliary history/restore/rules and keeps them collapsed by default', () => {
  const blank = createBlankCase();
  const noop = () => {};
  const curCase = {
    ...blank,
    id: 'synthetic_step3_order',
    checkpoints: [{
      id: 'cp_1',
      caseId: 'synthetic_step3_order',
      createdAt: '2026-12-15T07:52:15.000Z',
      reason: 'manual' as const,
      label: 'AI 전체 리뷰 반영 전',
      snapshot: blank,
    }],
    evaluationHistory: [{
      id: 'eval_1',
      evaluatedAt: '2026-12-15T07:51:00.000Z',
      model: { provider: 'rules', model: 'local' },
      ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
      pairs: [],
      severity: '미평가',
      opinion: '이전',
    }, {
      id: 'eval_2',
      evaluatedAt: '2026-12-15T07:52:00.000Z',
      model: { provider: 'CodexCli', model: 'synthetic-model' },
      ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
      pairs: [],
      severity: '미평가',
      opinion: '현재',
    }],
  } as unknown as import('../types/adr').AdrCase;

  const { container } = render(
    <RightPanel
      curCase={curCase}
      curStep={3}
      policy="clinical"
      onChangePolicy={noop}
      customDict={[]}
      setStep={noop}
      onClose={noop}
      onRunEdit={noop}
      onRunReview={noop}
      onOpenReportConfig={noop}
      onOpenEvalModal={noop}
      onOpenRefModal={noop}
      onApplyFix={noop}
      onUndoFix={noop}
      onApplyAllFixes={noop}
      onUndoAllFixes={noop}
      onApplyProposal={noop}
      onRejectProposal={noop}
      onAddDictWord={noop}
      onApplySafeAbbr={noop}
      onAskDoubt={noop}
      onToggleDoubt={noop}
      onApplyMeddraTerm={noop}
      onCopyText={noop}
      reportConfig={DEFAULT_REPORT_CONFIG}
    />,
  );

  const causalityCard = container.querySelector('.review-causality-card');
  const auxDetails = container.querySelector('details.review-aux-details') as HTMLDetailsElement | null;
  const checkpointRegion = screen.getByRole('region', { name: '수정 전 복원 지점' });
  const compareRegion = screen.getByRole('region', { name: '평가 이력 비교' });

  expect(causalityCard).not.toBeNull();
  expect(auxDetails).not.toBeNull();
  expect(auxDetails?.open).toBe(false);
  expect(Boolean(causalityCard!.compareDocumentPosition(checkpointRegion) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(Boolean(causalityCard!.compareDocumentPosition(compareRegion) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
});

test('review hash is computed from the completed review before the history entry copies it', () => {
  const blank = createBlankCase();
  const completed = { ...blank, opinion: '완성된 새 검토의견입니다.', evalSummary: { ...blank.evalSummary, ctcae: 'CTCAE G3' } };
  const finalized = finalizeReviewHash(completed);
  const withHistory = finalizeEvaluationMetadata(finalized, {
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    provider: 'rules',
    model: 'local',
  });
  expect(withHistory.reviewedHash).toBe(computeReviewHash(completed));
  expect(withHistory.evaluationHistory?.[(withHistory.evaluationHistory?.length || 0) - 1]?.reviewedHash).toBe(withHistory.reviewedHash);
  expect(withHistory.reviewedHash).not.toBe(blank.reviewedHash);
});
