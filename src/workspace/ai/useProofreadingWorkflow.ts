import { useRef, useState } from 'react';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type {
  AdrCase,
  AdrRow,
  ChatProposalCardItem,
  LlmConfig,
  PathBCase,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
  WritingSettings,
} from '../../types/adr';
import { getTodayIsoLocal } from '../../domain/adrUpdate';
import { buildReportSystemPrompt, reasoningEffortNote } from '../../utils/chatPrompt';
import { collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import {
  deriveDateGapQuestions,
  mergeDerivedClarifications,
  normalizeClarificationQuestions,
} from '../clarification';
import { enrichAdrRowsWithMeddra, enrichCaseMeddra, lookupMeddraForTerms } from '../meddraLookup';
import { runProofreading } from '../proofreadingRun';
import { captureReviewSnapshot, clarificationBasis } from '../reviewSnapshot';
import type { AdrJsonRetryOptions, AdrJsonRetryResult } from '../usePhiGate';
import { reasoningEffortHint } from './effortHint';
import { buildProposalCardItems } from './proposalCards';
import type { MascotWork } from './useMascotWorkState';
import { isLatestScopedRequest } from './workCancellation';

export interface EditProofreadResult {
  ok: boolean;
  fixCount: number;
  proposalCount: number;
  cleanReply: string;
  meta: string;
  proposalCards?: ChatProposalCardItem[];
  formatError?: boolean;
  error?: string;
  offlinePreview?: boolean;
  superseded?: boolean;
}

interface UseProofreadingWorkflowOptions {
  curCase: AdrCase;
  curCaseIdRef: { current: string };
  activeThreadIdRef: { current: string };
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    id: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
  ) => void;
  reportConfig: ReportConfig;
  writingSettings?: WritingSettings;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  customDict: string[];
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  reportScopedRulesRef: { current: Record<string, string[]> };
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  startMascotWork: (work: MascotWork) => () => void;
  updateMascotWorkBanner: (controller: AbortController, attempt: LlmAttemptInfo) => void;
  showReviewProgress?: (controller: AbortController, message: string) => void;
}

/**
 * Coordinates A4 proofreading runs (edit stage), MedDRA term enrichment on proposed
 * reactions, and request-sequence / case-switch guards against stale results.
 */
export function useProofreadingWorkflow({
  curCase,
  curCaseIdRef,
  activeThreadIdRef,
  getCaseById,
  updateCaseById,
  reportConfig,
  writingSettings,
  userRefs,
  pathBCases,
  customDict,
  llmConfig,
  providerStatuses,
  reportScopedRulesRef,
  callAiWithAdrJsonRetry,
  startMascotWork,
  updateMascotWorkBanner,
  showReviewProgress,
}: UseProofreadingWorkflowOptions) {
  const editRequestSeq = useRef(0);
  const [editBusy, setEditBusy] = useState(false);
  const [editStatusMsg, setEditStatusMsg] = useState<string>('');

  const runEditProofread = async (
    userPrompt?: string,
    parentSignal?: AbortSignal,
    opts?: { expectedThreadId?: string; controller?: AbortController; snapshotOverride?: AdrCase; history?: string; reportConfigOverride?: ReportConfig },
  ): Promise<EditProofreadResult> => {
    if (!parentSignal && editBusy) {
      const msg = '맞춤법·임상 표현 첨삭을 이미 진행하고 있습니다.';
      return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '첨삭 진행 중', error: msg };
    }
    const snap = opts?.snapshotOverride || getCaseById(curCase.id) || curCase;
    const todayIso = getTodayIsoLocal();
    const sourceText = snap.detail.trim() || snap.rawEmr.trim();
    if (!sourceText) {
      const msg = '첨삭할 본문이나 EMR 내용이 없습니다.';
      setEditStatusMsg(msg);
      return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '첨삭 안내', error: msg };
    }
    const editId = ++editRequestSeq.current;
    const changed = captureReviewSnapshot(snap);
    const fixesSnapshot = JSON.stringify(snap.fixes);

    const controller = opts?.controller ?? new AbortController();
    const signal = parentSignal || controller.signal;
    const stopMascotWork = !parentSignal && !opts?.controller
      ? startMascotWork({ caseId: snap.id, activity: 'edit', controller })
      : undefined;
    setEditBusy(true);
    setEditStatusMsg('맞춤법·임상 표현 첨삭 제안을 생성하는 중입니다…');
    try {
      const sys = buildReportSystemPrompt({
        history: opts?.history?.trim() || '',
        scope: 'edit',
        reportConfig: opts?.reportConfigOverride ?? reportConfig,
        userRefs,
        pathBCases,
        curCase: snap,
        reportRules: reportScopedRulesRef.current[snap.id] ?? [],
        confirmedAnswers: normalizeClarificationQuestions(snap.editQuestionItems, snap.editQuestions),
        writingSettings,
      });
      const effortNote = reasoningEffortHint(llmConfig, providerStatuses);
      const result = await runProofreading(
        {
          snapshot: snap,
          dictionary: customDict,
          systemPrompt: effortNote ? `${sys}\n\n${effortNote}` : sys,
          userPrompt,
          signal,
          todayIso,
        },
        (request) =>
          callAiWithAdrJsonRetry({
            ...request,
            actionLabel: 'AI 첨삭',
            caseId: snap.id,
            structuredMaskTerms: collectStructuredPhiTerms(snap),
            reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'edit'),
            injectStreamReviewBrief: true,
            effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
            onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
            onProgress: (message) => showReviewProgress?.(controller, message),
          }),
      );

      const checkLatest = () =>
        isLatestScopedRequest({
          signal,
          caseId: snap.id,
          curCaseIdRef,
          requestId: editId,
          latestRequestSeqRef: editRequestSeq,
          threadId: opts?.expectedThreadId,
          activeThreadIdRef,
        });

      const patch = result.patch;
      if (patch) {
        showReviewProgress?.(controller, `첨삭 제안 ${patch.fixes?.length ?? 0}건 정리`);
      }
      let isLatestEdit = checkLatest();
      // 로컬 MedDRA 인덱스가 로드되어 있으면 첨삭 결과의 이상반응 용어를 자동 조회한다.
      // 웹 미리보기·인덱스 미로드에서는 null을 받아 그대로 no-op 된다.
      let meddraMap = new Map<string, { term: string; code: string }>();
      if (patch && isLatestEdit) {
        const proposedAdrTerms = patch.proposals.flatMap((proposal) => {
          if (proposal.kind !== 'adr' || !Array.isArray(proposal.payload.adrRows)) return [];
          return (proposal.payload.adrRows as AdrRow[]).map((row) => row.term);
        });
        meddraMap = await lookupMeddraForTerms(
          [...snap.adrRows.map((row) => row.term), ...proposedAdrTerms],
          signal,
        );
        isLatestEdit = checkLatest();
      }
      if (patch && isLatestEdit) {
        const latestBeforeCommit = getCaseById(snap.id);
        if (
          !latestBeforeCommit ||
          changed(latestBeforeCommit) ||
          JSON.stringify(latestBeforeCommit.fixes) !== fixesSnapshot
        ) {
          const conflictMsg =
            '첨삭 중 문서 또는 제안이 변경되어 새 제안을 반영하지 않았습니다. 최신 본문으로 다시 첨삭해 주세요.';
          setEditStatusMsg(conflictMsg);
          return {
            ok: false,
            fixCount: 0,
            proposalCount: 0,
            cleanReply: conflictMsg,
            meta: '변경 감지로 미반영',
          };
        }
        updateCaseById(snap.id, (prev) => {
          if (changed(prev) || JSON.stringify(prev.fixes) !== fixesSnapshot) return prev;
          const derived = deriveDateGapQuestions(prev, todayIso);
          const questions = mergeDerivedClarifications(
            normalizeClarificationQuestions(prev.editQuestionItems, prev.editQuestions),
            patch.questions,
            derived,
          );
          const proposals = patch.proposals.map((proposal) => {
            if (proposal.kind !== 'adr' || !Array.isArray(proposal.payload.adrRows)) return proposal;
            return {
              ...proposal,
              payload: {
                ...proposal.payload,
                adrRows: enrichAdrRowsWithMeddra(proposal.payload.adrRows as AdrRow[], meddraMap),
              },
            };
          });
          return enrichCaseMeddra(
            {
              ...prev,
              originalDetail: prev.originalDetail ?? prev.detail,
              fixes: patch.fixes,
              editQuestions: questions.map((q) => q.question),
              editQuestionItems: questions,
              clarificationCoverage: {
                ...prev.clarificationCoverage,
                edit: {
                  basis: clarificationBasis(snap),
                  status: result.offlinePreview
                    ? 'offline'
                    : result.error || result.formatError
                      ? 'failed'
                      : result.questionsStatus || 'omitted',
                },
              },
              pendingProposals: proposals,
              lastStep: 2,
            },
            meddraMap,
          );
        });
      }
      if (isLatestEdit) setEditStatusMsg(result.cleanReply);
      const includeCards =
        patch && (result.cards === 'always' || (result.cards === 'if-fixes' && patch.fixes.length > 0));
      return {
        ok: result.ok,
        fixCount: patch?.fixes.length ?? 0,
        proposalCount: patch?.proposals.length ?? 0,
        cleanReply: result.cleanReply,
        meta: result.meta,
        ...(includeCards ? { proposalCards: buildProposalCardItems(patch.fixes, patch.proposals) } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
        ...(result.formatError ? { formatError: true } : {}),
        ...(result.offlinePreview ? { offlinePreview: true } : {}),
        ...(!isLatestEdit && !signal.aborted ? { superseded: true } : {}),
      };
    } finally {
      stopMascotWork?.();
      if (editId === editRequestSeq.current) setEditBusy(false);
    }
  };

  return {
    editBusy,
    editStatusMsg,
    setEditStatusMsg,
    runEditProofread,
  };
}
