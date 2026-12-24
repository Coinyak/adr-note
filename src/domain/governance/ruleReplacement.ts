import type { CustomRule, ReportConfig } from '../../types/adr';
import { compileRules } from './ruleCompiler';
import { addNewestRuleText, newestRulesFirst } from './ruleOrder';

/**
 * 목록 하나만 놓고 어떤 규칙이 남고 빠지는지 본다. 어긋나는지는 따로 판단하지 않고 compileRules의 결과를 읽는다.
 * 상위 목록은 비워 두므로 지금 열린 보고서나 평가 방식에 따라 답이 달라지지 않는다.
 */
function resolveList(reportConfig: ReportConfig, oldestFirst: readonly string[]) {
  const { applied, notApplied } = compileRules({
    reportConfig: { ...reportConfig, customRules: [], activeEvaluationCriteria: '', activeEvaluationStyleRules: [] },
    caseRules: oldestFirst,
  });
  return {
    applied: new Set(applied.map((item) => item.text)),
    excluded: notApplied.filter((item) => item.category === 'same_scope_conflict').map((item) => item.text),
  };
}

/** 켜진 공통 규칙의 문장을 추가한 순서대로 돌려준다. */
export function activeCustomRuleTexts(rules: readonly CustomRule[]): string[] {
  return newestRulesFirst('global', rules.filter((rule) => rule.enabled)).reverse().map((rule) => rule.text);
}

/** 이 규칙을 가장 최근 규칙으로 넣으면 대신 빠질, 지금 적용 중인 규칙. 비어 있으면 묻지 않고 저장해도 된다. */
export function rulesReplacedByAdding(reportConfig: ReportConfig, oldestFirst: readonly string[], text: string): string[] {
  const { applied } = resolveList(reportConfig, oldestFirst);
  return resolveList(reportConfig, addNewestRuleText(oldestFirst, text.trim())).excluded.filter((rule) => applied.has(rule));
}

/** 켜져 있지만 같은 목록의 다른 규칙 때문에 빠지는 공통 규칙인지. */
export function excludedCustomRuleIds(reportConfig: ReportConfig): Set<string> {
  const excluded = new Set(resolveList(reportConfig, activeCustomRuleTexts(reportConfig.customRules)).excluded);
  return new Set(reportConfig.customRules
    .filter((rule) => rule.enabled && excluded.has(rule.text.replace(/\s+/g, ' ').trim()))
    .map((rule) => rule.id));
}

/** 평가 방식의 표현 규칙 가운데 같은 평가 방식의 다른 규칙이나 기준 때문에 빠질 규칙과 그 이유. */
export function excludedStyleRuleReasons(reportConfig: ReportConfig, styleRules: string[], criteria: string): Map<string, string> {
  const { notApplied } = compileRules({
    reportConfig: { ...reportConfig, customRules: [], activeEvaluationCriteria: criteria, activeEvaluationStyleRules: styleRules },
  });
  return new Map(notApplied
    .filter((item) => item.category === 'same_scope_conflict')
    .map((item) => [item.text, item.reason]));
}
