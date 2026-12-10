import { useEffect, useRef, useState } from 'react';
import { sendLlmChatSafe } from '../services/tauriBridge';
import type { LlmConfig, ProviderStatus } from '../types/adr';
import { parseAdrUpdateResponse } from '../utils/adrUpdate';
import { PROVIDER_GROUP_META } from '../utils/llmModels';
import { isCloudPhiConfirmNeeded } from '../utils/phiMask';

export interface PhiDecision {
  proceed: boolean;
  extraMaskTerms: string[];
  imagesBase64?: string[];
  allowCloudImages?: boolean;
}

export interface PendingPhiConfirm {
  requestId?: number;
  actionLabel: string;
  providerLabel: string;
  text: string;
  patientNames: string[];
  imagesBase64?: string[];
}

export interface PhiConfirmationRequest {
  actionLabel: string;
  previewText: string;
  patientNames: string[];
  imagesBase64?: string[];
  signal?: AbortSignal;
}

export interface AdrJsonRetryOptions {
  actionLabel?: string;
  systemPrompt: string;
  userPrompt: string;
  patientNames: string[];
  imagesBase64?: string[];
  proofread?: boolean;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  /** 단계별 추론 강도. 비우면 사용자가 설정한 값을 그대로 쓴다. */
  reasoningEffort?: LlmConfig['reasoningEffort'];
  /** 스트리밍 중 검토 요지 서두 문구 삽입 여부를 백엔드에 명시한다. */
  injectStreamReviewBrief?: boolean;
  /** 폴백 프로바이더로 전환될 때 다시 동기화할 사용자 추론 강도 힌트. */
  effortHint?: string;
}

export type LiveChatResult = Awaited<ReturnType<typeof sendLlmChatSafe>>;
export type ParsedAdrUpdate = ReturnType<typeof parseAdrUpdateResponse>;

export interface AdrJsonRetryResult {
  live: LiveChatResult;
  parsed: ParsedAdrUpdate | null;
}

export interface UsePhiGateOptions {
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
}

/**
 * Owns the cloud-PHI confirmation gate and the ADR JSON retry wrapper.
 * The confirmation modal itself is rendered by App from pendingPhiConfirm.
 */
export function usePhiGate({ llmConfig, providerStatuses }: UsePhiGateOptions) {
  const [pendingPhiConfirm, setPendingPhiConfirm] = useState<PendingPhiConfirm | null>(null);
  const pendingPhiResolveRef = useRef<((decision: PhiDecision) => void) | null>(null);
  const confirmSeqRef = useRef(0);

  useEffect(() => () => {
    if (pendingPhiResolveRef.current) {
      pendingPhiResolveRef.current({ proceed: false, extraMaskTerms: [] });
      pendingPhiResolveRef.current = null;
    }
  }, []);

  const requestPhiConfirmationIfNeeded = (opts: PhiConfirmationRequest): Promise<PhiDecision> => {
    const hasImages = (opts.imagesBase64?.length ?? 0) > 0;
    if (!isCloudPhiConfirmNeeded(llmConfig, providerStatuses, hasImages)) {
      return Promise.resolve({ proceed: true, extraMaskTerms: [] });
    }
    if (opts.signal?.aborted) {
      return Promise.resolve({ proceed: false, extraMaskTerms: [] });
    }
    if (pendingPhiResolveRef.current) {
      pendingPhiResolveRef.current({ proceed: false, extraMaskTerms: [] });
      pendingPhiResolveRef.current = null;
    }
    const providerLabel =
      llmConfig.provider === 'auto'
        ? '자동 선택 AI'
        : PROVIDER_GROUP_META[llmConfig.provider]?.company ?? llmConfig.provider;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (decision: PhiDecision) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener('abort', onAbort);
        if (pendingPhiResolveRef.current === finish) pendingPhiResolveRef.current = null;
        setPendingPhiConfirm(null);
        resolve(decision);
      };
      const onAbort = () => finish({ proceed: false, extraMaskTerms: [] });
      pendingPhiResolveRef.current = finish;
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      setPendingPhiConfirm({
        requestId: ++confirmSeqRef.current,
        actionLabel: opts.actionLabel,
        providerLabel,
        text: opts.previewText,
        patientNames: opts.patientNames,
        imagesBase64: opts.imagesBase64,
      });
    });
  };

  const callAiWithAdrJsonRetry = async (opts: AdrJsonRetryOptions): Promise<AdrJsonRetryResult> => {
    let extraMaskTerms: string[] = [];
    let finalImages = opts.imagesBase64 || [];
    let allowCloudImages = false;
    if (isCloudPhiConfirmNeeded(llmConfig, providerStatuses, finalImages.length > 0)) {
      const phiDecision = await requestPhiConfirmationIfNeeded({
        actionLabel: opts.actionLabel || '보고서 AI 요청',
        previewText: `${opts.userPrompt}\n\n${opts.systemPrompt}`,
        patientNames: opts.patientNames,
        imagesBase64: finalImages,
        signal: opts.signal,
      });
      if (!phiDecision.proceed || opts.signal?.aborted) {
        return {
          live: { ok: false as const, offlinePreview: false as const, error: '사용자가 외부 전송을 취소했습니다.' },
          parsed: null,
        };
      }
      extraMaskTerms = phiDecision.extraMaskTerms;
      if (phiDecision.imagesBase64) finalImages = phiDecision.imagesBase64;
      allowCloudImages = Boolean(phiDecision.allowCloudImages);
    }
    const requestConfig = opts.reasoningEffort
      ? { ...llmConfig, reasoningEffort: opts.reasoningEffort }
      : llmConfig;
    const injectStreamReviewBrief = opts.injectStreamReviewBrief ?? true;
    const first = await sendLlmChatSafe({
      config: requestConfig,
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
      patientNames: opts.patientNames,
      extraMaskTerms,
      imagesBase64: finalImages,
      allowCloudImages,
      proofread: opts.proofread,
      injectStreamReviewBrief,
      effortHint: opts.effortHint,
      signal: opts.signal,
      onProgress: opts.onProgress,
    });
    if (!first.ok || opts.signal?.aborted) return { live: first, parsed: null };
    const p1 = parseAdrUpdateResponse(first.data.reply);
    if (p1.ok) return { live: first, parsed: p1 };

    opts.onProgress?.('보고서 응답 형식을 다시 요청하는 중');
    const retry = await sendLlmChatSafe({
      config: requestConfig,
      systemPrompt: `${opts.systemPrompt}\n\n[형식 재요청]\n직전 응답에 올바른 \`\`\`adr-update JSON 블록이 누락되었거나 파싱에 실패했습니다. 반드시 유효한 JSON만 \`\`\`adr-update 코드블록으로 포함하세요.`,
      userPrompt: opts.userPrompt,
      patientNames: opts.patientNames,
      extraMaskTerms,
      imagesBase64: finalImages,
      allowCloudImages,
      proofread: opts.proofread,
      injectStreamReviewBrief,
      effortHint: opts.effortHint,
      signal: opts.signal,
      onProgress: opts.onProgress,
    });
    if (opts.signal?.aborted) return { live: retry, parsed: null };
    if (retry.ok) {
      const p2 = parseAdrUpdateResponse(retry.data.reply);
      return { live: retry, parsed: p2 };
    }
    return { live: first, parsed: p1 };
  };

  /** Resolves the pending confirmation, as the PhiConfirmModal approve/reject callbacks do. */
  const resolvePhiConfirmation = (decision: PhiDecision) => {
    pendingPhiResolveRef.current?.(decision);
  };

  return {
    pendingPhiConfirm,
    requestPhiConfirmationIfNeeded,
    callAiWithAdrJsonRetry,
    resolvePhiConfirmation,
  };
}
