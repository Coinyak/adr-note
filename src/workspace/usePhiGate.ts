import { useEffect, useRef, useState } from 'react';

import { sendLlmChatSafe, type LlmAttemptInfo } from '../services/tauri/ai';
import type { LlmChatTurn, LlmConfig, ProviderStatus, StructuredPhiTerm } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { PROVIDER_GROUP_META } from '../utils/llmModels';
import {
  isCloudPhiConfirmNeeded,
  isCloudRecipientNeedingConfirmation,
  resolvePhiApprovalRecipient,
} from '../utils/phiMask';
import { resolveEffectiveProviderConfig } from '../utils/stageEffort';
import { createPhiAttemptGate, phiPreviewText } from './phiGate';

export interface PhiDecision {
  proceed: boolean;
  extraMaskTerms: string[];
  imagesBase64?: string[];
  allowCloudImages?: boolean;
}

export interface PendingPhiConfirm {
  requestId?: number;
  caseId?: string;
  actionLabel: string;
  providerLabel: string;
  text: string;
  patientNames: string[];
  imagesBase64?: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  initialExtraTerms?: string[];
}

export interface PhiConfirmationRequest {
  caseId?: string;
  actionLabel: string;
  previewText: string;
  patientNames: string[];
  imagesBase64?: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  /** Terms already approved in this request; shown as editable chips. */
  initialExtraTerms?: string[];
  /** Actual recipient label, e.g. "OpenAI · gpt-6.2-sol". */
  providerLabel?: string;
  /** The attempt gate already resolved an external recipient; skip the config-level pre-check. */
  force?: boolean;
  signal?: AbortSignal;
}

export interface SendChatRequestOptions {
  actionLabel?: string;
  systemPrompt: string;
  userPrompt: string;
  messages?: LlmChatTurn[];
  patientNames: string[];
  imagesBase64?: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  caseId?: string;
  proofread?: boolean;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  /** 실제 전송 시도(제공자·모델·강도)를 배너에 반영한다. */
  onAttempt?: (attempt: LlmAttemptInfo) => void;
  /** 단계별 추론 강도. 비우면 사용자가 설정한 값을 그대로 쓴다. */
  reasoningEffort?: LlmConfig['reasoningEffort'];
  /** 스트리밍 중 검토 요지 서두 문구 삽입 의도를 호출부가 명시한다. */
  injectStreamReviewBrief: boolean;
  /** 폴백 프로바이더로 전환될 때 다시 동기화할 사용자 추론 강도 힌트. */
  effortHint?: string;
}

export type AdrJsonRetryOptions = SendChatRequestOptions;

interface PreparedChatSend {
  actionLabel: string;
  requestConfig: LlmConfig;
  systemPrompt: string;
  userPrompt: string;
  messages?: LlmChatTurn[];
  patientNames: string[];
  extraMaskTerms: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  imagesBase64: string[];
  allowCloudImages: boolean;
  caseId?: string;
  authorizeAttempt: ReturnType<typeof createPhiAttemptGate>;
  /** 이 요청에서 이미 허용했거나 확인이 필요 없는 수신처만 통과시킨다. 새 확인 창은 띄우지 않는다. */
  authorizeApprovedOnly: ReturnType<typeof createPhiAttemptGate>;
  proofread?: boolean;
  injectStreamReviewBrief: boolean;
  effortHint?: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  onAttempt?: (attempt: LlmAttemptInfo) => void;
}

export type LiveChatResult = Awaited<ReturnType<typeof sendLlmChatSafe>>;
export type ParsedAdrUpdate = ReturnType<typeof parseAdrUpdateResponse>;

export interface AdrJsonRetryResult {
  live: LiveChatResult;
  parsed: ParsedAdrUpdate | null;
  /** 같은 승인으로 이어 보낼 때 쓴다. */
  session?: PreparedChatSession;
}

export interface PreparedChatSessionSendOptions {
  systemPrompt: string;
  userPrompt: string;
  reasoningEffort?: LlmConfig['reasoningEffort'];
  injectStreamReviewBrief: boolean;
  effortHint?: string;
  /** 새 전송 확인이 필요한 수신처로는 보내지 않는다. */
  approvedOnly?: boolean;
}

/** 한 번의 PHI 전송 승인과 동일한 시도 게이트를 여러 단계 호출에서 재사용한다. */
export interface PreparedChatSession {
  send: (stage: PreparedChatSessionSendOptions) => Promise<LiveChatResult>;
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
    // The attempt gate passes the actual resolved recipient. Re-checking the
    // configured provider here would auto-approve a local -> external fallback.
    if (!opts.force && !isCloudPhiConfirmNeeded(llmConfig, providerStatuses, hasImages)) {
      return Promise.resolve({ proceed: true, extraMaskTerms: [] });
    }
    if (opts.signal?.aborted) {
      return Promise.resolve({ proceed: false, extraMaskTerms: [] });
    }
    if (pendingPhiResolveRef.current) {
      pendingPhiResolveRef.current({ proceed: false, extraMaskTerms: [] });
      pendingPhiResolveRef.current = null;
    }
    const effective = llmConfig.provider === 'auto'
      ? resolveEffectiveProviderConfig(llmConfig, providerStatuses, hasImages)
      : llmConfig;
    const effectiveModel = effective.model?.trim()
      || (llmConfig.visibleModels?.[effective.provider] ?? []).map((model) => model.trim()).find(Boolean)
      || '';
    const providerLabel = opts.providerLabel
      ?? (effective.provider === 'auto'
        ? '자동 선택 AI'
        : `${PROVIDER_GROUP_META[effective.provider]?.company ?? effective.provider} · ${effectiveModel || '기본 모델'}`);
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
        caseId: opts.caseId,
        actionLabel: opts.actionLabel,
        providerLabel,
        text: opts.previewText,
        patientNames: opts.patientNames,
        imagesBase64: opts.imagesBase64,
        structuredMaskTerms: opts.structuredMaskTerms,
        initialExtraTerms: opts.initialExtraTerms,
      });
    });
  };

  /**
   * Resolves the actual recipient and completes the pre-send PHI approval once.
   * The JSON retry reuses the same attempt gate, so a same-recipient retry does
   * not ask for approval a second time.
   */
  const buildPreparedChatSend = (
    opts: SendChatRequestOptions,
    preSendNeedsConfirmation: boolean,
    phiDecision: PhiDecision,
  ): PreparedChatSend | null => {
    const actionLabel = opts.actionLabel || '보고서 AI 요청';
    let finalImages = opts.imagesBase64 || [];
    if (!phiDecision.proceed || opts.signal?.aborted) return null;
    const extraMaskTerms = phiDecision.extraMaskTerms;
    if (phiDecision.imagesBase64) finalImages = phiDecision.imagesBase64;
    const allowCloudImages = Boolean(phiDecision.allowCloudImages);
    const requestConfig = opts.reasoningEffort
      ? { ...llmConfig, reasoningEffort: opts.reasoningEffort }
      : llmConfig;
    const approvedRecipient = preSendNeedsConfirmation
      ? resolvePhiApprovalRecipient(llmConfig, providerStatuses, finalImages.length > 0)
      : { provider: undefined, model: '' };
    const gate = createPhiAttemptGate({
      llmConfig,
      requestPhiConfirmation: requestPhiConfirmationIfNeeded,
      actionLabel,
      caseId: opts.caseId,
      patientNames: opts.patientNames,
      structuredMaskTerms: opts.structuredMaskTerms,
      signal: opts.signal,
      previewText: phiPreviewText(opts),
      seed: approvedRecipient.provider
        ? { provider: approvedRecipient.provider, model: approvedRecipient.model, decision: phiDecision }
        : undefined,
      initialExtraMaskTerms: extraMaskTerms,
      initialImagesBase64: finalImages,
      initialAllowCloudImages: allowCloudImages,
    });
    const approved = new Set<string>();
    const recipientKey = (attempt: { provider: string; model: string }) => `${attempt.provider}\u0000${attempt.model}`;
    const authorizeAttempt: typeof gate = async (attempt) => {
      const authorization = await gate(attempt);
      if (authorization.proceed) approved.add(recipientKey(attempt));
      return authorization;
    };
    return {
      actionLabel,
      requestConfig,
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
      messages: opts.messages,
      patientNames: opts.patientNames,
      extraMaskTerms,
      structuredMaskTerms: opts.structuredMaskTerms,
      imagesBase64: finalImages,
      allowCloudImages,
      caseId: opts.caseId,
      authorizeAttempt,
      authorizeApprovedOnly: (attempt) => approved.has(recipientKey(attempt)) || !isCloudRecipientNeedingConfirmation(
        llmConfig, attempt.provider, attempt.model, attempt.imagesBase64.length > 0,
      ) ? authorizeAttempt(attempt) : Promise.resolve({ proceed: false }),
      proofread: opts.proofread,
      injectStreamReviewBrief: opts.injectStreamReviewBrief,
      effortHint: opts.effortHint,
      signal: opts.signal,
      onProgress: opts.onProgress,
      onAttempt: opts.onAttempt,
    };
  };

  const prepareChatSend = (
    opts: SendChatRequestOptions,
  ): PreparedChatSend | null | Promise<PreparedChatSend | null> => {
    // auto가 아직 확정되지 않았거나 로컬·확인 OFF 요청은 여기서 기다리지 않는다.
    // 실제 수신처가 외부로 정해지면 sendLlmChatSafe의 attempt gate가 확인한다.
    const preSendNeedsConfirmation = isCloudPhiConfirmNeeded(
      llmConfig,
      providerStatuses,
      (opts.imagesBase64?.length ?? 0) > 0,
    );
    if (!preSendNeedsConfirmation) {
      return buildPreparedChatSend(opts, false, { proceed: true, extraMaskTerms: [] });
    }
    return requestPhiConfirmationIfNeeded({
      caseId: opts.caseId,
      actionLabel: opts.actionLabel || '보고서 AI 요청',
      previewText: phiPreviewText(opts),
      patientNames: opts.patientNames,
      imagesBase64: opts.imagesBase64,
      structuredMaskTerms: opts.structuredMaskTerms,
      signal: opts.signal,
    }).then((decision) => buildPreparedChatSend(opts, true, decision));
  };

  const dispatchChatSend = (prepared: PreparedChatSend, systemPrompt: string) => {
    return sendLlmChatSafe({
      config: prepared.requestConfig,
      systemPrompt,
      userPrompt: prepared.userPrompt,
      messages: prepared.messages,
      patientNames: prepared.patientNames,
      extraMaskTerms: prepared.extraMaskTerms,
      structuredMaskTerms: prepared.structuredMaskTerms,
      imagesBase64: prepared.imagesBase64,
      allowCloudImages: prepared.allowCloudImages,
      caseId: prepared.caseId,
      authorizeAttempt: prepared.authorizeAttempt,
      proofread: prepared.proofread,
      injectStreamReviewBrief: prepared.injectStreamReviewBrief,
      effortHint: prepared.effortHint,
      signal: prepared.signal,
      onProgress: prepared.onProgress,
      onAttempt: prepared.onAttempt,
    });
  };

  const sessionOf = (prepared: PreparedChatSend): PreparedChatSession => {
    return {
      send: (stage) => sendLlmChatSafe({
        config: stage.reasoningEffort
          ? { ...prepared.requestConfig, reasoningEffort: stage.reasoningEffort }
          : prepared.requestConfig,
        systemPrompt: stage.systemPrompt,
        userPrompt: stage.userPrompt,
        messages: prepared.messages,
        patientNames: prepared.patientNames,
        extraMaskTerms: prepared.extraMaskTerms,
        structuredMaskTerms: prepared.structuredMaskTerms,
        imagesBase64: prepared.imagesBase64,
        allowCloudImages: prepared.allowCloudImages,
        caseId: prepared.caseId,
        authorizeAttempt: stage.approvedOnly ? prepared.authorizeApprovedOnly : prepared.authorizeAttempt,
        proofread: prepared.proofread,
        injectStreamReviewBrief: stage.injectStreamReviewBrief,
        effortHint: stage.effortHint ?? prepared.effortHint,
        signal: prepared.signal,
        onProgress: prepared.onProgress,
        onAttempt: prepared.onAttempt,
      }),
    };
  };

  const sendChatRequest = async (opts: SendChatRequestOptions): Promise<LiveChatResult | null> => {
    const pending = prepareChatSend(opts);
    const prepared = pending instanceof Promise ? await pending : pending;
    if (!prepared) return null;
    return dispatchChatSend(prepared, opts.systemPrompt);
  };

  /**
   * 다중 단계(청크 Map·Step A/B/C·수리·폴백) 요청을 하나의 PHI 승인·시도 게이트로 묶는다.
   * 다른 외부 프로바이더로 전환될 때만 기존 게이트가 다시 확인한다.
   */
  const prepareChatSession = async (
    opts: SendChatRequestOptions,
  ): Promise<PreparedChatSession | null> => {
    const pending = prepareChatSend(opts);
    const prepared = pending instanceof Promise ? await pending : pending;
    if (!prepared) return null;
    return sessionOf(prepared);
  };

  const callAiWithAdrJsonRetry = async (opts: AdrJsonRetryOptions): Promise<AdrJsonRetryResult> => {
    const pending = prepareChatSend(opts);
    const prepared = pending instanceof Promise ? await pending : pending;
    if (!prepared) {
      return {
        live: {
          ok: false as const,
          offlinePreview: false as const,
          ...(!opts.signal?.aborted ? { phiCancelled: true } : {}),
          error: '사용자가 외부 전송을 취소했습니다.',
        },
        parsed: null,
      };
    }
    const session = sessionOf(prepared);
    const first = await dispatchChatSend(prepared, opts.systemPrompt);
    if (!first.ok || opts.signal?.aborted) return { live: first, parsed: null, session };
    const p1 = parseAdrUpdateResponse(first.data.reply);
    if (p1.ok) return { live: first, parsed: p1, session };

    opts.onProgress?.('보고서 응답 형식을 다시 요청하는 중');
    const retry = await dispatchChatSend(
      prepared,
      `${opts.systemPrompt}\n\n[형식 재요청]\n직전 응답에 올바른 \`\`\`adr-update JSON 블록이 누락되었거나 파싱에 실패했습니다. 반드시 유효한 JSON만 \`\`\`adr-update 코드블록으로 포함하세요.`,
    );
    if (!retry.ok && 'phiCancelled' in retry && retry.phiCancelled) return { live: retry, parsed: null };
    if (opts.signal?.aborted) return { live: retry, parsed: null };
    if (retry.ok) {
      const p2 = parseAdrUpdateResponse(retry.data.reply);
      return { live: retry, parsed: p2, session };
    }
    return { live: first, parsed: p1, session };
  };

  /** Resolves the pending confirmation, as the PhiConfirmModal approve/reject callbacks do. */
  const resolvePhiConfirmation = (decision: PhiDecision) => {
    pendingPhiResolveRef.current?.(decision);
  };

  return {
    pendingPhiConfirm,
    requestPhiConfirmationIfNeeded,
    prepareChatSession,
    callAiWithAdrJsonRetry,
    sendChatRequest,
    resolvePhiConfirmation,
  };
}
