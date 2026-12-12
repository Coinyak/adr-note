import type { LlmConfig, ProviderKind, StructuredPhiTerm } from '../types/adr';
import type {
  LlmAttemptAuthorization,
  LlmAttemptGate,
  LlmAttemptInfo,
} from '../services/tauriBridge';
import { PROVIDER_GROUP_META } from '../utils/llmModels';
import { isCloudRecipientNeedingConfirmation } from '../utils/phiMask';
import type { PhiConfirmationRequest, PhiDecision } from './usePhiGate';

export interface PhiGateSeed {
  provider?: ProviderKind;
  decision: PhiDecision;
}

export interface PhiAttemptGateOptions {
  llmConfig: LlmConfig;
  requestPhiConfirmation: (opts: PhiConfirmationRequest) => Promise<PhiDecision>;
  actionLabel: string;
  patientNames: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  signal?: AbortSignal;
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

function accepted(decision: PhiDecision, fallback: {
  extraMaskTerms: string[];
  imagesBase64?: string[];
  allowCloudImages?: boolean;
}): LlmAttemptAuthorization {
  return {
    proceed: true,
    extraMaskTerms: decision.extraMaskTerms,
    imagesBase64: decision.imagesBase64 ?? fallback.imagesBase64,
    allowCloudImages: Boolean(decision.allowCloudImages ?? fallback.allowCloudImages),
  };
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
  const approvals = new Map<ProviderKind, PhiDecision>();
  let extraMaskTerms = options.initialExtraMaskTerms ?? options.seed?.decision.extraMaskTerms ?? [];
  let imagesBase64 = options.initialImagesBase64 ?? options.seed?.decision.imagesBase64 ?? [];
  let allowCloudImages = Boolean(
    options.initialAllowCloudImages ?? options.seed?.decision.allowCloudImages,
  );
  if (options.seed?.provider) {
    approvals.set(options.seed.provider, options.seed.decision);
  }

  return async (attempt) => {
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

    const cached = attempt.provider === 'auto' ? undefined : approvals.get(attempt.provider);
    if (cached) {
      extraMaskTerms = cached.extraMaskTerms;
      imagesBase64 = cached.imagesBase64 ?? imagesBase64;
      allowCloudImages = Boolean(cached.allowCloudImages ?? allowCloudImages);
      return accepted(cached, { extraMaskTerms, imagesBase64, allowCloudImages });
    }

    if (options.signal?.aborted) return { proceed: false };

    const decision = await options.requestPhiConfirmation({
      actionLabel: options.actionLabel,
      previewText: `${attempt.userPrompt}\n\n${attempt.systemPrompt}`,
      patientNames: options.patientNames,
      imagesBase64,
      structuredMaskTerms: options.structuredMaskTerms,
      initialExtraTerms: extraMaskTerms,
      providerLabel: recipientLabel(attempt.provider, attempt.model),
      signal: options.signal,
    });
    if (!decision.proceed) return { proceed: false };

    if (attempt.provider !== 'auto') approvals.set(attempt.provider, decision);
    extraMaskTerms = decision.extraMaskTerms ?? extraMaskTerms;
    imagesBase64 = decision.imagesBase64 ?? imagesBase64;
    allowCloudImages = Boolean(decision.allowCloudImages);
    return accepted(decision, { extraMaskTerms, imagesBase64, allowCloudImages });
  };
}
