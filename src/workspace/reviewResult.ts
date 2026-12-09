import { extractCtcaeGradeNumber } from '../constants/ctcaeGuideline';
import type { AdrCase, StructuredProposal } from '../types/adr';
import {
  applyStructuredProposal,
  buildStructuredProposals,
  buildTimelineFromCase,
  collectCaseDateAndFieldWarnings,
  isConfirmOnlyProposal,
  type ParseAdrUpdateResult,
} from '../utils/adrUpdate';
import { parsePatientMetaFromText } from '../utils/ruleEngine';
import { getTodayIsoLocal } from '../utils/dateValidation';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';
import { checkRecoveryContradiction, checkUnverifiedClinicalClaims } from '../utils/clinicalInvariants';
import { deriveClinicalFacts, reconcileOpinionSeverity } from '../utils/evalChecklist';
import { preserveProposedSymptoms } from './chatProposals';
import { dedupePairEvals } from './pairEvaluation';
import { deriveDateGapQuestions, mergeDerivedClarifications, normalizeClarificationQuestions } from './clarification';

export function applyReviewResponse(source: AdrCase, parsed: Extract<ParseAdrUpdateResult, { ok: true }>) {
  let working = source;
  let changedCount = 0;
  const sourceText = [source.rawEmr, source.detail].join('\n');
  const actionGuard = applyRecordedDrugActionGuardrail(
    parsed.data.suspectRows ?? [],
    sourceText,
    source.suspectRows,
  );
  const proposals = buildStructuredProposals(parsed.data, working, parsed.warnings);
  for (const item of proposals.filter(proposal => !isConfirmOnlyProposal(proposal.kind))) {
    working = applyStructuredProposal(working, preserveProposedSymptoms(item, proposals, working));
    changedCount += 1;
  }

  if (!parsed.data.patient && parsed.data.detail) {
    const extracted = parsePatientMetaFromText(parsed.data.detail, working.meta);
    const filledTemplateField = extracted.some((field, index) => {
      const previous = working.meta[index];
      return previous?.manual && !previous.v.trim() && field.v.trim() !== '';
    });
    if (extracted.length > working.meta.length || filledTemplateField) {
      working = { ...working, showMeta: true, meta: extracted };
    }
  }

  const causality = parsed.data.causality;
  if (causality) {
    const incomingCtcaeGrade = extractCtcaeGradeNumber(causality.ctcae);
    const ctcaePatch =
      incomingCtcaeGrade > 0 && causality.ctcae
        ? {
            ctcae: causality.ctcae,
            ctcaeReason: causality.ctcaeReason || undefined,
            ctcaeSource: 'ai' as const,
          }
        : {};
    working = {
      ...working,
      evalSummary: {
        ...working.evalSummary,
        ...ctcaePatch,
        kaersBox: causality.kaersBox || working.evalSummary.kaersBox,
        emrBox: causality.emrBox || working.evalSummary.emrBox,
      },
    };
  }
  if (causality?.pairs?.length) {
    working = {
      ...working,
      evalSummary: {
        ...working.evalSummary,
        pairEvals: dedupePairEvals(causality.pairs.map((pair, index) => ({ ...pair, id: `ai_pair_${index}_${pair.term}` }))),
      },
    };
  }
  if (working.opinion) {
    working = { ...working, opinion: reconcileOpinionSeverity(working.opinion, working) };
  }
  const facts = deriveClinicalFacts(working);
  const opinionWarnings = parsed.data.opinion
    ? [
        ...checkRecoveryContradiction(parsed.data.opinion, facts?.dechallengeImproved),
        ...checkUnverifiedClinicalClaims(sourceText, parsed.data.opinion, facts?.dechallengeImproved),
      ]
    : [];
  const guardrailWarnings = Array.from(new Set([...actionGuard.warnings, ...opinionWarnings]));
  return {
    working,
    changedCount,
    confirmProposals: proposals.filter(proposal => isConfirmOnlyProposal(proposal.kind)),
    hasNewAiPairs: Boolean(causality?.pairs?.length),
    guardrailWarnings,
  };
}

export function prepareReviewedCase(working: AdrCase, confirmProposals: StructuredProposal[], reviewedAt: string, todayIso: string = getTodayIsoLocal()): AdrCase {
  const timeline = buildTimelineFromCase(working);
  const preservedDoubts = working.evalSummary.doubts.filter(doubt => !doubt.id.startsWith('val_'));
  const validationDoubts = collectCaseDateAndFieldWarnings(working, todayIso)
    .map((message, index) => ({ id: `val_${index}`, text: message, resolved: false }));
  const existing = working.pendingProposals || [];
  const added = confirmProposals.filter(proposal =>
    !existing.some(previous => previous.kind === proposal.kind && previous.summary === proposal.summary)
  );
  const derived = deriveDateGapQuestions(working, todayIso);
  const questions = mergeDerivedClarifications(
    normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions),
    derived,
    derived
  );
  return {
    ...working,
    originalDetail: working.originalDetail ?? working.detail,
    showOpinion: true,
    lastStep: 3,
    timeline,
    aiCausalityNote: undefined,
    reviewedAt,
    pendingProposals: [...existing, ...added],
    editQuestionItems: questions,
    editQuestions: questions.map(question => question.question),
    evalSummary: {
      ...working.evalSummary,
      doubts: [...preservedDoubts, ...validationDoubts],
    },
  };
}
