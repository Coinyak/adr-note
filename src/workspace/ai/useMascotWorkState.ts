import { useRef, useState } from 'react';
import type { MascotActivity } from '../../components/Mascot';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { ChatScope, LlmConfig, ProviderStatus } from '../../types/adr';
import { resolveAttemptBanner, resolveWorkBannerConfig, type AiStage } from '../../utils/stageEffort';
import { cancelWorkForScope } from './workCancellation';

export type MascotWork = {
  activity: MascotActivity;
  controller: AbortController;
  lines?: string[];
  stage?: AiStage;
  hasImages?: boolean;
  /** A4 문서의 `AI 작성` 요청임을 표시해 이전 채팅 실패 배지를 물려받지 않게 한다. */
  origin?: 'a4_writing';
} & ({ threadId: string; caseId?: string } | { caseId: string });

export type PendingMascotWork = MascotWork & {
  workId: string;
  startedAt: number;
  model?: string;
  effort?: string;
};

export type MascotWorkStatus = 'success' | 'cancelled' | 'failed';

export interface CompletedMascotWork {
  workId: string;
  activity: MascotActivity;
  lines: string[];
  seq: number;
  startedAt: number;
  completedAt: number;
  status: MascotWorkStatus;
  threadId?: string;
  caseId?: string;
  origin?: 'a4_writing';
}

interface UseMascotWorkStateOptions {
  chatScope: ChatScope;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  activeThreadIdRef?: { current: string };
}

/**
 * Tracks in-flight AI work entries for the mascot progress dock, live attempt
 * model/effort updates, and scoped cancellation across active threads and cases.
 */
export type CompletedMascotLines = Record<string, CompletedMascotWork>;

function workScopeKey(work: Pick<MascotWork, 'caseId'> & { threadId?: string }): string {
  return 'threadId' in work && work.threadId ? `thread:${work.threadId}` : `case:${work.caseId}`;
}

/** Completed work is shown only in its own conversation; case scope is a fallback. */
export function selectCompletedMascotWork(
  completed: CompletedMascotLines,
  threadId: string,
  caseId: string,
): CompletedMascotWork | undefined {
  return completed[`thread:${threadId}`] ?? completed[`case:${caseId}`];
}

export function selectVisibleMascotWork(
  pending: readonly PendingMascotWork[],
  completed: CompletedMascotLines,
  activeThreadId: string,
  caseId: string,
) {
  const visibleWork = pending.reduce<PendingMascotWork | undefined>((current, work) => {
    const visible = 'threadId' in work ? work.threadId === activeThreadId : work.caseId === caseId;
    return visible ? work : current;
  }, undefined);
  const completedWork = selectCompletedMascotWork(completed, activeThreadId, caseId);
  return {
    visibleWork,
    activityLines: visibleWork ? visibleWork.lines : completedWork?.lines,
    completedWork: visibleWork ? undefined : completedWork,
  };
}

export function useMascotWorkState({
  chatScope,
  llmConfig,
  providerStatuses,
  activeThreadIdRef,
}: UseMascotWorkStateOptions) {
  const [pendingMascotWork, setPendingMascotWork] = useState<PendingMascotWork[]>([]);
  const [completedMascotLines, setCompletedMascotLines] = useState<CompletedMascotLines>({});
  const activeWorkRef = useRef<PendingMascotWork[]>([]);
  const completedSeqRef = useRef(0);

  const recordCompletion = (work: PendingMascotWork, status: MascotWorkStatus) => {
    const scopeKey = workScopeKey(work);
    const seq = ++completedSeqRef.current;
    setCompletedMascotLines((prev) => ({
      ...prev,
      [scopeKey]: {
        workId: work.workId,
        activity: work.activity,
        lines: [...(work.lines ?? [])],
        seq,
        startedAt: work.startedAt,
        completedAt: Date.now(),
        status,
        ...('threadId' in work && work.threadId ? { threadId: work.threadId } : {}),
        ...(work.caseId ? { caseId: work.caseId } : {}),
        ...(work.origin ? { origin: work.origin } : {}),
      },
    }));
  };

  const startMascotWork = (work: MascotWork) => {
    // Every work belongs to the conversation that was active when it started,
    // including document-triggered reviews, so it never appears in another thread.
    const scopedWork: MascotWork =
      !('threadId' in work) && activeThreadIdRef?.current
        ? { ...work, threadId: activeThreadIdRef.current }
        : work;
    const scopeKey = workScopeKey(scopedWork);
    setCompletedMascotLines((prev) => {
      if (!(scopeKey in prev)) return prev;
      const next = { ...prev };
      delete next[scopeKey];
      return next;
    });
    const stage: AiStage = scopedWork.stage ?? (
      scopedWork.activity === 'answer'
        ? (chatScope === 'ask' ? 'write' : chatScope)
        : scopedWork.activity === 'review'
          ? 'review'
          : scopedWork.activity === 'edit' ? 'edit' : 'write'
    );
    const snapshot = resolveWorkBannerConfig({
      llmConfig,
      providerStatuses,
      stage,
      hasImages: scopedWork.hasImages,
    });
    const startedWork: PendingMascotWork = {
      ...scopedWork,
      workId: `work_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      startedAt: Date.now(),
      model: snapshot.model,
      effort: snapshot.effort,
    };
    const nextStarted = [...activeWorkRef.current, startedWork];
    activeWorkRef.current = nextStarted;
    setPendingMascotWork(nextStarted);
    return (status?: MascotWorkStatus) => {
      const finished = activeWorkRef.current.find((item) => item.controller === scopedWork.controller);
      // A completion record is created even with no progress line. Otherwise the
      // previous work in the same case can be mistaken for this one's summary.
      if (finished) {
        recordCompletion(
          finished,
          status ?? (finished.controller.signal.aborted ? 'cancelled' : 'success'),
        );
      }
      const nextStopped = activeWorkRef.current.filter((item) => item.controller !== scopedWork.controller);
      activeWorkRef.current = nextStopped;
      setPendingMascotWork(nextStopped);
    };
  };

  const updateMascotWorkBanner = (controller: AbortController, attempt: LlmAttemptInfo) => {
    if (controller.signal.aborted) return;
    const banner = resolveAttemptBanner({
      provider: attempt.provider,
      model: attempt.model,
      reasoningEffort: attempt.reasoningEffort,
      providerStatuses,
      visibleAntigravityModels: llmConfig.visibleModels?.antigravityCli,
    });
    const next = activeWorkRef.current.map((work) => (
      work.controller === controller
        ? { ...work, model: banner.model, effort: banner.effort }
        : work
    ));
    activeWorkRef.current = next;
    setPendingMascotWork(next);
  };

  const showReviewProgress = (controller: AbortController, message: string) => {
    if (controller.signal.aborted) return;
    const next = activeWorkRef.current.map((work) => {
      if (work.controller !== controller) return work;
      const lines = work.lines || [];
      if (lines[lines.length - 1] === message) return work;
      return { ...work, lines: [...lines.slice(-39), message] };
    });
    activeWorkRef.current = next;
    setPendingMascotWork(next);
  };

  const cancelScopedWork = (threadId: string, caseId: string): boolean => {
    const remaining = cancelWorkForScope(activeWorkRef.current, threadId, caseId);
    if (remaining.length === activeWorkRef.current.length) return false;
    const cancelled = activeWorkRef.current.filter((work) => !remaining.includes(work));
    // Record the cancellation now: the workflow's finally may run after this
    // work has already been removed from the active list.
    cancelled.forEach((work) => recordCompletion(work, 'cancelled'));
    activeWorkRef.current = remaining;
    setPendingMascotWork(remaining);
    return true;
  };

  return {
    pendingMascotWork,
    completedMascotLines,
    startMascotWork,
    updateMascotWorkBanner,
    showReviewProgress,
    cancelScopedWork,
  };
}
