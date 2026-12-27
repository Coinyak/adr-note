import type {
  CrossVerificationInput,
  CrossVerificationOutput,
  VerificationResult,
  VerificationViolation,
} from './types';
import type { EditQuestionItem } from '../../types/adr';
import { verifySpanConTextGuard } from './spanGuard';
import { verifyFullTemporalGuard } from './temporalGuard';
import { externalEvidenceTextsFrom, verifyNumericFormulationGuard } from './numericGuard';
import { verifyParity } from './parityGuard';
import { verifyTier1GuidelineAudit } from './guidelineAudit';
import { verifyLiteratureCitationAudit } from './citationAudit';
import type { RowWithSpans } from './types';

export type {
  ComparisonCard,
  CrossVerificationInput,
  CrossVerificationOutput,
  VerificationResult,
  VerificationViolation,
} from './types';
export { verifySpanConTextGuard } from './spanGuard';
export { verifyFullTemporalGuard } from './temporalGuard';
export {
  verifyNumericFormulationGuard,
} from './numericGuard';
export { verifyParity } from './parityGuard';
export { verifyTier1GuidelineAudit } from './guidelineAudit';
export { verifyLiteratureCitationAudit } from './citationAudit';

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
  const v2 = verifyFullTemporalGuard({ adrRows, suspectRows, concomRows });
  const v3 = verifyNumericFormulationGuard({
    rawText,
    confirmed: input.caseData,
    externalEvidenceTexts: input.externalEvidenceTexts ?? externalEvidenceTextsFrom(input.evidence ?? input.caseData?.evidence, input.userRefs),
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
  });
  const v5 = input.facts
    ? verifyTier1GuidelineAudit({
        facts: input.facts,
        authoritativeFacts: input.authoritativeFacts,
        aiKorItems: input.aiKorItems,
        lockedKorItems: input.lockedKorItems,
        alternativeCauseAnswered: input.alternativeCauseAnswered,
        ruleWho: input.ruleEval?.who,
        aiWho: input.aiEval?.who,
        opinion,
        policy: input.policy,
      })
    : { code: 'V5' as const, ok: true, violations: [], warnings: [], cards: [] };
  const v6 = verifyLiteratureCitationAudit({
    opinion,
    detail,
    evidence: input.evidence ?? input.caseData?.evidence,
    userRefs: input.userRefs,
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
    needsTargetedRepair: violations.some((violation) => (violation.code === 'V3' || violation.code === 'V1') && violation.severity === 'error'),
  };
}
