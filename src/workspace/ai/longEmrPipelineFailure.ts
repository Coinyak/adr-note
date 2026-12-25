import type { EmrIndexDocument, EmrSpan, EmrSpanAnnotation } from '../../types/emrIndex';
import type { CompiledRuleSet } from '../../domain/governance/ruleCompiler';
import type { LongEmrPipelineOutput } from './longEmrPipeline';
import type { StepAExtraction } from './longEmrPipelineSupport';

interface PipelineCallCounts {
  timeline?: LongEmrPipelineOutput['timeline'];
  mapCalls?: number;
  extractCalls?: number;
  repairCalls?: number;
  opinionCalls?: number;
}

export function emptyFailure(
  error: string,
  mode: 'fast' | 'decomposed',
  compiledRules: CompiledRuleSet,
  spans: EmrSpan[],
  annotations: EmrSpanAnnotation[],
  doc: EmrIndexDocument,
  counts: PipelineCallCounts = {},
): LongEmrPipelineOutput {
  const empty: StepAExtraction = { adrRows: [], suspectRows: [], concomRows: [], questions: [] };
  const mapCalls = counts.mapCalls ?? 0;
  const extractCalls = counts.extractCalls ?? 0;
  const repairCalls = counts.repairCalls ?? 0;
  const opinionCalls = counts.opinionCalls ?? 0;
  return {
    ok: false,
    mode,
    error,
    rows: empty,
    opinion: '',
    detail: '',
    aiWho: '',
    aiPairs: [],
    timeline: counts.timeline ?? [],
    mapCalls,
    extractCalls,
    repairCalls,
    opinionCalls,
    llmCalls: mapCalls + extractCalls + repairCalls + opinionCalls,
    spans,
    annotations,
    pageIndex: doc.pageIndex,
    compiledRules,
    evidence: [],
    ruleEval: null,
    comparisonCards: [],
    violations: [],
    verification: [],
    repullContext: '',
    repullHits: [],
  };
}
