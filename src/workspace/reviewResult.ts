import { extractCtcaeGradeNumber } from '../constants/ctcaeGuideline';
import type { AdrCase, ChatLiteratureRetry, ChatMessage, FailedLiteratureTarget, ReportConfig, StructuredProposal } from '../types/adr';
import { gradeStatusLabel } from '../domain/gradeStatus';
import { shortNaranjoScore, shortWhoLabel } from '../domain/evalChecklist';
import { resolveEvalToolSelection, selectedPairGradeParts } from '../utils/evalToolSelection';
import { mergeClarificationQuestions } from './clarification';
import {
  applyStructuredProposal,
  buildStructuredProposals,
  buildTimelineFromCase,
  collectCaseDateAndFieldWarnings,
  isConfirmOnlyProposal,
  type ParseAdrUpdateResult,
  type ParsedAdrUpdate,
} from '../domain/adrUpdate';
import { parsePatientMetaFromText } from '../utils/ruleEngine';
import { getTodayIsoLocal } from '../utils/dateValidation';
import { checkRecoveryContradiction, checkUnverifiedClinicalClaims } from '../utils/clinicalInvariants';
import { isPositiveRecoveryOutcome, isValidScaleSummary } from '../domain/causalityScoring';
import { parseOutcomeState } from '../domain/dechallengeFacts';
import { hasExplicitRecoveryEvidence } from '../domain/temporalFacts';
import { deriveClinicalFacts, reconcileOpinionSeverity } from '../domain/evalChecklist';
import { deriveCaseFactsWithSources } from './scopedFactAuthority';
import { preserveProposedSymptoms } from './chatProposals';
import { numericHoldCollection, numericHoldOf } from './ai/reviewReplySpans';
import { clearedCellLabels, keepTableValues } from '../domain/verification/previousRows';
import { buildPatientMeasureGrounding, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { preserveHeldRowEdits } from './heldReviewPreservation';
import type { NumericRowKind } from '../domain/verification/numericQuarantine';
import { replaceAiPairEvals } from './pairEvaluation';
import { deriveDateGapQuestions, mergeDerivedClarifications, normalizeClarificationQuestions } from './clarification';
import { proposalCandidateKey } from '../domain/proposalConfirmation';
import { resolveAutoDistilledDetail, sanitizeClinicalDetail } from '../utils/detailDistill';

export function applyReviewResponse(
  source: AdrCase,
  parsed: Extract<ParseAdrUpdateResult, { ok: true }>,
  opts?: { preserveOpinion?: boolean },
) {
  let working = source;
  let changedCount = 0;
  const sourceText = [source.rawEmr, source.detail].join('\n');
  const proposals = buildStructuredProposals(parsed.data, working, parsed.warnings)
    .map((item) => ({ ...item, payload: keepTableValues(item.payload, source) }));
  for (const item of proposals.filter(proposal => !isConfirmOnlyProposal(proposal))) {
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
  if (working.opinion && !opts?.preserveOpinion) {
    working = { ...working, opinion: reconcileOpinionSeverity(working.opinion, working) };
  }
  const hasNewAiPairs = Boolean(causality?.pairs?.length);
  const opinionWarnings = (() => {
    if (!parsed.data.opinion) return [];
    if (!hasNewAiPairs) {
      const facts = deriveClinicalFacts(working);
      return [
        ...checkRecoveryContradiction(parsed.data.opinion, facts?.dechallengeImproved),
        ...checkUnverifiedClinicalClaims(sourceText, parsed.data.opinion, facts?.dechallengeImproved),
      ];
    }
    // AI 평가에서는 본문 추정 호전 여부를 점수·차단·모순 경고 근거로 쓰지 않고,
    // 표가 미회복이 아닐 때만 본문 호전 기록으로 '근거가 없습니다' 경고 생략에만 참고한다.
    const authDechallenge = deriveCaseFactsWithSources(working)?.authoritativeFacts.dechallengeImproved ?? null;
    const allRecovered = working.adrRows.length > 0 && working.adrRows.every((row) => isPositiveRecoveryOutcome(row.outcome));
    const hasUnrecoveredRow = working.adrRows.some((row) => parseOutcomeState(row.outcome) === false);
    const effective = authDechallenge !== null ? authDechallenge : (allRecovered ? true : undefined);
    const narrativeFacts = effective === undefined && !hasUnrecoveredRow ? deriveClinicalFacts(working) : null;
    const narrativeRecoveredForNotice = Boolean(
      narrativeFacts && (
        narrativeFacts.dechallengeImproved === true
        || (narrativeFacts.dechallengeImproved !== false && hasExplicitRecoveryEvidence(working.detail || working.rawEmr))
      ),
    );
    const claimDechallenge = effective === true || narrativeRecoveredForNotice ? true : effective;
    return [
      ...(effective !== undefined ? checkRecoveryContradiction(parsed.data.opinion, effective) : []),
      ...checkUnverifiedClinicalClaims(sourceText, parsed.data.opinion, claimDechallenge),
    ];
  })();
  const cleared = clearedCellLabels(parsed.data);
  const clearedNotice = cleared.length > 0 ? [`요청에 따라 표에서 비웠습니다: ${cleared.join(', ')}`] : [];
  const guardrailWarnings = Array.from(new Set([...parsed.warnings, ...opinionWarnings, ...clearedNotice]));
  return {
    working,
    changedCount,
    confirmProposals: proposals.filter(proposal => isConfirmOnlyProposal(proposal)),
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
  const seenCandidateKeys = new Set(existing.map(proposalCandidateKey));
  const added: StructuredProposal[] = [];
  for (const proposal of confirmProposals) {
    const key = proposalCandidateKey(proposal);
    if (seenCandidateKeys.has(key)) continue;
    seenCandidateKeys.add(key);
    added.push(proposal);
  }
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

/** 문항 없이 온 척도 요약 중 공식 배점 범위를 벗어난 무효 문자열만 비우고 정상 요약(예: `5점 (Probable)`)은 유지한다. */
export function dropUnsupportedScores(data: ParsedAdrUpdate): ParsedAdrUpdate {
  const unsupported = (score: string | undefined, items: readonly unknown[] | undefined, kind: 'kor' | 'naranjo') =>
    Boolean(score && score !== '미평가') && !items?.length && !isValidScaleSummary(score, kind);
  const pairs = data.causality?.pairs;
  if (!pairs?.some((pair) => unsupported(pair.kor, pair.korItems, 'kor') || unsupported(pair.naranjo, pair.naranjoItems, 'naranjo'))) return data;
  return {
    ...data,
    causality: {
      ...data.causality,
      pairs: pairs.map((pair) => ({
        ...pair,
        ...(unsupported(pair.kor, pair.korItems, 'kor') ? { kor: '' } : {}),
        ...(unsupported(pair.naranjo, pair.naranjoItems, 'naranjo') ? { naranjo: '' } : {}),
      })),
    },
  };
}

export function formatChatReviewReply(res: {
  offlinePreview?: boolean;
  formatError?: boolean;
  opinionError?: string;
  error?: string;
  summary: string;
}): string {
  if (res.offlinePreview) return '웹 미리보기 모드에서는 규칙 엔진으로 인과성을 판정했습니다. AI 검토의견은 데스크톱 앱에서 연결 후 생성됩니다.';
  if (res.formatError) return 'AI가 보고서 형식(JSON)으로 응답하지 않아 규칙 엔진으로만 판정했습니다. 다시 시도를 눌러 재실행할 수 있습니다.';
  if (res.opinionError) return `표 추출·검증은 완료했지만 검토의견 생성에 실패해(${res.opinionError}) 기존 의견과 평가표는 유지했습니다. 원인을 확인한 후 [다시 리뷰]로 재시도해 주세요.`;
  if (res.error) return `AI 리뷰에 실패해(${res.error}) 규칙 엔진 평가와 문헌 조회만 반영했습니다.${/\b429\b/.test(res.error) ? ' 제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요.' : ' 원인을 확인한 후 [다시 리뷰]로 재시도해 주세요.'}`;
  return res.summary;
}

/** Applies the AI review payload and returns the review-only bookkeeping it changed. */
export function applyParsedReview(args: {
  working: AdrCase;
  parsed: Extract<ParseAdrUpdateResult, { ok: true }>;
  sourceDetail: string;
  sourceRawEmr: string;
  reportProgress: (message: string) => void;
  preserveOpinion?: boolean;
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
  const heldWarnings: string[] = [];
  let parsedForApply = args.parsed;
  if (args.parsed.data.patient && typeof args.parsed.data.patient === 'object') {
    const patient = { ...(args.parsed.data.patient as Record<string, unknown>) };
    const measureSource = [args.sourceRawEmr, args.sourceDetail, args.working.rawEmr, args.working.detail].join('\n');
    const checked = validatePatientNumericFields(patient, buildPatientMeasureGrounding(measureSource, working.meta), measureSource);
    if (checked.cleared) {
      heldWarnings.push(...checked.warnings);
      const kept = Object.keys(patient).length > 0 ? patient as typeof parsedForApply.data.patient : undefined;
      parsedForApply = { ...parsedForApply, data: { ...parsedForApply.data, patient: kept } };
    }
  }
  const scored = dropUnsupportedScores(parsedForApply.data);
  if (scored !== parsedForApply.data) heldWarnings.push('유효하지 않은 한국형·Naranjo 점수 요약은 비웠습니다.');
  const preservedParsed = {
    ...parsedForApply,
    data: preserveHeldRowEdits(working, scored),
  };
  const review = applyReviewResponse(working, preservedParsed, { preserveOpinion: args.preserveOpinion });
  const detailCandidate = sanitizeClinicalDetail(preservedParsed.data.detail || preservedParsed.data.revisedDetail || '');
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
  // 수치·함량·날짜 보류로 필드·텍스트가 비워진 경우에도 사용자가 개별 확인·거절할 수 있게 제안을 남긴다.
  const numericHold = numericHoldOf(args.parsed);
  if (numericHold) {
    const stamp = Date.now();
    const byKind = new Map<NumericRowKind, typeof numericHold.rows>();
    for (const row of numericHold.rows) {
      const list = byKind.get(row.rowKind) ?? [];
      list.push(row);
      byKind.set(row.rowKind, list);
    }
    let ordinal = 0;
    for (const [rowKind, rows] of byKind) {
      const collection = numericHoldCollection(rowKind);
      const tableLabel = rowKind === 'adr' ? '이상반응 표' : rowKind === 'suspect' ? '의심약 표' : '병용약 표';
      const sanitizedRows = numericHold.sanitized[collection];
      confirmProposals.push({
        id: `sp_numeric_${rowKind}_${stamp}_${ordinal++}`,
        kind: rowKind,
        label: `수치·함량 보류 확인 (${tableLabel})`,
        summary: rows.map((row) => `${row.rowKey}${row.rowKey && row.field ? ' · ' : ''}${row.field}`).filter(Boolean).join(' / ') || tableLabel,
        payload: {
          ...(sanitizedRows !== undefined ? { [collection]: sanitizedRows } : {}),
          holdRows: rows,
        },
        applied: false,
        confirmOnly: true,
        warning: '원문과 다른 수치·함량·날짜가 있어 해당 필드를 비우거나 기존 값으로 되돌렸습니다. 후보를 확인한 뒤 적용하거나 거절해 주세요.',
      });
    }
    if (numericHold.opinion) {
      confirmProposals.push({
        id: `sp_numeric_opinion_${stamp}`,
        kind: 'opinion',
        label: '수치·날짜 보류 확인 (검토의견 제안)',
        summary: '원문과 다른 수치·날짜가 포함된 검토의견 제안을 보류했습니다.',
        payload: { opinion: numericHold.opinion },
        applied: false,
        confirmOnly: true,
        blocked: true,
        warning: '원문과 다른 수치·날짜가 있어 검토의견 제안을 보류했습니다. 적용 전에 다시 확인해 주세요.',
      });
    }
    if (numericHold.detail) {
      confirmProposals.push({
        id: `sp_numeric_detail_${stamp}`,
        kind: 'detail',
        label: '수치·날짜 보류 확인 (상세내용 제안)',
        summary: '원문과 다른 수치·날짜가 포함된 상세내용 제안을 보류했습니다.',
        payload: { revisedDetail: numericHold.detail },
        applied: false,
        confirmOnly: true,
        blocked: true,
        warning: '원문과 다른 수치·날짜가 있어 상세내용 제안을 보류했습니다. 적용 전에 다시 확인해 주세요.',
      });
    }
  }
  return {
    working: review.working,
    questionsStatus: args.parsed.data.questionsStatus || 'omitted',
    guardrailWarnings: Array.from(new Set([...review.guardrailWarnings, ...heldWarnings])),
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

/** Formats the concise review summary, pair lines, warnings, and toast text. */
export function formatReviewOutcomeSummary(args: {
  finalCase: AdrCase;
  reportConfig: ReportConfig;
  changedCount: number;
  failedTargets: readonly FailedLiteratureTarget[];
  skipLiterature: boolean;
  guardrailWarnings: ReadonlySet<string>;
  truncationNotice: string | null;
}) {
  const pairEvals = args.finalCase.evalSummary.pairEvals || [];
  const toolSelection = resolveEvalToolSelection(args.reportConfig);
  const toolFormat = { who: shortWhoLabel, naranjo: shortNaranjoScore };
  const gradePartsOf = (pair: Parameters<typeof selectedPairGradeParts>[0]) =>
    selectedPairGradeParts(pair, toolSelection, toolFormat);
  const primaryGradeOf = (pair: Parameters<typeof selectedPairGradeParts>[0]) =>
    gradePartsOf(pair)[0] ?? '평가 결과';
  const pairLines = pairEvals.map((p, i) => {
    const gradeParts = gradePartsOf(p);
    return `(${i + 1}) ${[p.drug, p.term].filter(Boolean).join(' — ')}: ${gradeParts.length ? `${gradeParts.join(', ')}, ` : ''}${p.sae}${p.outcome ? ` · ${p.outcome}` : ''}${p.source === 'ai' ? ' · AI 추정, 확인 필요' : ''}${gradeStatusLabel(p) && ` · ${gradeStatusLabel(p)}`}`;
  });
  const summaryParts = [
    toolSelection.who && args.finalCase.evalSummary.who !== '미평가' ? `WHO-UMC ${args.finalCase.evalSummary.who}` : '',
    toolSelection.kor && args.finalCase.evalSummary.kor !== '미평가' ? `한국형 ${args.finalCase.evalSummary.kor}` : '',
    toolSelection.naranjo && args.finalCase.evalSummary.naranjo !== '미평가' ? `Naranjo ${args.finalCase.evalSummary.naranjo}` : '',
    toolSelection.ctcae && args.finalCase.evalSummary.ctcae !== '미평가' ? `CTCAE ${args.finalCase.evalSummary.ctcae}` : '',
  ].filter(Boolean);
  const summary =
    args.changedCount > 0 || args.finalCase.evalSummary.who !== '미평가'
      ? pairEvals.length > 1
        ? `리뷰 완료: 이상반응 ${pairEvals.length}건 쌍별 등급 ${pairEvals.map(primaryGradeOf).join(' / ')} (총 ${Math.max(1, args.changedCount)}개 항목 반영)`
        : summaryParts.length > 0
          ? `리뷰 완료: ${summaryParts.join(', ')} (총 ${Math.max(1, args.changedCount)}개 항목 반영)`
          : `리뷰 완료 (총 ${Math.max(1, args.changedCount)}개 항목 반영)`
      : '리뷰 완료 (변경 사항 없음 — 의심약 또는 이상반응 행을 입력하면 정량 인과성이 계산됩니다)';
  const partialFailureNote =
    args.failedTargets.length > 0
      ? `⚠ 문헌 일부 조회 실패 (${args.failedTargets.map((item) => item.displayDrug).join(', ')}). 아래 버튼으로 실패한 항목만 다시 조회할 수 있습니다.`
      : '';
  const scopeNarrowNote = args.skipLiterature
    ? '사용자 요청에 따라 남은 문헌 조회를 제외하고 AI·규칙 검토를 완료했습니다.'
    : '';
  const guardrailNote =
    args.guardrailWarnings.size > 0
      ? `⚠ 원문 근거 확인 · ${Array.from(args.guardrailWarnings).join(' / ')}`
      : '';
  const reviewSummary = [
    summary,
    ...pairLines,
    guardrailNote,
    args.truncationNotice,
    partialFailureNote,
    scopeNarrowNote,
    args.finalCase.opinion,
  ]
    .filter(Boolean)
    .join('\n\n');
  const toastMessage = args.guardrailWarnings.size > 0
    ? `${summary} · 원문 근거 확인 ${args.guardrailWarnings.size}건`
    : summary;
  return { summary, reviewSummary, toastMessage };
}
