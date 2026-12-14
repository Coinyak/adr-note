import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { EvaluationHistoryCompare } from '../components/rightpanel/EvaluationHistoryCompare';
import { buildEvaluationHistoryEntry, appendEvaluationHistory } from '../workspace/evaluationHistory';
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
