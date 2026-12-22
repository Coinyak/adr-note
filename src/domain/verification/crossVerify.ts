import type {
  CrossVerificationInput,
  CrossVerificationOutput,
  VerificationResult,
  VerificationViolation,
} from './types';
import type { EditQuestionItem } from '../../types/adr';
import { verifySpanConTextGuard } from './spanGuard';
import { verifyFullTemporalGuard } from './temporalGuard';
import { confirmedCaseText } from './numericEvidence';
import { verifyNumericFormulationGuard } from './numericGuard';
import { verifyParity } from './parityGuard';
import { verifyTier1GuidelineAudit } from './guidelineAudit';
import { verifyLiteratureCitationAudit } from './citationAudit';
import type { RowWithSpans } from './types';

export type {
  AnnotationLike,
  CitationBadge,
  ComparisonCard,
  CrossVerificationInput,
  CrossVerificationOutput,
  LiteratureAuditInput,
  LiteratureAuditResult,
  MeddraDictionaryEntryLike,
  MeddraDictionarySnapshot,
  ParityConflict,
  ParityInput,
  ParityResult,
  RowWithSpans,
  SpanLike,
  SpanRefLike,
  Tier1AuditInput,
  Tier1AuditResult,
  VerificationResult,
  VerificationViolation,
  VerifierCode,
} from './types';
export type { SpanContextInput } from './spanGuard';
export type { FullTemporalInput, FullTemporalResult } from './temporalGuard';
export type { NumericFormulationInput, NumericFormulationResult } from './numericGuard';
export { verifySpanConTextGuard, verifyV1SpanConText } from './spanGuard';
export { verifyFullTemporalGuard, verifyV2FullTemporal } from './temporalGuard';
export {
  extractAnalytePairs,
  verifyNumericFormulationGuard,
  verifyV3NumericFormulation,
} from './numericGuard';
export { verifyParity, verifyV4Parity } from './parityGuard';
export { verifyTier1GuidelineAudit, verifyV5Tier1GuidelineAudit } from './guidelineAudit';
export { verifyLiteratureCitationAudit, verifyV6LiteratureAudit } from './citationAudit';

/** V1~V6를 순서대로 실행하는 단일 결정론적 검증 파이프라인. */
export function runCrossVerification(input: CrossVerificationInput): CrossVerificationOutput {
  const adrRows = (input.parsedRows?.adrRows ?? input.caseData?.adrRows ?? []) as RowWithSpans[];
  const suspectRows = (input.parsedRows?.suspectRows ?? input.caseData?.suspectRows ?? []) as RowWithSpans[];
  const concomRows = (input.parsedRows?.concomRows ?? input.caseData?.concomRows ?? []) as RowWithSpans[];
  const opinion = input.opinion ?? input.caseData?.opinion ?? '';
  const detail = input.detail ?? input.caseData?.detail ?? '';
  const rawText = input.caseData?.rawEmr ?? '';
  const v1 = verifySpanConTextGuard({
    adrRows,
    suspectRows,
    concomRows,
    spans: input.spans,
    annotations: input.annotations,
  });
  const v2 = verifyFullTemporalGuard({ adrRows, suspectRows, concomRows, rawText });
  const v3 = verifyNumericFormulationGuard({
    rawText,
    confirmedText: confirmedCaseText(input.caseData ?? {}),
    spans: input.spans,
    opinion,
    detail,
    adrRows,
    suspectRows,
    concomRows,
  });
  const v4 = verifyParity({
    adrRows,
    suspectRows,
    concomRows,
    opinion,
    detail,
    pairEvals: input.pairEvals ?? input.caseData?.evalSummary.pairEvals,
  });
  const v5 = input.facts
    ? verifyTier1GuidelineAudit({
        facts: input.facts,
        ruleWho: input.ruleEval?.who,
        aiWho: input.aiEval?.who,
        opinion,
        policy: input.policy,
        hasRecoveryEvidence: input.hasRecoveryEvidence,
      })
    : { code: 'V5' as const, ok: true, violations: [], warnings: [], cards: [] };
  const v6 = verifyLiteratureCitationAudit({
    opinion,
    detail,
    evidence: input.evidence ?? input.caseData?.evidence,
    citationAudits: input.caseData?.citationAudits,
    adrRows,
    suspectRows,
    concomRows,
    meddraDictionary: input.meddraDictionary,
  });
  const results: VerificationResult[] = [v1, v2, v3, v4, v5, v6];
  const violations: VerificationViolation[] = results.flatMap((result) => result.violations);
  const questions: EditQuestionItem[] = v2.questions;
  return {
    ok: violations.every((violation) => violation.severity !== 'error'),
    results,
    violations,
    cards: v5.cards,
    isolatedRowKeys: v2.isolatedRowKeys,
    questions,
    badges: v6.badges,
    needsTargetedRepair: violations.some((violation) => violation.code === 'V3' || violation.code === 'V1'),
  };
}
