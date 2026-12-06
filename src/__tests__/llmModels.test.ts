import { describe, expect, test } from 'vitest';
import type { LlmConfig, ProviderStatus } from '../types/adr';
import { getVisibleModelsForProvider, PROVIDER_GROUP_META } from '../utils/llmModels';

const provider: ProviderStatus = { id: 'codexCli', label: 'Codex', category: 'subscription_cli', detail: '', available: true, models: ['gpt-6.2-sol', 'gpt-7-future'] };
const config: LlmConfig = { provider: 'codexCli', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true };

describe('자동 모델 표시', () => {
  test('이전 빈 선택에서 새로 발견한 모델을 자동 표시한다', () => {
    expect(getVisibleModelsForProvider(provider, { ...config, visibleModels: { codexCli: [] } })).toEqual(provider.models);
  });
  test('이전 설정에서 일부 모델을 선택했어도 새로 발견된 모델을 표시한다', () => {
    expect(getVisibleModelsForProvider(provider, { ...config, visibleModels: { codexCli: ['gpt-6.2-sol'] } })).toEqual(provider.models);
  });
  test('사용자가 명시적으로 전체 해제한 경우는 유지한다', () => {
    expect(getVisibleModelsForProvider(provider, { ...config, visibleModels: { codexCli: [] }, visibleModelModes: { codexCli: 'manual' } })).toEqual([]);
  });
  test('자동 모드에는 추후 추가된 모델도 표시한다', () => {
    expect(getVisibleModelsForProvider(provider, { ...config, visibleModels: { codexCli: ['gpt-6.2-sol'] }, visibleModelModes: { codexCli: 'auto' } })).toEqual(provider.models);
  });
  test('Antigravity CLI도 기본 자동 모델 표시와 메타데이터를 지원한다', () => {
    const agyProvider: ProviderStatus = {
      id: 'antigravityCli',
      label: 'Google Antigravity 구독 CLI (agy)',
      category: 'subscription_cli',
      detail: '연결됨 (2개 모델)',
      available: true,
      models: ['gemini-4-hydrogen-medium', 'gemini-4-neon-high'],
    };
    expect(PROVIDER_GROUP_META.antigravityCli).toEqual({ company: 'Antigravity', badge: '구독' });
    expect(getVisibleModelsForProvider(agyProvider, { ...config, provider: 'antigravityCli', visibleModels: { antigravityCli: [] } })).toEqual(agyProvider.models);
  });
});
