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
} & ({ threadId: string; caseId?: string } | { caseId: string });

export type PendingMascotWork = MascotWork & {
  startedAt: number;
  model?: string;
  effort?: string;
};

interface UseMascotWorkStateOptions {
  chatScope: ChatScope;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
}

/**
 * Tracks in-flight AI work entries for the mascot progress dock, live attempt
 * model/effort updates, and scoped cancellation across active threads and cases.
 */
export type CompletedMascotLines = Record<string, { lines: string[]; seq: number }>;

function workScopeKey(work: Pick<MascotWork, 'caseId'> & { threadId?: string }): string {
  return 'threadId' in work && work.threadId ? `thread:${work.threadId}` : `case:${work.caseId}`;
}

export function useMascotWorkState({
  chatScope,
  llmConfig,
  providerStatuses,
}: UseMascotWorkStateOptions) {
  const [pendingMascotWork, setPendingMascotWork] = useState<PendingMascotWork[]>([]);
  const [completedMascotLines, setCompletedMascotLines] = useState<CompletedMascotLines>({});
  const activeWorkRef = useRef<PendingMascotWork[]>([]);
  const completedSeqRef = useRef(0);

  const startMascotWork = (work: MascotWork) => {
    const scopeKey = workScopeKey(work);
    setCompletedMascotLines((prev) => {
      if (!(scopeKey in prev)) return prev;
      const next = { ...prev };
      delete next[scopeKey];
      return next;
    });
    const stage: AiStage = work.stage ?? (
      work.activity === 'answer'
        ? (chatScope === 'ask' ? 'write' : chatScope)
        : work.activity === 'review'
          ? 'review'
          : work.activity === 'edit' ? 'edit' : 'write'
    );
    const snapshot = resolveWorkBannerConfig({
      llmConfig,
      providerStatuses,
      stage,
      hasImages: work.hasImages,
    });
    const startedWork: PendingMascotWork = {
      ...work,
      startedAt: Date.now(),
      model: snapshot.model,
      effort: snapshot.effort,
    };
    const nextStarted = [...activeWorkRef.current, startedWork];
    activeWorkRef.current = nextStarted;
    setPendingMascotWork(nextStarted);
    return () => {
      const finished = activeWorkRef.current.find((item) => item.controller === work.controller);
      if (finished?.lines?.length) {
        const lines = [...finished.lines];
        const seq = ++completedSeqRef.current;
        setCompletedMascotLines((prev) => ({ ...prev, [scopeKey]: { lines, seq } }));
      }
      const nextStopped = activeWorkRef.current.filter((item) => item.controller !== work.controller);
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
