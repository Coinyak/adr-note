import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { LiteratureItem, PolicyMode } from '../../types/adr';
import type { EmrIndexDocument, EmrSpan, EmrSpanAnnotation, EmrSpanSearchHit } from '../../types/emrIndex';
import type { CompiledRuleSet } from '../../domain/governance/ruleCompiler';
import type { NumericHoldInfo, NumericHoldRow } from '../../domain/verification/numericQuarantine';
import type { ComparisonCard, VerificationResult, VerificationViolation } from '../../domain/verification/types';
import { verifyParity } from '../../domain/verification/parityGuard';
import { verifyTier1GuidelineAudit } from '../../domain/verification/guidelineAudit';
import type { TimelineEvent } from './eventTimeline';
import type { LongEmrPipelineOutput } from './longEmrPipeline';
import type { PipelineRuleEval, StepAExtraction } from './longEmrPipelineSupport';

/** 기존 전체 Step C 프롬프트(원문·사건표·재조회·참고자료·쌍·지시사항)를 그대로 보존한 채 재요청 사유만 덧붙인다. */
export function appendStepCRetryNotice(basePrompt: string, previousError: string): string {
  return [
    basePrompt,
    `[형식 재요청]\n직전 응답 실패 사유: ${previousError}\n위 원문·검증 표·사건표·참고자료·쌍 연결·사용자 지시를 그대로 유지하고, 유효한 JSON 객체와 비어 있지 않은 opinion을 반환하세요.`,
  ].join('\n\n');
}

/**
 * Step C 의견만 실패하고 검증된 표를 유지할 때 기존 수동 의견이 있을 때만 V4/V5를 실행한다.
 * V4/V5의 실제 ok·severity·cards를 훼손하거나 opinion_missing을 V5 오류 코드로 위장하지 않는다.
 */
export function verifyPreservedTableWithExistingOpinion(params: {
  rows: Pick<StepAExtraction, 'adrRows' | 'suspectRows' | 'concomRows'>;
  existingOpinion?: string;
  facts: ClinicalFactsPayload;
  authoritativeFacts?: ClinicalFactsPayload;
  ruleWho: string;
  policy?: PolicyMode;
}): { results: VerificationResult[]; violations: VerificationViolation[]; cards: ComparisonCard[] } {
  const manualOpinion = params.existingOpinion?.trim() ?? '';
  if (!manualOpinion) return { results: [], violations: [], cards: [] };
  const v4 = verifyParity({
    adrRows: params.rows.adrRows as unknown as Parameters<typeof verifyParity>[0]['adrRows'],
    suspectRows: params.rows.suspectRows as unknown as Parameters<typeof verifyParity>[0]['suspectRows'],
    concomRows: params.rows.concomRows as unknown as Parameters<typeof verifyParity>[0]['concomRows'],
    opinion: manualOpinion,
  });
  const v5 = verifyTier1GuidelineAudit({
    facts: params.facts,
    authoritativeFacts: params.authoritativeFacts,
    ruleWho: params.ruleWho,
    aiWho: undefined,
    opinion: manualOpinion,
    policy: params.policy,
  });
  const results: VerificationResult[] = [v4, v5];
  return { results, violations: results.flatMap((result) => result.violations), cards: v5.cards };
}

/** 의견만 실패한 분해 리뷰 결과를 조립한다(AI 판정 위장 없이 검증된 표·보류 정보만 보존). */
export function buildOpinionMissingOutput(params: {
  mode: 'fast' | 'decomposed';
  rows: StepAExtraction;
  existingOpinion?: string;
  facts: ClinicalFactsPayload;
  authoritativeFacts?: ClinicalFactsPayload;
  ruleEval: PipelineRuleEval;
  policy?: PolicyMode;
  opinionError: string;
  stageResults: readonly VerificationResult[];
  holdRows: NumericHoldRow[];
  timeline: TimelineEvent[];
  mapCalls: number;
  extractCalls: number;
  repairCalls: number;
  opinionCalls: number;
  spans: EmrSpan[];
  annotations: EmrSpanAnnotation[];
  doc: EmrIndexDocument;
  compiledRules: CompiledRuleSet;
  evidence: LiteratureItem[];
  repullContext: string;
  repullHits: EmrSpanSearchHit[];
}): LongEmrPipelineOutput {
  const existingChecks = verifyPreservedTableWithExistingOpinion({
    rows: { adrRows: params.rows.adrRows, suspectRows: params.rows.suspectRows, concomRows: params.rows.concomRows },
    existingOpinion: params.existingOpinion,
    facts: params.facts,
    authoritativeFacts: params.authoritativeFacts,
    ruleWho: params.ruleEval.who,
    policy: params.policy,
  });
  const verification: VerificationResult[] = [...params.stageResults, ...existingChecks.results];
  const violations = verification.flatMap((result) => result.violations);
  const numericHold: NumericHoldInfo | undefined = params.holdRows.length > 0
    ? {
        rows: params.holdRows,
        sanitized: {
          adrRows: params.rows.adrRows,
          suspectRows: params.rows.suspectRows,
          concomRows: params.rows.concomRows,
        },
      }
    : undefined;
  return {
    ok: false,
    mode: params.mode,
    rows: params.rows,
    opinion: '',
    detail: '',
    aiWho: '',
    aiPairs: [],
    opinionMissing: true,
    opinionError: params.opinionError,
    timeline: params.timeline,
    mapCalls: params.mapCalls,
    extractCalls: params.extractCalls,
    repairCalls: params.repairCalls,
    opinionCalls: params.opinionCalls,
    llmCalls: params.mapCalls + params.extractCalls + params.repairCalls + params.opinionCalls,
    spans: params.spans,
    annotations: params.annotations,
    pageIndex: params.doc.pageIndex,
    compiledRules: params.compiledRules,
    evidence: params.evidence,
    ruleEval: params.ruleEval,
    comparisonCards: existingChecks.cards,
    violations,
    verification,
    repullContext: params.repullContext,
    repullHits: params.repullHits,
    ...(numericHold ? { numericHold } : {}),
  };
}
