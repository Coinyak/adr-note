import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConfirmProposalCard } from '../components/rightpanel/ConfirmProposalCard';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseChatRuleCommand } from '../domain/chatActions';
import { isChatRuleQuestionOrConsultation } from '../domain/chatRuleIntentGuards';
import { compileRules } from '../domain/governance/ruleCompiler';
import { detectRuleConflicts, lengthDirection } from '../domain/governance/ruleConflicts';
import { buildDoseGrounding, validateDoseText } from '../domain/verification/numericDosing';
import { buildNumericGrounding, validateNumericFacts } from '../domain/verification/numericFacts';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, ReportConfig, StructuredProposal } from '../types/adr';
import { applyDeterministicOpinionStyle } from '../utils/opinionStyle';
import { analyzeRuleApplicationPlan, evaluateRuleCompliance } from '../utils/ruleApplication';
import { guardReviewOutputFacts } from '../workspace/ai/ruleOutputFactGuard';
import { finalizeEvaluationMetadata } from '../workspace/evaluationHistory';

afterEach(() => cleanup());

const held = (source: string, claim: string, rowDrug?: string) => validateDoseText(
  claim, buildDoseGrounding(source, ['합성약A']), rowDrug ? { rowDrug } : {},
).length > 0;

describe('하루 양과 1일 총량은 같은 사실의 다른 표기로 본다', () => {
  test('1회량과 빈도에서 계산되는 하루 양을 유지하고 다른 값은 보류한다', () => {
    const source = '합성약A 50mg 1일 2회 투여';
    for (const claim of ['합성약A 하루 100mg 투여', '합성약A 100mg/day 투여', '합성약A 1일 총용량 100mg']) {
      expect(held(source, claim), claim).toBe(false);
      expect(held(source, claim.replace('100mg', '150mg')), claim).toBe(true);
    }
    expect(held(source, '100mg/day', '합성약a')).toBe(false);
    expect(held(source, '합성약A 100mg 투여')).toBe(true);
  });

  test('원문에 1일 총량만 있으면 그 값을 용량으로 적어도 유지한다', () => {
    const source = '합성약A 1일 총용량 100mg 투여';
    expect(held(source, '합성약A 하루 100mg 투여')).toBe(false);
    expect(held(source, '100mg', '합성약a')).toBe(false);
    expect(held(source, '50mg', '합성약a')).toBe(true);
  });

  test('날짜를 적지 않은 감량 요약은 유지하고, 날짜를 적으면 그날 값과 대조한다', () => {
    const source = '12/01 합성약A 50mg 1일 2회 투여. 12/03 합성약A 25mg 1일 2회 투여.';
    expect(held(source, '합성약A 초기 1일 총용량 100mg에서 50mg으로 감량함.')).toBe(false);
    expect(held(source, '12/03 합성약A 1일 총용량 100mg')).toBe(true);
    expect(held(source, '합성약A 1일 총용량 200mg')).toBe(true);
  });

  test('표의 약 이름에 제형이 붙어도 시작일과 어긋난 용량을 찾는다', () => {
    const detail = '2026-12-20 합성약A 50mg 투여. 2026-12-21 합성약A 25mg 투여.';
    const doseOf = (doseNote: string) => guardReviewOutputFacts(
      { ...createBlankCase(), detail, rawEmr: detail } as AdrCase,
      { suspectRows: [{ drug: '합성약A정', startDate: '2026-12-21', doseNote }] } as never,
    ).data.suspectRows?.[0].doseNote;
    expect(doseOf('50mg')).toBe('');
    expect(doseOf('25mg')).toBe('25mg');
  });
});

test('원문에 없던 검사 단위는 값을 유지한 채 확인 안내를 남기고, 다른 단위나 값은 보류한다', () => {
  const check = (rawText: string, opinion: string) => verifyNumericFormulationGuard({ rawText, opinion });
  const added = check('ANC 420 확인.', 'ANC 420/µL이었다.');
  expect(added.ok).toBe(true);
  expect(added.warnings.join()).toContain('확인하세요');
  expect(check('ANC 420/µL 확인.', 'ANC 420이었다.')).toMatchObject({ ok: true, warnings: [] });
  expect(check('크레아티닌 1.2 mg/dL 확인.', '크레아티닌 1.2 µmol/L이었다.').ok).toBe(false);
  expect(check('ANC 420 확인.', 'ANC 240/µL이었다.').ok).toBe(false);
  const facts = buildNumericGrounding('ANC 420 확인.');
  expect(validateNumericFacts('ANC 420/µL', facts)).toEqual([]);
  expect(validateNumericFacts('ANC 240/µL', facts)).not.toEqual([]);
});

test('영문 제형 약어는 함량이나 약 이름 옆에 있을 때만 제형으로 본다', () => {
  const ok = (rawText: string, opinion: string, drug = '합성약A') => verifyNumericFormulationGuard({
    rawText, opinion, suspectRows: [{ drug }] as never,
  }).ok;
  expect(ok('크레아티닌 1.8 확인.', 'Cr 1.8 mg/dL 확인.')).toBe(true);
  expect(ok('응급실 내원.', 'ER 내원.')).toBe(true);
  for (const opinion of ['합성약A ER 50mg 투여.', '합성약A 50mg ER 투여.', '합성약A er 투여.', '합성약A 서방정 투여.']) {
    expect(ok('합성약A 50mg 투여.', opinion), opinion).toBe(false);
  }
});

describe('상세내용 이력이 없어도 검토의견의 규칙 준수는 판정한다', () => {
  const judge = (rule: string, opinion: string) => {
    const reportConfig: ReportConfig = { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'r', text: rule, enabled: true }] };
    const done = finalizeEvaluationMetadata({ ...createBlankCase(), id: 'c1', isBlank: false, opinion, detail: '본문', reviewedAt: '2026-12-21T00:00:00.000Z' }, {
      reportConfig, caseRules: [], policy: 'clinical', provider: 'p', model: 'm',
    });
    return evaluateRuleCompliance(analyzeRuleApplicationPlan({ reportConfig, policy: 'clinical', requestScope: 'review' }), done)
      .find((item) => item.text === rule);
  };

  test('복합 규칙의 서식·어미 위반을 드러내고 상세내용은 확인 불가로 남긴다', () => {
    expect(judge('문단형으로 존댓말로 작성한다.', '발진이 발생하였다.')?.compliance).toBe('violated');
    expect(judge('문단형으로 작성한다.', '- 발진 발생함.')?.compliance).toBe('violated');
    const kept = judge('문단형으로 작성한다.', '발진이 발생하였다.');
    expect(kept?.compliance).toBe('unverifiable');
    expect(kept?.complianceReason).toContain('상세내용');
    expect(judge('상세내용은 목록으로 작성한다.', '발진이 발생하였다.')?.compliance).toBe('unverifiable');
  });

  test('단위만 있는 결과로 한국어 작성을 확정하지 않는다', () => {
    expect(judge('한국어로 작성한다.', '50mg')?.compliance).toBe('unverifiable');
    expect(judge('한국어로 작성한다.', '발진 발생함.')?.compliance).toBe('compliant');
  });
});

test('규칙을 넣었을 때의 영향을 묻는 말은 저장 명령이 아니다', () => {
  for (const question of [
    '앞으로 모든 보고서 간결체 규칙 넣으면 왜 충돌나는지 알려주세요',
    '앞으로 모든 보고서에 존댓말 규칙 추가할까요? 조언해 주세요',
    '앞으로 모든 보고서 간결체로 바꾸면 어떤 영향이 있는지 설명해 주세요?',
  ]) expect(parseChatRuleCommand(question), question).toBeNull();
  for (const command of [
    '앞으로 모든 보고서의 검토의견은 존댓말로 작성해 주세요',
    '앞으로 모든 보고서 존댓말로 해줄래?',
  ]) expect(parseChatRuleCommand(command)?.scope, command).toBe('global');
  expect(isChatRuleQuestionOrConsultation('앞으로 모든 보고서에서 이상반응 경과를 자세히 설명해 주세요')).toBe(false);
});

test('문장 수와 글자 수는 서로 비교하지 않는다', () => {
  const lengthConflicts = (a: string, b: string) => detectRuleConflicts(
    [{ id: 'h', text: a, scope: 'case', priority: 1 }], [{ id: 'l', text: b, scope: 'global', priority: 2 }], '문서', '공통',
  ).filter((item) => item.axis === 'length_bound');
  expect(lengthDirection('100자 이상, 5문장 이내')).toBe('min');
  expect(lengthDirection('5문장 이상, 3문장 이내')).toBe('mixed');
  expect(lengthConflicts('100자 이상 작성한다.', '5문장 이내로 작성한다.')).toEqual([]);
  expect(lengthConflicts('10문장 이상 작성한다.', '5문장 이내로 작성한다.')).toHaveLength(1);
  const compiled = JSON.stringify(compileRules({
    reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'r', text: '100자 이상, 5문장 이내로 작성한다.', enabled: true }] },
  }));
  expect(compiled).toContain('상한 5문장');
  expect(compiled).toContain('하한 100자');
});

test('문장 끝 출처를 남기고 뜻이 같은 어미만 바꾼다', () => {
  const rule = "마지막은 '확인되었습니다.'로 끝낸다";
  expect(applyDeterministicOpinionStyle('발진이 확인됨 (근거: S1).', rule)).toMatchObject({ text: '발진이 확인되었습니다 (근거: S1).', needsAi: false });
  expect(applyDeterministicOpinionStyle('발진이 확인됨.', rule).text).toBe('발진이 확인되었습니다.');
  expect(applyDeterministicOpinionStyle('재투여는 없었다 (근거: S1).', rule)).toMatchObject({ text: '재투여는 없었다 (근거: S1).', needsAi: true });
});

test('적용할 수 없는 보류 의견에는 적용 보류라고 표시한다', () => {
  const proposal = {
    id: 'p1', kind: 'opinion', label: '보류', summary: '', payload: { opinion: '체중 70kg 확인.' }, applied: false, blocked: true, warning: '근거 없음',
  } as StructuredProposal;
  render(<ConfirmProposalCard proposal={proposal} onApplyProposal={vi.fn()} onRejectProposal={vi.fn()} />);
  expect(screen.getByText('적용 보류')).toBeTruthy();
  expect(screen.queryByText('선택 적용')).toBeNull();
});
