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
export function useMascotWorkState({
  chatScope,
  llmConfig,
  providerStatuses,
}: UseMascotWorkStateOptions) {
  const [pendingMascotWork, setPendingMascotWork] = useState<PendingMascotWork[]>([]);
  const pendingMascotWorkRef = useRef<PendingMascotWork[]>(pendingMascotWork);
  pendingMascotWorkRef.current = pendingMascotWork;

  const startMascotWork = (work: MascotWork) => {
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
    setPendingMascotWork((pending) => {
      const next = [...pending, startedWork];
      pendingMascotWorkRef.current = next;
      return next;
    });
    return () => {
      setPendingMascotWork((pending) => {
        const next = pending.filter((item) => item.controller !== work.controller);
        pendingMascotWorkRef.current = next;
        return next;
      });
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
    setPendingMascotWork((pending) =>
      pending.map((work) => (
        work.controller === controller
          ? { ...work, model: banner.model, effort: banner.effort }
          : work
      )),
    );
  };

  const showReviewProgress = (controller: AbortController, message: string) => {
    if (controller.signal.aborted) return;
    setPendingMascotWork((pending) =>
      pending.map((work) => {
        if (work.controller !== controller) return work;
        const lines = work.lines || [];
        if (lines[lines.length - 1] === message) return work;
        return { ...work, lines: [...lines.slice(-5), message] };
      }),
    );
  };

  const cancelScopedWork = (threadId: string, caseId: string): boolean => {
    const remaining = cancelWorkForScope(pendingMascotWorkRef.current, threadId, caseId);
    if (remaining.length === pendingMascotWorkRef.current.length) return false;
    pendingMascotWorkRef.current = remaining;
    setPendingMascotWork(remaining);
    return true;
  };

  return {
    pendingMascotWork,
    startMascotWork,
    updateMascotWorkBanner,
    showReviewProgress,
    cancelScopedWork,
  };
}
