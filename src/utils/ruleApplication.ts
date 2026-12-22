import type { PolicyMode, ReportConfig, WritingSettings } from '../types/adr';
import {
  GOVERNANCE_PRIORITY,
  GOVERNANCE_SCOPE_LABELS,
  NOT_APPLIED_CATEGORY_LABELS,
  type CompiledSlot,
  type GovernanceConflictAxis,
  type GovernanceRequestScope,
  type GovernanceScope,
  type NotAppliedRuleCategory,
  type ShadowedCompiledRule,
  type UnmeetableRuleCombination,
} from '../types/governance';
import { compileRules } from '../domain/governance/ruleCompiler';
import { classifySlotValues, lengthBounds } from '../domain/governance/ruleConflicts';
import type { AdrCase, EvaluationHistoryEntry } from '../types/adr';
import { countOpinionMetrics } from './opinionStyle';

export const RULE_PRECEDENCE = GOVERNANCE_PRIORITY;
export type RuleApplicationScope = GovernanceScope;
/** User-facing names; internal enum values stay in stored data and prompts. */
export const RULE_SCOPE_LABELS: Record<GovernanceScope, string> = GOVERNANCE_SCOPE_LABELS;
export { NOT_APPLIED_CATEGORY_LABELS };
export type { NotAppliedRuleCategory };

export interface AppliedRuleStatus {
  id: string;
  text: string;
  scope: GovernanceScope;
  source: 'system' | 'case' | 'profile' | 'writing' | 'global' | 'fallback';
  priority: number;
}

export interface NotAppliedRuleStatus {
  id: string;
  text: string;
  scope: GovernanceScope;
  reason: string;
  category?: NotAppliedRuleCategory;
}

export function notAppliedCategoryLabel(item: NotAppliedRuleStatus): string {
  return (item.category ? NOT_APPLIED_CATEGORY_LABELS[item.category] : '') || '제외';
}

export interface RuleConflictStatus {
  id: string;
  axis: GovernanceConflictAxis;
  higherScope: GovernanceScope;
  lowerScope: GovernanceScope;
  ruleIds: [string, string];
  reason: string;
}

export interface RuleApplicationPlan {
  priority: readonly GovernanceScope[];
  applied: AppliedRuleStatus[];
  notApplied: NotAppliedRuleStatus[];
  conflicts: RuleConflictStatus[];
  shadowedRules: ShadowedCompiledRule[];
  unmeetable: UnmeetableRuleCombination[];
  slots: CompiledSlot[];
  modelContextLines: string[];
  promptBlock: string;
  signature: string;
}

/**
 * Single deterministic rule hierarchy shared by prompts, UI, and model adapters.
 * Model choice is intentionally absent so every provider receives the same lines.
 * `RuleCompiler` owns priority, slot compilation, 7-axis conflicts and Tier 1 safety.
 */
export function analyzeRuleApplicationPlan(params: {
  reportConfig: ReportConfig;
  caseRules?: readonly string[];
  policy?: PolicyMode;
  writingSettings?: WritingSettings;
  patientNames?: readonly string[];
  requestScope?: GovernanceRequestScope;
}): RuleApplicationPlan {
  const compiled = compileRules({
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
    patientNames: params.patientNames,
    requestScope: params.requestScope,
  });
  const applied = compiled.applied as AppliedRuleStatus[];
  const notApplied = compiled.notApplied as NotAppliedRuleStatus[];
  const conflicts = compiled.conflicts as RuleConflictStatus[];
  return {
    priority: compiled.priority,
    applied,
    notApplied,
    conflicts,
    shadowedRules: compiled.shadowedRules,
    unmeetable: compiled.unmeetable,
    slots: compiled.slots,
    modelContextLines: compiled.promptBlock.split('\n'),
    promptBlock: compiled.promptBlock,
    signature: compiled.signature,
  };
}

export function sameRuleApplicationForModels(plans: readonly RuleApplicationPlan[]): boolean {
  if (plans.length < 2) return true;
  return plans.every((plan) => plan.signature === plans[0].signature);
}

export function buildRuleApplicationPrompt(plan: RuleApplicationPlan): string {
  return plan.promptBlock || plan.modelContextLines.join('\n');
}

export type RuleComplianceStatus = 'compliant' | 'violated' | 'unverifiable';

export const RULE_COMPLIANCE_LABELS: Record<RuleComplianceStatus, string> = {
  compliant: '결과 준수',
  violated: '모델 미준수',
  unverifiable: '결과 확인 불가',
};

const SLOT_TARGET_LABELS: Record<string, string> = {
  detailStructure: '상세내용 서식',
  opinionStructure: '검토의견 서식',
  structure: '서식',
  toneEnding: '문체·어미',
  length: '분량',
  toolMention: '평가 도구 표기',
  opinionSections: '검토의견 구성',
  extractionScope: '추출 범위',
  languageStyle: '언어',
};

/** 규칙이 통제하는 대상(서식·어미·분량 등)을 사용자에게 표시할 라벨로 반환한다. */
export function ruleTargetLabels(text: string): string[] {
  const slots = Object.keys(classifySlotValues(text));
  const labels = slots.map((slot) => SLOT_TARGET_LABELS[slot]).filter(Boolean);
  return Array.from(new Set(labels.length > 0 ? labels : ['임상 기준·표현']));
}

export interface AppliedRuleCompliance extends AppliedRuleStatus {
  target: string;
  compliance: RuleComplianceStatus;
  complianceReason: string;
}

const POLITE_ENDING_RE = /(?:습니다|보입니다|판단됩니다|권고합니다|합니다|입니다|됩니다|아닙니다|드립니다|해요|예요|이에요)[.!?。]?\s*$/;
const CONCISE_ENDING_RE =
  /(?:한다|된다|이다|있다|없다|였다|았다|었다|났다|인다|난다|함|임|됨|음|기재|판단함|평가함)[.!?。]?\s*$/;
const TRAILING_WRAPPER_RE = /\s*(?:\([^()]*\)|\[[^\[\]]*\]|（[^（）]*）|["”’'」』\]])?\s*[.!?。]?\s*$/;

/** 문장 끝에 붙은 (근거: S1)·[S0001] 같은 참고·출처 표기와 닫는 인용부호를 떼고 어미를 판정한다. */
function stripTrailingNotes(text: string): string {
  let out = text.trim();
  for (let i = 0; i < 6; i += 1) {
    const stripped = out
      .replace(TRAILING_WRAPPER_RE, '')
      .replace(/[.!?。]+$/u, '')
      .trim();
    if (stripped === out) break;
    out = stripped;
  }
  return out.trim();
}

function splitComplianceSentences(text: string): string[] {
  const masked = text.replace(/\d+(?:\.\d+)+/g, (match) => match.replace(/\./g, '\uE002'));
  const parts = masked
    .split(/(?<=[.!?。])\s+|\r?\n+/)
    .map((part) => part.replace(/\uE002/g, '.').trim())
    .filter(Boolean);
  const merged: string[] = [];
  for (const part of parts) {
    const noteOnly = /^(?:\([^()]*\)|\[[^\[\]]*\]|（[^（）]*）|["“”'‘’「」『』\s.,;:!?。\-])+$/u.test(part);
    if (merged.length > 0 && noteOnly) merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`;
    else merged.push(part);
  }
  return merged;
}

function classifySentenceTone(sentence: string): 'polite' | 'concise' | 'unknown' {
  const ending = stripTrailingNotes(sentence);
  if (!ending) return 'unknown';
  if (POLITE_ENDING_RE.test(ending)) return 'polite';
  if (CONCISE_ENDING_RE.test(ending)) return 'concise';
  return 'unknown';
}

function judgeToneCompliance(
  ruleText: string,
  wantsPolite: boolean,
  text: string,
): { status: RuleComplianceStatus; reason: string } {
  const sentences = splitComplianceSentences(text);
  if (sentences.length === 0) {
    return { status: 'unverifiable', reason: '검토의견·본문이 비어 결과를 확인할 수 없습니다.' };
  }
  const scoped = /(?:마지막|끝|최종)\s*(?:문장|어미)/.test(ruleText)
    ? sentences.slice(-1)
    : /(?:첫|처음|첫째)\s*(?:문장|어미)/.test(ruleText)
      ? sentences.slice(0, 1)
      : sentences;
  const tones = scoped.map((sentence) => classifySentenceTone(sentence));
  const opposite = wantsPolite ? 'concise' : 'polite';
  const oppositeCount = tones.filter((tone) => tone === opposite).length;
  const unknownCount = tones.filter((tone) => tone === 'unknown').length;
  if (oppositeCount > 0) {
    if (wantsPolite) {
      return {
        status: 'violated',
        reason: scoped.length === 1
          ? '검토의견이 존댓말 어미로 끝나지 않습니다.'
          : `검토의견 ${scoped.length}문장 중 ${oppositeCount}문장이 존댓말 어미로 끝나지 않습니다.`,
      };
    }
    return {
      status: 'violated',
      reason: scoped.length === 1
        ? '검토의견이 간결 보고체가 아닌 존댓말로 끝납니다.'
        : `검토의견 ${scoped.length}문장 중 ${oppositeCount}문장이 간결 보고체가 아닌 존댓말로 끝납니다.`,
    };
  }
  if (unknownCount > 0) {
    return {
      status: 'unverifiable',
      reason: unknownCount === scoped.length ? '어미를 판정할 수 없습니다.' : '일부 문장의 어미를 판정할 수 없습니다.',
    };
  }
  if (wantsPolite) {
    return {
      status: 'compliant',
      reason: scoped.length === 1 ? '존댓말 어미로 끝납니다.' : '모든 문장이 존댓말 어미로 끝납니다.',
    };
  }
  return {
    status: 'compliant',
    reason: scoped.length === 1 ? '간결 보고체 어미로 끝납니다.' : '모든 문장이 간결 보고체 어미로 끝납니다.',
  };
}

function judgeRuleCompliance(
  ruleText: string,
  opinion: string,
  detail: string,
  evalTools?: ReportConfig['evalTools'],
): { status: RuleComplianceStatus; reason: string } {
  const slots = classifySlotValues(ruleText);
  const hasPreferenceSlot = Object.keys(slots).length > 0;
  if (!hasPreferenceSlot) {
    return { status: 'unverifiable', reason: '임상 판단 문장은 자동으로 판정하지 않습니다.' };
  }
  const preferDetail = Boolean(slots.detailStructure && !slots.opinionStructure);
  const text = (preferDetail ? detail : opinion || detail).trim();
  if (!text) {
    return { status: 'unverifiable', reason: '검토의견·본문이 비어 결과를 확인할 수 없습니다.' };
  }
  const results: Array<{ status: RuleComplianceStatus; reason: string }> = [];

  if (slots.toneEnding) {
    results.push(judgeToneCompliance(ruleText, slots.toneEnding === 'polite', text));
  }
  const layoutChecks: Array<{ wanted: 'prose' | 'list'; text: string; label: string }> = [];
  if (slots.detailStructure) {
    layoutChecks.push({ wanted: slots.detailStructure, text: detail.trim(), label: '상세내용' });
  }
  if (slots.opinionStructure) {
    layoutChecks.push({ wanted: slots.opinionStructure, text: opinion.trim(), label: '검토의견' });
  }
  for (const check of layoutChecks) {
    if (!check.text) {
      results.push({ status: 'unverifiable', reason: `${check.label}이 비어 서식을 확인할 수 없습니다.` });
      continue;
    }
    const hasListMarker = /^\s*(?:[-•*]|\d+[.)])\s+/m.test(check.text);
    const prefix = layoutChecks.length > 1 ? `${check.label}: ` : '';
    if (check.wanted === 'list') {
      results.push(hasListMarker
        ? { status: 'compliant', reason: `${prefix}목록·개조식 표시가 확인되었습니다.` }
        : { status: 'violated', reason: `${prefix}목록·개조식 서식으로 작성되지 않았습니다.` });
    } else {
      results.push(hasListMarker
        ? { status: 'violated', reason: `${prefix}문단형 요청과 달리 목록·개조식 표시가 있습니다.` }
        : { status: 'compliant', reason: `${prefix}목록 표시 없는 문단형 서식입니다.` });
    }
  }
  if (slots.length) {
    const normalized = ruleText.replace(/\s+/g, ' ');
    const metrics = countOpinionMetrics(text);
    const checks = [
      { bounds: lengthBounds(normalized, '문장'), actual: metrics.sentences, unit: '문장' },
      { bounds: lengthBounds(normalized, '글자|자'), actual: metrics.chars, unit: '자' },
    ].filter((check) => check.bounds);
    for (const { bounds, actual, unit } of checks) {
      if (bounds?.max !== undefined && actual > bounds.max) {
        results.push({ status: 'violated', reason: `분량 상한(${bounds.max}${unit})을 초과했습니다(현재 ${actual}${unit}).` });
      } else if (bounds?.min !== undefined && actual < bounds.min) {
        results.push({ status: 'violated', reason: `분량 하한(${bounds.min}${unit})에 미달했습니다(현재 ${actual}${unit}).` });
      } else {
        results.push({ status: 'compliant', reason: `분량 범위 안입니다(현재 ${actual}${unit}).` });
      }
    }
    if (checks.length === 0 && !slots.toneEnding && !slots.languageStyle) {
      results.push({ status: 'unverifiable', reason: '분량 단위를 자동으로 판정할 수 없습니다.' });
    }
  }
  if (slots.toolMention) {
    const mentioned = /(?:WHO-UMC|한국형|Naranjo|CTCAE)/i.test(text);
    if (slots.toolMention === 'suppress') {
      results.push(mentioned
        ? { status: 'violated', reason: '검토의견에 평가 도구 약어가 표시되었습니다.' }
        : { status: 'compliant', reason: '평가 도구 약어가 표시되지 않았습니다.' });
    } else if (!evalTools) {
      results.push({ status: 'unverifiable', reason: '실행 당시 평가 도구 설정이 기록되지 않아 확인할 수 없습니다.' });
    } else {
      const enabled = [
        evalTools.who ? 'WHO-UMC' : '',
        evalTools.kor ? '한국형' : '',
        evalTools.naranjo ? 'Naranjo' : '',
        evalTools.ctcae ? 'CTCAE' : '',
      ].filter(Boolean);
      if (enabled.length === 0) {
        results.push(mentioned
          ? { status: 'violated', reason: '평가 도구가 모두 해제되어 검토의견에 도구명을 표시하지 않아야 합니다.' }
          : { status: 'compliant', reason: '평가 도구가 모두 해제되어 도구명 표기가 필요하지 않습니다.' });
      } else {
        const missing = enabled.filter((label) => !new RegExp(label, 'i').test(text));
        results.push(mentioned && missing.length === 0
          ? { status: 'compliant', reason: '선택한 평가 도구 이름이 표시되었습니다.' }
          : mentioned
            ? { status: 'unverifiable', reason: `일부 평가 도구 이름(${missing.join(', ')})이 검토의견에 보이지 않습니다.` }
            : { status: 'violated', reason: '평가 도구 이름이 검토의견에 표시되지 않았습니다.' });
      }
    }
  }
  if (slots.languageStyle) {
    const korean = (text.match(/[가-힣]/g) ?? []).length;
    // '50mg' 같은 단위는 작성 언어의 근거가 아니다.
    const latin = (text.replace(/\d[\d.,]*\s*[A-Za-zµμ%/]+/g, ' ').match(/[A-Za-z]/g) ?? []).length;
    if (slots.languageStyle === 'en') {
      if (korean > 10 || (korean > 0 && latin === 0)) {
        results.push({ status: 'violated', reason: '영어 작성 요청과 달리 한국어가 포함되어 있습니다.' });
      } else {
        results.push(latin > korean
          ? { status: 'compliant', reason: '영어 작성이 확인되었습니다.' }
          : { status: 'unverifiable', reason: '작성 언어를 확정할 글이 부족합니다.' });
      }
    } else {
      results.push(korean === 0 && latin > 0
        ? { status: 'violated', reason: '한국어 작성 요청과 달리 영문만 있습니다.' }
        : { status: 'compliant', reason: '한국어 작성이 확인되었습니다.' });
    }
  }
  if (slots.opinionSections) {
    results.push({ status: 'unverifiable', reason: '검토의견 구성 포함 여부는 문장별로 자동 확인하지 않습니다.' });
  }
  if (slots.extractionScope) {
    results.push({ status: 'unverifiable', reason: '추출 범위는 결과 문장만으로 확인할 수 없습니다.' });
  }
  if (results.some((item) => item.status === 'violated')) {
    const violated = results.filter((item) => item.status === 'violated');
    return { status: 'violated', reason: violated.map((item) => item.reason).join(' ') };
  }
  if (results.some((item) => item.status === 'unverifiable')) {
    const unverifiable = results.filter((item) => item.status === 'unverifiable');
    return { status: 'unverifiable', reason: unverifiable.map((item) => item.reason).join(' ') };
  }
  return { status: 'compliant', reason: results.map((item) => item.reason).join(' ') };
}

function ruleWasSentInExecution(
  item: AppliedRuleStatus,
  entry: EvaluationHistoryEntry,
): boolean {
  const ruleSet = entry.ruleSet;
  if (ruleSet.deliveredRules) {
    return ruleSet.deliveredRules.some((rule) => rule.scope === item.scope && rule.text === item.text);
  }
  if (item.scope === 'case') return ruleSet.caseRules.includes(item.text);
  if (item.scope === 'profile') {
    if (item.id === 'profile-criteria') return (ruleSet.criteria ?? '').trim() === item.text;
    return ruleSet.profileRuleIds.includes(item.text);
  }
  if (item.scope === 'global') {
    return Boolean(ruleSet.commonRules?.some((rule) => rule.text === item.text));
  }
  return false;
}

function isLocalExecution(entry: EvaluationHistoryEntry): boolean {
  const provider = String(entry.model?.provider ?? '').toLowerCase();
  return provider === 'rules' || provider === 'local' || String(entry.model?.model ?? '').toLowerCase() === 'local';
}

function ruleNeedsDetailSnapshot(ruleText: string): boolean {
  return Boolean(classifySlotValues(ruleText).detailStructure);
}

/**
 * 전달한 규칙별로 결과 준수를 판정하되, 그 결과를 실제로 생성한 실행 기록이 있고
 * 그 실행 요청에 규칙이 포함됐으며 현재 결과가 그 실행 결과일 때만 평가한다.
 * 새 규칙 추가·설정 저장·문서 전환·로컬 대체·사용자 편집 뒤에는 확인 불가로 둔다.
 */
export function evaluateRuleCompliance(
  plan: RuleApplicationPlan,
  caseItem: AdrCase | undefined,
): AppliedRuleCompliance[] {
  const latestExecution = caseItem?.evaluationHistory?.[caseItem.evaluationHistory.length - 1];
  return plan.applied.map((item) => {
    const target = ruleTargetLabels(item.text).join(', ');
    if (item.source === 'system' || item.scope === 'fallback') {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '시스템 안전 기준은 자동 확인 범위 밖입니다.' };
    }
    if (!caseItem) {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '결과 문서가 없어 확인할 수 없습니다.' };
    }
    if (!latestExecution) {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '이 결과를 생성한 실행 기록이 없어 확인할 수 없습니다.' };
    }
    if (isLocalExecution(latestExecution)) {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '로컬 규칙 생성 결과여서 모델 실행 준수를 판정하지 않습니다.' };
    }
    if (!ruleWasSentInExecution(item, latestExecution)) {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '이 결과를 생성한 요청에 전달되지 않은 규칙입니다.' };
    }
    if (ruleNeedsDetailSnapshot(item.text)) {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '상세내용 실행 스냅샷이 없어 확인할 수 없습니다.' };
    }
    if ((caseItem.opinion || '').trim() !== (latestExecution.opinion || '').trim()) {
      return { ...item, target, compliance: 'unverifiable', complianceReason: '검토의견이 리뷰 이후 편집되어 그 실행의 규칙 준수를 재판정하지 않습니다.' };
    }
    const judged = judgeRuleCompliance(
      item.text,
      caseItem.opinion || '',
      caseItem.detail || '',
      latestExecution.ruleSet.evalTools,
    );
    return { ...item, target, compliance: judged.status, complianceReason: judged.reason };
  });
}
