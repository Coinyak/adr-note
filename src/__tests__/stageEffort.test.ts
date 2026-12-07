import { describe, expect, test } from 'vitest';
import {
  effectiveAntigravityModel,
  resolveWorkBannerConfig,
  stageReasoningEffort,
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
});
