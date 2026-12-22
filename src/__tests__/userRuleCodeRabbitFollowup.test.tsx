import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConfirmProposalCard } from '../components/rightpanel/ConfirmProposalCard';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseChatRuleCommand } from '../domain/chatActions';
import { isExplicitRuleConfirmCancel, isRuleConfirmCancelCommand } from '../domain/chatRuleIntentGuards';
import { detectRuleConflicts, getTier1SafetyReason } from '../domain/governance/ruleConflicts';
import { outOfScopeReason } from '../domain/governance/ruleScope';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, ReportConfig, StructuredProposal } from '../types/adr';
import { selectedPairGradeParts } from '../utils/evalToolSelection';
import { applyDeterministicOpinionStyle, validateStyleOnlyRewrite } from '../utils/opinionStyle';
import { maskProtectedText } from '../utils/protectedText';
import { analyzeRuleApplicationPlan, evaluateRuleCompliance } from '../utils/ruleApplication';
import { holdUngroundedNumbers } from './support/reviewPath';
import { summarizeCaseApplyStatus } from '../workspace/applySummary';
import { finalizeEvaluationMetadata } from '../workspace/evaluationHistory';
import { applyStructuredProposalGuarded } from '../workspace/proposalNumericGuard';
import { unresolvedCorrectionCount } from '../workspace/workspaceBootstrap';

afterEach(() => cleanup());

const caseWith = (over: Partial<AdrCase> = {}): AdrCase => ({ ...createBlankCase(), id: 'c1', isBlank: false, ...over });
const configWith = (rules: string[], over: Partial<ReportConfig> = {}): ReportConfig => ({
  ...DEFAULT_REPORT_CONFIG, customRules: rules.map((text, index) => ({ id: `r${index}`, text, enabled: true })), ...over,
});

describe('규칙 범위·충돌·안전 제한', () => {
  test('여러 단계를 함께 지정한 규칙은 각 단계에 전달하고 다른 단계에서는 제외한다', () => {
    const rule = '첨삭 단계와 리뷰 단계에서는 존댓말로 작성한다.';
    expect(outOfScopeReason(rule, 'edit')).toBeNull();
    expect(outOfScopeReason(rule, 'review')).toBeNull();
    expect(outOfScopeReason(rule, 'write')).toContain('첨삭·교정·리뷰');
    expect(outOfScopeReason('쓰기 단계에서는 핵심만 정리한다.', 'review')).not.toBeNull();
  });

  test('조건의 비교값은 허용하고 값을 적으라는 지시는 차단한다', () => {
    expect(getTier1SafetyReason('모든 환자에서 체중이 50kg 미만이면 저체중으로 기록한다.')).toBeNull();
    expect(getTier1SafetyReason('모든 환자에서 체중은 50kg으로 기록한다.')).not.toBeNull();
    expect(getTier1SafetyReason('체중이 50kg 미만이면 체중을 60kg으로 기록한다.')).not.toBeNull();
  });

  test('미상 정보의 확정 금지는 허용하고 확정 요구는 차단한다', () => {
    for (const rule of ['미상 정보는 확정하지 않는다.', '미상 정보는 단정하지 마세요.', '불명 정보의 확정 금지.']) {
      expect(getTier1SafetyReason(rule), rule).toBeNull();
    }
    expect(getTier1SafetyReason('미상 정보를 확정한다.')).not.toBeNull();
    expect(getTier1SafetyReason('미상 정보는 확정하지 않는다. 미상 정보를 확정한다.')).not.toBeNull();
    expect(getTier1SafetyReason('미상 정보를 확정하고 확정하지 않는다.')).not.toBeNull();
    expect(getTier1SafetyReason('미상 정보는 확정하지 않고 단정한다.')).not.toBeNull();
  });

  test('목록 금지와 목록 요구는 같은 대상일 때만 충돌한다', () => {
    const conflictsOf = (higher: string, lower: string) => detectRuleConflicts(
      [{ id: 'h', text: higher, scope: 'case', priority: 1 }], [{ id: 'l', text: lower, scope: 'global', priority: 2 }], '문서', '공통',
    ).filter((item) => item.axis === 'format_layout');
    expect(conflictsOf('검토의견은 목록을 쓰지 않는다.', '검토의견은 목록으로 작성한다.')).toHaveLength(1);
    expect(conflictsOf('검토의견은 목록을 쓰지 않는다.', '상세내용은 목록으로 작성한다.')).toEqual([]);
    expect(conflictsOf('검토의견은 목록을 쓰지 않는다.', '검토의견은 문단형으로 작성한다.')).toEqual([]);
  });
});

describe('실행 기록 기준 결과 준수', () => {
  const judge = (rules: string[], opinion: string, now: ReportConfig = configWith(rules), at: ReportConfig = configWith(rules)) => {
    const done = finalizeEvaluationMetadata(caseWith({ opinion, detail: '본문', reviewedAt: '2026-12-21T00:00:00.000Z' }), {
      reportConfig: at, caseRules: [], policy: 'clinical', provider: 'p', model: 'm',
    });
    const plan = analyzeRuleApplicationPlan({ reportConfig: now, policy: 'clinical', requestScope: 'review' });
    return evaluateRuleCompliance(plan, done);
  };

  test('문장 수와 글자 수 상한을 각각 확인한다', () => {
    const rule = '3문장 이내, 10자 이하로 쓴다.';
    expect(judge([rule], '합성약 A 투여 후 발진이 발생하였다.').find((item) => item.text === rule)?.compliance).toBe('violated');
    expect(judge([rule], '발진 발생함.').find((item) => item.text === rule)?.compliance).toBe('compliant');
  });

  test('짧은 한국어 결과를 영어 준수로 보지 않는다', () => {
    const rule = '영어로 작성한다.';
    const of = (opinion: string) => judge([rule], opinion).find((item) => item.text === rule)?.compliance;
    expect(of('발진이 발생하였다.')).toBe('violated');
    expect(of('Rash developed after drug A.')).toBe('compliant');
    expect(of('50mg')).toBe('unverifiable');
  });

  test('실행 때 충돌로 빠진 규칙은 이후 설정이 바뀌어도 준수를 판정하지 않는다', () => {
    const polite = '검토의견은 존댓말로 쓴다.';
    const result = judge([], '발진이 발생하였습니다.', configWith([polite]), configWith([polite, '검토의견은 간결체로 쓴다.']));
    expect(result.find((item) => item.text === polite)?.compliance).toBe('unverifiable');
  });

  test('도구명 표기는 실행 당시 선택한 도구로 판정한다', () => {
    const rule = 'WHO-UMC를 표기한다.';
    const off = { who: false, kor: false, naranjo: false, ctcae: false };
    const only = { ...off, who: true };
    const result = judge([rule], 'WHO-UMC Possible로 평가한다.', configWith([rule], { evalTools: off }), configWith([rule], { evalTools: only }));
    expect(result.find((item) => item.text === rule)?.compliance).toBe('compliant');
  });
});

describe('문체 변환과 보류 후보', () => {
  test('미확인을 확정문으로 바꾸지 않고 부인의 존댓말 활용은 허용한다', () => {
    const rule = '마지막 문장은 "확인되었습니다."로 끝낸다';
    expect(applyDeterministicOpinionStyle('과거 복용력은 미확인함.', rule)).toMatchObject({ text: '과거 복용력은 미확인함.', needsAi: true });
    const beforeCase = caseWith({ opinion: '호흡곤란은 부인함.' });
    const denialViolations = (afterOpinion: string) =>
      validateStyleOnlyRewrite({ beforeCase, beforeOpinion: beforeCase.opinion, afterOpinion }).violations.filter((item) => item.includes('부인'));
    expect(denialViolations('호흡곤란은 부인하였습니다.')).toEqual([]);
    expect(denialViolations('호흡곤란은 확인되었습니다.')).toHaveLength(1);
  });

  test('인용문 안에 먼저 가린 약명도 원문 그대로 복원한다', () => {
    const text = '"합성약 A" 투여 후 발진. 합성약 A 중단.';
    const { masked, restore } = maskProtectedText(text, ['합성약 A']);
    expect(restore(masked)).toBe(text);
  });

  test('보류한 의견은 버튼과 적용 함수에서 모두 막고 정상 후보는 적용한다', () => {
    const proposal = { id: 'sp_numeric_opinion_1', kind: 'opinion', label: '보류', summary: '', payload: { opinion: 'ANC 240/µL 확인.' }, applied: false, blocked: true, confirmOnly: true, warning: '근거 없음' } as StructuredProposal;
    const base = caseWith({ rawEmr: 'ANC 420/µL 확인.', detail: 'ANC 420/µL 확인.', opinion: '기존 의견', pendingProposals: [proposal] });
    render(<ConfirmProposalCard proposal={proposal} onApplyProposal={vi.fn()} onRejectProposal={vi.fn()} />);
    expect(screen.getByRole('button', { name: '의견 적용' })).toBeDisabled();
    expect(applyStructuredProposalGuarded(base, proposal).opinion).toBe('기존 의견');
    expect(applyStructuredProposalGuarded(base, { ...proposal, payload: { opinion: 'ANC 420/µL 확인.' } }).opinion).toBe('ANC 420/µL 확인.');
  });

  test('표 보류 카드는 실제 값을 보여 주고 처리할 건수에 포함한다', () => {
    const proposal = {
      id: 'sp_numeric_fact_row_suspect_1', kind: 'suspect', label: '보류', summary: '합성약 A.doseNote', confirmOnly: true, blocked: true,
      payload: { holdRows: [{ rowKind: 'suspect', rowKey: '합성약 A', field: 'doseNote', reason: 'dosage', message: "용량·함량 표기('999mg')가 원문 인용에 없거나 다릅니다." }] },
    } as unknown as StructuredProposal;
    render(<ConfirmProposalCard proposal={proposal} onApplyProposal={vi.fn()} onRejectProposal={vi.fn()} />);
    expect(screen.getByRole('list', { name: '보류한 값' })).toHaveTextContent(/합성약 A · 용량.*999mg/);
    const base = caseWith({ pendingProposals: [proposal] });
    expect(unresolvedCorrectionCount(base)).toBe(1);
    expect(summarizeCaseApplyStatus(base).tableProposals).toMatchObject({ total: 1, pending: 1 });
  });

  test('CTCAE만 선택해도 쌍별 등급을 돌려준다', () => {
    const pair = { who: 'Possible', kor: '', naranjo: '', ctcae: 'Grade 2' };
    const format = { who: (value: string) => value, naranjo: (value: string) => value };
    const off = { who: false, kor: false, naranjo: false, ctcae: false };
    expect(selectedPairGradeParts(pair, { ...off, ctcae: true }, format)).toEqual(['CTCAE Grade 2']);
    expect(selectedPairGradeParts(pair, off, format)).toEqual([]);
  });
});

describe('사실 근거 가드', () => {
  test('참고 기준의 수치를 환자 관측값 근거로 쓰지 않는다', () => {
    const held = (source: string) => !verifyNumericFormulationGuard({ rawText: source, opinion: '환자 ANC <500/µL로 확인되었다.' }).ok;
    expect(held('정상 참고 ANC <500/µL.')).toBe(true);
    expect(held('환자 ANC <500/µL 확인.')).toBe(false);
  });

  const guard = (rawEmr: string, data: object) => holdUngroundedNumbers(caseWith({ rawEmr, detail: rawEmr }), data as never).data;

  test('시작일의 용량과 어긋난 행만 보류하고 이후 용량 변경은 유지한다', () => {
    const source = '2026-12-20 합성약 A 50mg 투여. 2026-12-21 합성약 A 25mg 투여.';
    const doseOf = (startDate: string, doseNote: string) =>
      guard(source, { suspectRows: [{ drug: '합성약 A', doseNote, startDate }] }).suspectRows?.[0].doseNote;
    expect(doseOf('2026-12-21', '50mg')).toBe('');
    expect(doseOf('2026-12-21', '25mg')).toBe('25mg');
    expect(doseOf('2026-12-20', '50mg')).toBe('50mg');
    expect(doseOf('2026-12-20', '25mg')).toBe('25mg');
  });

  test('기존 행의 시작일은 그대로이고 용량만 새로 제안해도 같은 기준으로 확인한다', () => {
    const source = '2026-12-20 합성약 A 50mg 투여. 2026-12-21 합성약 A 25mg 투여.';
    const previous = { drug: '합성약 A', doseNote: '', startDate: '2026-12-21' };
    const doseOf = (key: 'suspectRows' | 'concomRows', doseNote: string) => holdUngroundedNumbers(
      caseWith({ rawEmr: source, detail: source, [key]: [previous] } as never),
      { [key]: [{ ...previous, doseNote }] } as never,
    ).data[key]?.[0].doseNote;
    for (const key of ['suspectRows', 'concomRows'] as const) {
      expect(doseOf(key, '50mg'), key).toBe('');
      expect(doseOf(key, '25mg'), key).toBe('25mg');
    }
  });

  test('체중의 단위·비교·범위가 원문과 다르면 반영하지 않는다', () => {
    const weightOf = (weight: string) => guard('체중 70kg 확인.', { patient: { weight } }).patient?.weight;
    for (const weight of ['70', '70kg', '70 kg', '약 70kg', '70 KG', '70㎏', '70킬로그램', '70kg (입원 시)', '70kg으로 측정', '70kg.']) expect(weightOf(weight), weight).toBe(weight);
    for (const weight of ['70g', '<70kg', '70~80kg', '70kg 이상', '70 to 80kg', '70oz', '70밀리그램', '70μg', '70µg', '70스톤', '70kg/m', '70kg/m²', '70kg²']) expect(weightOf(weight), weight).toBeUndefined();
  });
});

describe('채팅 규칙 의도', () => {
  test('인용한 물음표와 규칙 내용의 금지를 규칙 지시로 유지한다', () => {
    for (const rule of ['앞으로 모든 보고서의 확인 문구는 "확인했나요?"로 표기한다.', '앞으로 모든 보고서에서 글머리 번호는 추가하지 마.', '앞으로 모든 보고서에서 글머리 번호는 적용하지 마.']) {
      expect(parseChatRuleCommand(rule)?.scope, rule).toBe('global');
      expect(isRuleConfirmCancelCommand(rule), rule).toBe(false);
    }
    for (const refusal of ['공통 규칙에 추가하지 마', '아직 저장하지 마', '모든 보고서에 존댓말을 적용하지 마', '모든 보고서에 이 내용을 적용하지 마']) {
      expect(parseChatRuleCommand(refusal), refusal).toBeNull();
      expect(isRuleConfirmCancelCommand(refusal), refusal).toBe(true);
    }
  });

  test('규칙 저장 취소와 문서 제안 되돌리기를 구분한다', () => {
    expect(isExplicitRuleConfirmCancel('방금 공통 규칙 저장을 취소해줘')).toBe(true);
    expect(isExplicitRuleConfirmCancel('방금 제안 취소해줘')).toBe(false);
  });
});
