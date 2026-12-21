import { extractCtcaeGradeNumber } from '../constants/ctcaeGuideline';
import type { AdrCase, ChatLiteratureRetry, ChatMessage, StructuredProposal } from '../types/adr';
import { mergeClarificationQuestions } from './clarification';
import {
  applyStructuredProposal,
  buildStructuredProposals,
  buildTimelineFromCase,
  collectCaseDateAndFieldWarnings,
  isConfirmOnlyProposal,
  type ParseAdrUpdateResult,
} from '../domain/adrUpdate';
import { parsePatientMetaFromText } from '../utils/ruleEngine';
import { getTodayIsoLocal } from '../utils/dateValidation';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';
import { checkRecoveryContradiction, checkUnverifiedClinicalClaims } from '../utils/clinicalInvariants';
import { deriveClinicalFacts, reconcileOpinionSeverity } from '../domain/evalChecklist';
import { preserveProposedSymptoms } from './chatProposals';
import { guardReviewOutputFacts, hasBlockedFactRule } from './ai/ruleOutputFactGuard';
import { replaceAiPairEvals } from './pairEvaluation';
import { deriveDateGapQuestions, mergeDerivedClarifications, normalizeClarificationQuestions } from './clarification';
import { resolveAutoDistilledDetail, sanitizeClinicalDetail } from '../utils/detailDistill';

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
        pairEvals: replaceAiPairEvals(causality.pairs, source.evalSummary.pairEvals),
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

/** Applies the AI review payload and returns the review-only bookkeeping it changed. */
export function applyParsedReview(args: {
  working: AdrCase;
  parsed: Extract<ParseAdrUpdateResult, { ok: true }>;
  sourceDetail: string;
  sourceRawEmr: string;
  reportProgress: (message: string) => void;
  reportConfig?: import('../types/adr').ReportConfig;
  caseRules?: readonly string[];
}) {
  const opinionLine = args.parsed.data.opinion?.trim().split(/\r?\n/, 1)[0];
  if (opinionLine) args.reportProgress(`AI 검토의견 수신 · ${opinionLine}`);
  const questions = mergeClarificationQuestions(
    normalizeClarificationQuestions(args.working.editQuestionItems, args.working.editQuestions),
    args.parsed.data.questionItems || [],
  );
  const boundedSource = [args.sourceDetail, args.sourceRawEmr].join('\n');
  const working: AdrCase = {
    ...args.working,
    editQuestionItems: questions,
    editQuestions: questions.map((q) => q.question),
    clarificationFacts: [...(args.working.clarificationFacts || []), ...(args.parsed.data.facts || [])].filter(
      (fact) => !!fact.evidence && boundedSource.includes(fact.evidence),
    ),
  };
  // 모델이 근거 없는 규칙을 따르더라도 원문·기존 표에 없는 수치·용량·체중은 적용하지 않는다.
  const factGuarded = guardReviewOutputFacts(args.working, args.parsed.data, {
    stripScoreSummaries: hasBlockedFactRule(args.reportConfig, args.caseRules),
  });
  const parsedForApply = factGuarded.warnings.length
    ? { ...args.parsed, data: factGuarded.data, warnings: [...(args.parsed.warnings ?? []), ...factGuarded.warnings] }
    : args.parsed;
  const review = applyReviewResponse(working, parsedForApply);
  const detailCandidate = sanitizeClinicalDetail(parsedForApply.data.detail || parsedForApply.data.revisedDetail || '');
  const autoDetail = resolveAutoDistilledDetail(working, detailCandidate);
  const confirmProposals = [...review.confirmProposals];
  if (detailCandidate && !autoDetail && detailCandidate !== working.detail.trim()) {
    confirmProposals.push({
      id: `sp_detail_${Date.now()}`,
      kind: 'detail',
      label: '본문 정리 제안 (EMR → ADR 보고서)',
      summary: detailCandidate,
      payload: { revisedDetail: detailCandidate },
      applied: false,
    });
  }
  return {
    working: review.working,
    questionsStatus: parsedForApply.data.questionsStatus || 'omitted',
    guardrailWarnings: Array.from(new Set([...review.guardrailWarnings, ...factGuarded.warnings])),
    changedCount: review.changedCount,
    confirmProposals,
    hasNewAiPairs: review.hasNewAiPairs,
    detailCandidate,
  };
}

/** Builds the chat reply that accompanies a finished review. */
export function buildReviewReplyMessage(args: {
  summary: string;
  meta: string;
  context: string;
  literatureRetry?: ChatLiteratureRetry;
}): ChatMessage {
  return {
    id: `review_${crypto.randomUUID()}`,
    sender: 'ai',
    text: args.summary,
    meta: args.meta,
    contextSnapshot: args.context,
    ...(args.literatureRetry ? { literatureRetry: args.literatureRetry } : {}),
  };
}

/** Standard non-success results for a review that was superseded or aborted. */
export function createReviewRunResults() {
  return {
    supersededResult: () => ({
      ok: false as const,
      summary: '새 평가·리뷰 요청으로 이전 결과를 반영하지 않았습니다.',
      meta: '이전 요청 무시',
      superseded: true,
    }),
    abortedResult: () => ({
      ok: false as const,
      summary: '작업을 중단했습니다.',
      meta: '중단됨',
      error: '작업을 중단했습니다.',
    }),
  };
}
