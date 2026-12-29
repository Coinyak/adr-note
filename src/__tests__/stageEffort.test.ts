import { describe, expect, test } from 'vitest';
import requestRsSource from '../../src-tauri/src/llm/request/providers.rs?raw';
import {
  ANTHROPIC_EFFORT_MODEL_PREFIXES,
  API_DEFAULT_MODELS,
  effectiveAntigravityModel,
  effectiveGeminiEffort,
  filterSelectableProviderModels,
  GEMINI_THINKING_MODEL_PREFIXES,
  isLegacyGemini3ProModel,
  OPENAI_EFFORT_MODEL_PREFIXES,
  resolveAttemptBanner,
  resolveEffectiveProviderConfig,
  resolveWorkBannerConfig,
  stageReasoningEffort,
  supportsNativeReasoningEffort,
} from '../utils/stageEffort';
import type { LlmConfig, ProviderStatus } from '../types/adr';

const BASE_LLM: LlmConfig = {
  provider: 'antigravityCli',
  model: 'gemini-4-hydrogen-high',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

describe('supportsNativeReasoningEffort', () => {
  const withProvider = (provider: LlmConfig['provider'], model = ''): LlmConfig => ({
    ...BASE_LLM,
    provider,
    model,
  });

  test('treats providers with a native effort/thinking parameter as native', () => {
    for (const provider of ['codexCli', 'claudeCli', 'antigravityCli', 'ollamaLocal', 'ollamaCloud'] as const) {
      expect(supportsNativeReasoningEffort(withProvider(provider))).toBe(true);
    }
  });

  test('checks model families for API providers before suppressing the text hint', () => {
    expect(supportsNativeReasoningEffort(withProvider('openAiApi', 'gpt-5.2'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('openAiApi', 'gpt-6.2-sol'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('openAiApi', 'gpt-4o'))).toBe(false);
    expect(supportsNativeReasoningEffort(withProvider('customOpenAi', 'gpt-4o'))).toBe(false);
    expect(supportsNativeReasoningEffort(withProvider('customOpenAi', 'gpt-5'))).toBe(true);
    // OpenRouter 모델 ID는 공급자 접두사가 붙어 Rust의 접두사 판정과 일치하지 않는다.
    expect(supportsNativeReasoningEffort(withProvider('openRouterApi', 'openai/gpt-5'))).toBe(false);
    expect(supportsNativeReasoningEffort(withProvider('anthropicApi', 'claude-opus-4-5'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('anthropicApi', 'claude-sonnet-5'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('anthropicApi', 'claude-sonnet-4-5-20250929'))).toBe(false);
    expect(supportsNativeReasoningEffort(withProvider('geminiApi', 'gemini-3-pro'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('geminiApi', 'gemini-2.5-flash'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('geminiApi', 'gemini-2.0-flash'))).toBe(false);
    // 모델이 비어 있으면 Rust 기본 모델(gpt-6.2-sol, gemini-2.5-flash)이 네이티브 신호를 받는다.
    expect(supportsNativeReasoningEffort(withProvider('openAiApi'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('geminiApi'))).toBe(true);
    expect(supportsNativeReasoningEffort(withProvider('anthropicApi'))).toBe(false);
  });

  test('uses configured/visible models or Rust defaults, not discovery statuses', () => {
    expect(supportsNativeReasoningEffort(withProvider('auto'))).toBe(false);
    expect(supportsNativeReasoningEffort(withProvider('geminiCli', 'gemini-3-flash'))).toBe(false);

    // Rust `preferred_visible_model`은 visible_models만 보고 실제 요청 모델을 정한다.
    expect(supportsNativeReasoningEffort({
      ...BASE_LLM,
      provider: 'anthropicApi',
      model: '',
      visibleModels: { anthropicApi: ['claude-sonnet-5'] },
    })).toBe(true);
    expect(supportsNativeReasoningEffort({
      ...BASE_LLM,
      provider: 'anthropicApi',
      model: '',
      visibleModels: { anthropicApi: ['claude-sonnet-4-5-20250929'] },
    })).toBe(false);
    // visible_models가 비면 Rust는 effort를 모르는 기본 Sonnet 4를 쓴다.
    expect(supportsNativeReasoningEffort({
      ...BASE_LLM,
      provider: 'anthropicApi',
      model: '',
      visibleModels: {},
    })).toBe(false);
  });
});

describe('stageReasoningEffort', () => {
  test('uses fast defaults for writing and proofreading, and a deeper default for review', () => {
    expect(stageReasoningEffort('auto', 'write')).toBe('low');
    expect(stageReasoningEffort('auto', 'edit')).toBe('low');
    expect(stageReasoningEffort('auto', 'review')).toBe('medium');
    expect(stageReasoningEffort(undefined, 'review')).toBe('medium');
  });

  test('honours an explicit user choice in every stage', () => {
    expect(stageReasoningEffort('high', 'write')).toBe('high');
    expect(stageReasoningEffort('low', 'review')).toBe('low');
  });

  test('rewrites an Antigravity tier suffix only when confirmed in availableModels', () => {
    const allTiers = [
      'gemini-4-hydrogen-low',
      'gemini-4-hydrogen-medium',
      'gemini-4-hydrogen-high',
      'gemini-4-hydrogen-xhigh',
    ];
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'low', allTiers)).toBe('gemini-4-hydrogen-low');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-xhigh', 'low', allTiers)).toBe('gemini-4-hydrogen-low');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-max', 'medium', allTiers)).toBe('gemini-4-hydrogen-medium');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-low', 'medium', allTiers)).toBe('gemini-4-hydrogen-medium');
    expect(effectiveAntigravityModel('gemini-4-hydrogen', 'medium', allTiers)).toBe('gemini-4-hydrogen');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'auto', allTiers)).toBe('gemini-4-hydrogen-high');
    // 빈 목록이면 미확인 모델 호출을 막기 위해 원본 모델을 유지한다.
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'low', [])).toBe('gemini-4-hydrogen-high');
  });

  test('keeps the original Antigravity model and actual effort when the requested tier is missing', () => {
    const available = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'];
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'medium', available)).toBe('gemini-4-hydrogen-high');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'medium', ['gemini-4-hydrogen-medium'])).toBe('gemini-4-hydrogen-medium');

    const statuses: ProviderStatus[] = [{
      id: 'antigravityCli',
      label: 'Antigravity',
      category: 'subscription',
      installed: true,
      available: true,
      detail: 'ok',
      models: ['gemini-4-hydrogen-high'],
    }];
    expect(resolveWorkBannerConfig({
      llmConfig: BASE_LLM,
      providerStatuses: statuses,
      stage: 'write',
    })).toEqual({
      model: 'gemini-4-hydrogen-high',
      effort: 'high',
    });

    expect(resolveWorkBannerConfig({
      llmConfig: BASE_LLM,
      providerStatuses: [{ ...statuses[0], models: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'] }],
      stage: 'write',
    })).toEqual({
      model: 'gemini-4-hydrogen-low',
      effort: 'low',
    });
  });

  test('resolves auto provider from available statuses and falls back to API default models including ollamaCloud', () => {
    const availableStatus = (id: ProviderStatus['id'], models: string[] = []): ProviderStatus => ({
      id,
      label: id,
      category: id.endsWith('Cli') ? 'subscription' : id.startsWith('ollama') ? 'local' : 'api',
      installed: true,
      available: true,
      detail: 'ok',
      models,
    });

    const autoConfig: LlmConfig = { ...BASE_LLM, provider: 'auto', model: '', reasoningEffort: 'high' };
    expect(resolveEffectiveProviderConfig(autoConfig, [availableStatus('claudeCli')])).toMatchObject({
      provider: 'claudeCli',
    });
    expect(supportsNativeReasoningEffort(autoConfig, [availableStatus('claudeCli')])).toBe(true);
    expect(supportsNativeReasoningEffort(autoConfig, [availableStatus('geminiCli')])).toBe(false);

    expect(API_DEFAULT_MODELS.ollamaCloud).toBe('gemma4:31b');
    expect(resolveWorkBannerConfig({
      llmConfig: { ...BASE_LLM, provider: 'ollamaCloud', model: '', reasoningEffort: 'medium' },
      providerStatuses: [],
      stage: 'review',
    })).toEqual({
      model: 'gemma4:31b',
      effort: 'medium',
    });
    expect(resolveWorkBannerConfig({
      llmConfig: autoConfig,
      providerStatuses: [availableStatus('ollamaCloud')],
      stage: 'review',
    })).toEqual({
      model: 'gemma4:31b',
      effort: 'high',
    });

    // 이미지 첨부 시 배너도 이미지 미지원 CLI(claudeCli)를 건너뛰고 실제 전송될 제공자 모델을 표시한다.
    expect(resolveWorkBannerConfig({
      llmConfig: { ...BASE_LLM, provider: 'auto', model: '', reasoningEffort: 'low' },
      providerStatuses: [
        availableStatus('claudeCli', ['claude-sonnet-4']),
        availableStatus('geminiApi', ['gemini-2.5-flash']),
      ],
      stage: 'write',
      hasImages: true,
    })).toEqual({
      model: 'gemini-2.5-flash',
      effort: 'low',
    });

    // visibleModels.antigravityCli가 비어 있지 않으면 감지 목록보다 우선해 허용 티어만 고른다.
    expect(resolveWorkBannerConfig({
      llmConfig: {
        ...BASE_LLM,
        provider: 'auto',
        model: '',
        reasoningEffort: 'low',
        visibleModels: { antigravityCli: ['gemini-4-hydrogen-medium'] },
      },
      providerStatuses: [
        availableStatus('antigravityCli', ['gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low']),
      ],
      stage: 'write',
    })).toEqual({
      model: 'gemini-4-hydrogen-medium',
      effort: 'medium',
    });
    // Ollama 임베딩 전용 모델은 기본 선택에서 건너뛰고, 이미지 첨부 시 비전 모델이 없으면 ollamaLocal을 선택하지 않는다.
    expect(resolveEffectiveProviderConfig(
      { ...BASE_LLM, provider: 'auto', model: '' },
      [availableStatus('ollamaLocal', ['nomic-embed-text:latest', 'qwen2.5:14b'])],
      false,
    )).toMatchObject({ provider: 'ollamaLocal', model: 'qwen2.5:14b' });

    expect(resolveEffectiveProviderConfig(
      { ...BASE_LLM, provider: 'auto', model: '' },
      [
        availableStatus('ollamaLocal', ['qwen2.5:14b', 'qwen3-vl:235b-cloud']),
        availableStatus('geminiApi', ['gemini-2.5-flash']),
      ],
      true,
    )).toMatchObject({ provider: 'geminiApi', model: 'gemini-2.5-flash' });

    expect(resolveEffectiveProviderConfig(
      { ...BASE_LLM, provider: 'auto', model: '' },
      [
        availableStatus('ollamaLocal', ['qwen2.5:14b', 'qwen2.5vl:7b']),
        availableStatus('geminiApi', ['gemini-2.5-flash']),
      ],
      true,
    )).toMatchObject({ provider: 'ollamaLocal', model: 'qwen2.5vl:7b' });

    expect(filterSelectableProviderModels('ollamaCloud', [
      'clef:27b',
      'clef-2:35b-a3b',
      'nomic-embed-text:latest',
      'gemma4:31b',
      'qwen3:32b-cloud',
      'nimble:9b',
      'my-model:decision',
    ])).toEqual(['gemma4:31b', 'qwen3:32b-cloud', 'nimble:9b', 'my-model:decision']);

    expect(resolveEffectiveProviderConfig(
      { ...BASE_LLM, provider: 'auto', model: 'old-api-model' },
      [
        availableStatus('ollamaCloud', ['clef:27b', 'clef-2:35b-a3b']),
        availableStatus('openAiApi', ['gpt-6.2-sol']),
      ],
      false,
    )).toMatchObject({ provider: 'openAiApi', model: 'gpt-6.2-sol' });

    expect(resolveWorkBannerConfig({
      llmConfig: {
        ...BASE_LLM,
        provider: 'ollamaCloud',
        model: '',
        visibleModels: { ollamaCloud: ['clef:27b', 'qwen3:32b'] },
        reasoningEffort: 'medium',
      },
      providerStatuses: [],
      stage: 'review',
    })).toEqual({ model: 'qwen3:32b', effort: 'medium' });
  });

  test('keeps TS effort model prefixes synchronized with Rust request.rs', () => {
    const anthropicBlock = requestRsSource.match(/const ANTHROPIC_EFFORT_MODELS:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/)?.[1] ?? '';
    const rustAnthropic = Array.from(anthropicBlock.matchAll(/"([^"]+)"/g), (m) => m[1]);
    expect(rustAnthropic).toEqual([...ANTHROPIC_EFFORT_MODEL_PREFIXES]);

    const openAiBlock = requestRsSource.match(/const OPENAI_EFFORT_MODELS:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/)?.[1] ?? '';
    const rustOpenAi = Array.from(openAiBlock.matchAll(/"([^"]+)"/g), (m) => m[1]);
    expect(rustOpenAi).toEqual([...OPENAI_EFFORT_MODEL_PREFIXES]);

    const geminiSection = requestRsSource.match(/fn gemini_thinking_config[\s\S]*?\n\}/)?.[0] ?? '';
    const rustGemini = ['gemini-2.5', 'gemini-3', 'gemini-4', 'gemini-5'].filter((p) =>
      geminiSection.includes(`starts_with("${p}")`),
    );
    expect(rustGemini).toEqual([...GEMINI_THINKING_MODEL_PREFIXES]);
  });
});

describe('Gemini effort display', () => {
  test('maps only legacy Gemini 3 Pro medium to high and leaves 3.1 Pro alone', () => {
    expect(isLegacyGemini3ProModel('gemini-3-pro')).toBe(true);
    expect(isLegacyGemini3ProModel('gemini-3-pro-preview')).toBe(true);
    expect(isLegacyGemini3ProModel('gemini-3.1-pro')).toBe(false);
    expect(isLegacyGemini3ProModel('gemini-3.1-pro-preview')).toBe(false);

    expect(effectiveGeminiEffort('gemini-3-pro', 'medium')).toBe('high');
    expect(effectiveGeminiEffort('gemini-3-pro-preview', 'medium')).toBe('high');
    expect(effectiveGeminiEffort('gemini-3.1-pro', 'medium')).toBe('medium');
    expect(effectiveGeminiEffort('gemini-3-pro', 'low')).toBe('low');
    expect(effectiveGeminiEffort('gemini-3-pro', 'high')).toBe('high');
  });

  test('shows the actual Gemini model and mapped effort in the work banner', () => {
    const legacy = { ...BASE_LLM, provider: 'geminiApi' as const, model: 'gemini-3-pro', reasoningEffort: 'medium' as const };
    expect(resolveWorkBannerConfig({ llmConfig: legacy, providerStatuses: [], stage: 'review' })).toEqual({
      model: 'gemini-3-pro',
      effort: 'high',
    });
    expect(resolveWorkBannerConfig({
      llmConfig: { ...legacy, model: 'gemini-3.1-pro' },
      providerStatuses: [],
      stage: 'review',
    })).toEqual({
      model: 'gemini-3.1-pro',
      effort: 'medium',
    });
    expect(resolveWorkBannerConfig({
      llmConfig: { ...legacy, model: 'gemini-3-pro-preview' },
      providerStatuses: [],
      stage: 'review',
    })).toEqual({
      model: 'gemini-3-pro-preview',
      effort: 'high',
    });
    // auto가 끝까지 확정되지 않으면 모델을 단정하지 않는다.
    expect(resolveWorkBannerConfig({
      llmConfig: { ...BASE_LLM, provider: 'auto', model: '', reasoningEffort: 'medium' },
      providerStatuses: [],
      stage: 'review',
    })).toEqual({ model: '선택 중', effort: '' });
  });

  test('empty model uses the same visible model and effort for start and attempt banners', () => {
    const llmConfig: LlmConfig = {
      provider: 'geminiApi',
      model: '',
      ollamaLocalUrl: 'http://127.0.0.1:11434',
      ollamaCloudUrl: 'https://ollama.com',
      customBaseUrl: '',
      maskPhiForCloud: true,
      confirmPhiBeforeSend: false,
      enabledProviders: [],
      visibleModels: { geminiApi: ['gemini-3-pro-preview'] },
      reasoningEffort: 'auto',
    };
    const start = resolveWorkBannerConfig({
      llmConfig,
      providerStatuses: [],
      stage: 'review',
    });
    const attempt = resolveAttemptBanner({
      provider: 'geminiApi',
      model: 'gemini-3-pro-preview',
      reasoningEffort: 'medium',
    });
    expect(start).toEqual({ model: 'gemini-3-pro-preview', effort: 'high' });
    expect(attempt).toEqual(start);
  });

  test('resolveAttemptBanner mirrors the actual provider switch for the banner', () => {
    expect(resolveAttemptBanner({
      provider: 'geminiApi',
      model: 'gemini-3-pro',
      reasoningEffort: 'medium',
    })).toEqual({ model: 'gemini-3-pro', effort: 'high' });
    expect(resolveAttemptBanner({
      provider: 'geminiApi',
      model: 'gemini-3.1-pro',
      reasoningEffort: 'medium',
    })).toEqual({ model: 'gemini-3.1-pro', effort: 'medium' });
    expect(resolveAttemptBanner({
      provider: 'openAiApi',
      model: 'gpt-6.2-sol',
      reasoningEffort: 'low',
    })).toEqual({ model: 'gpt-6.2-sol', effort: 'low' });
    expect(resolveAttemptBanner({
      provider: 'antigravityCli',
      model: 'gemini-4-hydrogen-high',
      reasoningEffort: 'low',
      visibleAntigravityModels: ['gemini-4-hydrogen-low'],
    })).toEqual({ model: 'gemini-4-hydrogen-low', effort: 'low' });
  });
});
