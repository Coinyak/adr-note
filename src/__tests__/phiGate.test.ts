import { describe, expect, test, vi } from 'vitest';
import { type LlmAttemptInfo } from '../services/tauri/ai';
import type { LlmConfig } from '../types/adr';

import { createPhiAttemptGate } from '../workspace/phiGate';
import type { PhiConfirmationRequest, PhiDecision } from '../workspace/usePhiGate';

const config: LlmConfig = {
  provider: 'auto',
  model: '',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: true,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

function attempt(over: Partial<LlmAttemptInfo> = {}): LlmAttemptInfo {
  return {
    provider: 'openAiApi',
    model: 'gpt-6.2-sol',
    external: true,
    reason: 'initial',
    systemPrompt: '합성 시스템',
    userPrompt: '합성 요청',
    imagesBase64: [],
    reasoningEffort: 'medium',
    ...over,
  };
}

const approve = (over: Partial<PhiDecision> = {}): PhiDecision => ({
  proceed: true,
  extraMaskTerms: [],
  ...over,
});

describe('createPhiAttemptGate', () => {
  test('does not ask for a local Ollama weight model', async () => {
    const requestPhi = vi.fn(async () => approve());
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
    });

    const decision = await gate(attempt({
      provider: 'ollamaLocal',
      model: 'gemma4:e4b',
      external: false,
    }));

    expect(decision.proceed).toBe(true);
    expect(requestPhi).not.toHaveBeenCalled();
  });

  test('asks once for an external recipient and reuses the approval on retry', async () => {
    const requestPhi = vi.fn(async (opts: PhiConfirmationRequest) => {
      expect(opts.providerLabel).toBe('OpenAI · gpt-6.2-sol');
      return approve({ extraMaskTerms: ['합성병원'] });
    });
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: ['합성환자'],
    });

    await expect(gate(attempt())).resolves.toMatchObject({
      proceed: true,
      extraMaskTerms: ['합성병원'],
    });
    await expect(gate(attempt({ reason: 'retry' }))).resolves.toMatchObject({
      proceed: true,
      extraMaskTerms: ['합성병원'],
    });

    expect(requestPhi).toHaveBeenCalledTimes(1);
  });

  test('an empty-model pre-send approval covers the first resolved model but not a fallback model', async () => {
    const requestPhi = vi.fn(async () => approve());
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
      seed: {
        provider: 'openAiApi',
        model: '',
        decision: approve({ extraMaskTerms: ['합성어'] }),
      },
    });

    await expect(gate(attempt({ model: 'gpt-6.2-sol', reason: 'initial' })))
      .resolves.toMatchObject({ proceed: true, extraMaskTerms: ['합성어'] });
    expect(requestPhi).not.toHaveBeenCalled();

    await gate(attempt({ model: 'gpt-6.2-luna', reason: 'fallback' }));
    expect(requestPhi).toHaveBeenCalledTimes(1);
  });

  test('consumes an empty-model approval so a re-detected initial model asks again', async () => {
    const requestPhi = vi.fn(async () => approve());
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
      seed: {
        provider: 'openAiApi',
        model: '',
        decision: approve({ extraMaskTerms: ['합성어'] }),
      },
    });

    await expect(gate(attempt({ model: 'gpt-6.2-sol', reason: 'initial' })))
      .resolves.toMatchObject({ proceed: true, extraMaskTerms: ['합성어'] });
    expect(requestPhi).not.toHaveBeenCalled();

    await gate(attempt({ model: 'gpt-6.2-luna', reason: 'initial' }));
    expect(requestPhi).toHaveBeenCalledTimes(1);
  });

  test('asks again for another model of the same external provider', async () => {
    const requestPhi = vi.fn(async () => approve({ extraMaskTerms: ['합성어'] }));
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
      seed: {
        provider: 'openAiApi',
        model: 'gpt-6.2-sol',
        decision: approve({ extraMaskTerms: ['합성어'] }),
      },
    });

    await gate(attempt());
    expect(requestPhi).not.toHaveBeenCalled();

    await gate(attempt({ model: 'gpt-6.2-luna', reason: 'fallback' }));
    expect(requestPhi).toHaveBeenCalledTimes(1);
  });

  test('keeps the current masking state when returning to an approved recipient', async () => {
    const redacted = 'data:image/png;base64,redactedSynthetic';
    const seen: string[] = [];
    const requestPhi = vi.fn(async (opts: PhiConfirmationRequest) => {
      seen.push(opts.providerLabel ?? '');
      if ((opts.providerLabel ?? '').includes('Gemini')) {
        return approve({
          extraMaskTerms: ['합성병원', '합성부서'],
          imagesBase64: [redacted],
          allowCloudImages: true,
        });
      }
      return approve({ extraMaskTerms: ['합성병원'] });
    });
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
    });

    await gate(attempt());
    await gate(attempt({
      provider: 'geminiApi',
      model: 'gemini-2.5-flash',
      reason: 'fallback',
      imagesBase64: ['data:image/png;base64,originalSynthetic'],
    }));
    const back = await gate(attempt({ reason: 'retry' }));

    expect(seen).toHaveLength(2);
    expect(back).toMatchObject({
      proceed: true,
      extraMaskTerms: ['합성병원', '합성부서'],
      imagesBase64: [redacted],
      allowCloudImages: true,
    });
  });

  test('asks again when the fallback lands on another external provider', async () => {
    const requestPhi = vi.fn(async (opts: PhiConfirmationRequest) =>
      approve({ extraMaskTerms: [opts.providerLabel ?? ''] }));
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
    });

    await gate(attempt());
    const fallback = await gate(attempt({
      provider: 'geminiApi',
      model: 'gemini-2.5-flash',
      reason: 'fallback',
    }));

    expect(requestPhi).toHaveBeenCalledTimes(2);
    expect(fallback.proceed).toBe(true);
  });

  test('reuses the pre-send approval for the same provider without a second modal', async () => {
    const requestPhi = vi.fn(async () => approve());
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
      seed: {
        provider: 'openAiApi',
        model: 'gpt-6.2-sol',
        decision: approve({ extraMaskTerms: ['합성어'] }),
      },
    });

    const decision = await gate(attempt());

    expect(decision).toMatchObject({ proceed: true, extraMaskTerms: ['합성어'] });
    expect(requestPhi).not.toHaveBeenCalled();
  });

  test('keeps redacted images and approved terms when a different recipient is confirmed', async () => {
    const redacted = 'data:image/png;base64,redactedSynthetic';
    const requestPhi = vi.fn(async (opts: PhiConfirmationRequest) => {
      expect(opts.imagesBase64).toEqual([redacted]);
      expect(opts.initialExtraTerms).toEqual(['합성병원']);
      return approve({
        extraMaskTerms: ['합성병원', '합성부서'],
        imagesBase64: [redacted],
        allowCloudImages: true,
      });
    });
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
      seed: {
        provider: 'openAiApi',
        model: 'gpt-6.2-sol',
        decision: approve({
          extraMaskTerms: ['합성병원'],
          imagesBase64: [redacted],
          allowCloudImages: true,
        }),
      },
    });

    const decision = await gate(attempt({
      provider: 'geminiApi',
      model: 'gemini-2.5-flash',
      imagesBase64: [redacted],
      reason: 'fallback',
    }));

    expect(decision).toMatchObject({
      proceed: true,
      extraMaskTerms: ['합성병원', '합성부서'],
      imagesBase64: [redacted],
      allowCloudImages: true,
    });
    expect(requestPhi).toHaveBeenCalledTimes(1);
  });

  test('stops without prompting when the user cancels', async () => {
    const requestPhi = vi.fn(async () => ({ proceed: false, extraMaskTerms: [] }));
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
    });

    await expect(gate(attempt())).resolves.toEqual({ proceed: false });
  });

  test('defers unresolved auto to the actual recipient instead of prompting for "auto"', async () => {
    const requestPhi = vi.fn(async () => approve());
    const gate = createPhiAttemptGate({
      llmConfig: { ...config, confirmPhiBeforeSend: false },
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 요청',
      patientNames: [],
    });

    // confirmation off + text only: no modal
    await expect(gate(attempt())).resolves.toMatchObject({ proceed: true });
    expect(requestPhi).not.toHaveBeenCalled();

    // images still require confirmation even when the text confirmation is off
    await gate(attempt({ imagesBase64: ['data:image/png;base64,synthetic'] }));
    expect(requestPhi).toHaveBeenCalledTimes(1);
  });

  test('serializes concurrent fallback confirmations and shares approval', async () => {
    let resolvePrompt!: (value: { proceed: boolean; extraMaskTerms: string[] }) => void;
    const requestPhi = vi.fn(() => new Promise<{ proceed: boolean; extraMaskTerms: string[] }>((resolve) => {
      resolvePrompt = resolve;
    }));
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 병렬 요청',
      patientNames: [],
    });

    const p1 = gate(attempt({ provider: 'geminiApi', model: 'gemini-2.5-flash', reason: 'fallback' }));
    const p2 = gate(attempt({ provider: 'geminiApi', model: 'gemini-2.5-flash', reason: 'fallback' }));
    await Promise.resolve();
    expect(requestPhi).toHaveBeenCalledTimes(1);

    resolvePrompt(approve({ extraMaskTerms: ['합성어'] }));
    const [d1, d2] = await Promise.all([p1, p2]);
    expect(requestPhi).toHaveBeenCalledTimes(1);
    expect(d1).toMatchObject({ proceed: true, extraMaskTerms: ['합성어'] });
    expect(d2).toMatchObject({ proceed: true, extraMaskTerms: ['합성어'] });
  });

  test('propagates cancellation to queued concurrent calls without a second prompt', async () => {
    let resolvePrompt!: (value: { proceed: boolean; extraMaskTerms: string[] }) => void;
    const requestPhi = vi.fn(() => new Promise<{ proceed: boolean; extraMaskTerms: string[] }>((resolve) => {
      resolvePrompt = resolve;
    }));
    const gate = createPhiAttemptGate({
      llmConfig: config,
      requestPhiConfirmation: requestPhi,
      actionLabel: '합성 병렬 취소',
      patientNames: [],
    });

    const p1 = gate(attempt({ provider: 'geminiApi', model: 'gemini-2.5-flash', reason: 'fallback' }));
    const p2 = gate(attempt({ provider: 'geminiApi', model: 'gemini-2.5-flash', reason: 'fallback' }));
    await Promise.resolve();
    resolvePrompt({ proceed: false, extraMaskTerms: [] });

    const [d1, d2] = await Promise.all([p1, p2]);
    expect(requestPhi).toHaveBeenCalledTimes(1);
    expect(d1).toEqual({ proceed: false });
    expect(d2).toEqual({ proceed: false });
  });
});
