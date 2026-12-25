import type { LlmChatTurn, LlmConfig, ProviderKind, StructuredPhiTerm } from '../types/adr';

import { type LlmAttemptGate, type LlmAttemptInfo } from '../services/tauri/ai';
import { PROVIDER_GROUP_META } from '../utils/llmModels';
import { isCloudRecipientNeedingConfirmation } from '../utils/phiMask';
import type { PhiConfirmationRequest, PhiDecision } from './usePhiGate';

export interface PhiGateSeed {
  provider?: ProviderKind;
  /** The actual model the pre-send confirmation displayed and covered. */
  model?: string;
  decision: PhiDecision;
}

export interface PhiAttemptGateOptions {
  llmConfig: LlmConfig;
  requestPhiConfirmation: (opts: PhiConfirmationRequest) => Promise<PhiDecision>;
  actionLabel: string;
  /** 미리보기와 실제 전송이 같은 케이스 PHI 세션 토큰을 쓰도록 전달한다. */
  caseId?: string;
  patientNames: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  signal?: AbortSignal;
  /** 승인 하나로 보낼 전체 내용. 비우면 지금 보내려는 프롬프트를 보여 준다. */
  previewText?: string;
  /** The approval the caller already obtained before sendLlmChatSafe. */
  seed?: PhiGateSeed;
  initialExtraMaskTerms?: string[];
  initialImagesBase64?: string[];
  initialAllowCloudImages?: boolean;
}

function recipientLabel(provider: LlmAttemptInfo['provider'], model: string): string {
  if (provider === 'auto') return '자동 선택 AI';
  const company = PROVIDER_GROUP_META[provider]?.company ?? provider;
  return `${company} · ${model || '기본 모델'}`;
}

/** 전송 확인 화면에 보여 줄 내용. */
export function phiPreviewText(request: { messages?: LlmChatTurn[]; userPrompt: string; systemPrompt: string }): string {
  return [
    ...(request.messages || []).map((turn) => `${turn.role === 'user' ? '사용자' : 'AI'}: ${turn.content}`),
    request.userPrompt,
    request.systemPrompt,
  ].filter(Boolean).join('\n\n');
}

function approvalKey(provider: ProviderKind, model: string): string {
  return `${provider}\u0000${model}`;
}

function mergeTerms(...groups: Array<string[] | undefined>): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const group of groups) {
    for (const term of group ?? []) {
      if (!term || seen.has(term)) continue;
      seen.add(term);
      merged.push(term);
    }
  }
  return merged;
}

/**
 * Builds the per-request attempt gate used by sendLlmChatSafe.
 *
 * - The provider approved by the caller before the send is reused without a second prompt.
 * - A new external provider (fallback or re-detected auto) is confirmed before its first call.
 * - Retries against an already approved provider reuse the approval.
 * - Cancelling any prompt stops the bridge from trying further providers.
 */
export function createPhiAttemptGate(options: PhiAttemptGateOptions): LlmAttemptGate {
  const approvals = new Map<string, PhiDecision>();
  let extraMaskTerms = mergeTerms(
    options.initialExtraMaskTerms,
    options.seed?.decision.extraMaskTerms,
  );
  const seedImages = options.seed?.decision.imagesBase64 ?? [];
  let imagesBase64 = [...(options.initialImagesBase64?.length ? options.initialImagesBase64 : seedImages)];
  let allowCloudImages = Boolean(
    options.initialAllowCloudImages ?? options.seed?.decision.allowCloudImages,
  );
  // True once a confirmation returned redacted images for this request. Later
  // approvals must not replace them with an older recipient's image snapshot.
  let imagesApprovedInThisRequest = false;
  let cancelled = false;
  // Serialize concurrent chunk calls so fallback confirmation dialogs never overlap
  // and the second call reuses the first call's approval or cancellation.
  // Start immediately when uncontended so synchronous confirmation UI callers stay immediate.
  let gateChain: Promise<void> | null = null;
  if (options.seed?.provider) {
    approvals.set(
      approvalKey(options.seed.provider, options.seed.model ?? ''),
      options.seed.decision,
    );
  }

  const runAttempt = async (attempt: Parameters<LlmAttemptGate>[0]): ReturnType<LlmAttemptGate> => {
    if (cancelled || options.signal?.aborted) return { proceed: false };
    const needsConfirmation = isCloudRecipientNeedingConfirmation(
      options.llmConfig,
      attempt.provider,
      attempt.model,
      attempt.imagesBase64.length > 0,
    );
    if (!needsConfirmation) {
      return {
        proceed: true,
        extraMaskTerms,
        imagesBase64,
        allowCloudImages,
      };
    }

    const exactKey = attempt.provider === 'auto'
      ? ''
      : approvalKey(attempt.provider, attempt.model);
    const emptyModelKey = attempt.provider === 'auto'
      ? ''
      : approvalKey(attempt.provider, '');
    const cached = attempt.provider === 'auto'
      ? undefined
      : approvals.get(exactKey)
        // A pre-send confirmation may have run before the provider resolved its
        // first actual model (for example, an empty configured model). That
        // approval covers the first resolved initial attempt only; it is
        // consumed here so a re-detected or fallback model must still be
        // confirmed even when the JSON format retry starts a new initial send.
        ?? (attempt.reason === 'initial'
          ? approvals.get(emptyModelKey)
          : undefined);
    if (cached) {
      if (attempt.provider !== 'auto' && attempt.model && !approvals.has(exactKey)) {
        approvals.set(exactKey, cached);
        if (exactKey !== emptyModelKey && approvals.get(emptyModelKey) === cached) {
          approvals.delete(emptyModelKey);
        }
      }
      // The approval authorizes this recipient. Current masking state belongs to
      // the request, so returning to an earlier recipient must not undo terms or
      // redactions the user added for another recipient in the meantime.
      extraMaskTerms = mergeTerms(extraMaskTerms, cached.extraMaskTerms);
      if (!imagesApprovedInThisRequest && cached.imagesBase64?.length) {
        imagesBase64 = [...cached.imagesBase64];
      }
      allowCloudImages = allowCloudImages || Boolean(cached.allowCloudImages);
      return {
        proceed: true,
        extraMaskTerms,
        imagesBase64,
        allowCloudImages,
      };
    }

    if (options.signal?.aborted) return { proceed: false };

    const decision = await options.requestPhiConfirmation({
      caseId: options.caseId,
      actionLabel: options.actionLabel,
      previewText: options.previewText || phiPreviewText(attempt),
      patientNames: options.patientNames,
      imagesBase64,
      structuredMaskTerms: options.structuredMaskTerms,
      initialExtraTerms: extraMaskTerms,
      providerLabel: recipientLabel(attempt.provider, attempt.model),
      signal: options.signal,
      // The caller already resolved the actual recipient. Do not re-check the
      // configured provider, which can still say local after a fallback.
      force: true,
    });
    if (!decision.proceed) {
      cancelled = true;
      return { proceed: false };
    }

    extraMaskTerms = mergeTerms(extraMaskTerms, decision.extraMaskTerms);
    if (decision.imagesBase64?.length) {
      imagesBase64 = [...decision.imagesBase64];
      imagesApprovedInThisRequest = true;
    }
    allowCloudImages = Boolean(decision.allowCloudImages ?? allowCloudImages);
    const approval: PhiDecision = {
      proceed: true,
      extraMaskTerms: [...extraMaskTerms],
      imagesBase64: [...imagesBase64],
      allowCloudImages,
    };
    if (attempt.provider !== 'auto') {
      approvals.set(approvalKey(attempt.provider, attempt.model), approval);
    }
    return approval;
  };

  return (attempt) => {
    const previous = gateChain;
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    gateChain = current;
    const done = () => {
      if (gateChain === current) gateChain = null;
      release();
    };
    const next = previous ? previous.then(() => runAttempt(attempt)) : runAttempt(attempt);
    return next.finally(done);
  };
}
