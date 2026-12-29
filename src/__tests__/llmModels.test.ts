import { describe, expect, test } from 'vitest';
import type { LlmConfig, ProviderStatus } from '../types/adr';
import {
  formatLlmSelectionHint,
  getAllCandidateModelsForProvider,
  getUnavailableSavedModels,
  getVisibleModelsForProvider,
  isSelectedModelDecisionOnly,
  PROVIDER_GROUP_META,
} from '../utils/llmModels';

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

  test('직접 추가한 커스텀 모델은 서버 목록에 없어도 선택 목록에 유지한다', () => {
    const ollama: ProviderStatus = {
      id: 'ollamaLocal', label: 'Ollama', category: 'local', detail: '연결됨',
      available: true, models: ['qwen3.5:4b'],
    };
    const withCustom: LlmConfig = {
      ...config,
      provider: 'ollamaLocal',
      visibleModels: { ollamaLocal: ['my-private-model', 'qwen3.5:4b'] },
      customModels: { ollamaLocal: ['my-private-model'] },
      visibleModelModes: { ollamaLocal: 'manual' },
    };
    expect(getVisibleModelsForProvider(ollama, withCustom)).toEqual(['my-private-model', 'qwen3.5:4b']);
    expect(getAllCandidateModelsForProvider(ollama, withCustom)).toContain('my-private-model');
    expect(getUnavailableSavedModels(ollama, withCustom)).not.toContain('my-private-model');
  });

  test('실제 사용 가능한 모델 목록에 없는 저장 모델(예: gemma4:12b)은 표시 목록에서 제외하고 404 오류를 식별한다', async () => {
    const mod = await import('../utils/llmModels');
    const ollama: ProviderStatus = {
      id: 'ollamaLocal',
      label: 'Ollama (로컬)',
      category: 'local',
      detail: '연결됨',
      available: true,
      models: ['qwen3.5:4b'],
    };
    expect(
      getVisibleModelsForProvider(ollama, {
        ...config,
        provider: 'ollamaLocal',
        visibleModels: { ollamaLocal: ['gemma4:12b', 'qwen3.5:4b'] },
      }),
    ).toEqual(['qwen3.5:4b']);

    // 저장된 모델이 전부 서버에 없으면 죽은 모델 대신 실제 모델 목록을 반환한다.
    expect(
      getVisibleModelsForProvider(ollama, {
        ...config,
        provider: 'ollamaLocal',
        visibleModels: { ollamaLocal: ['gemma4:12b'] },
      }),
    ).toEqual(['qwen3.5:4b']);

    const isUnavailable = (mod as Record<string, unknown>).isSelectedModelUnavailable as
      | ((p: ProviderStatus | undefined, model: string, customModels?: string[]) => boolean)
      | undefined;
    const isNotFound = (mod as Record<string, unknown>).isModelNotFoundError as
      | ((err?: string) => boolean)
      | undefined;
    expect(typeof isUnavailable).toBe('function');
    expect(typeof isNotFound).toBe('function');
    expect(isUnavailable!(ollama, 'gemma4:12b')).toBe(true);
    expect(isUnavailable!(ollama, 'qwen3.5:4b')).toBe(false);
    expect(isUnavailable!(ollama, 'my-private-model', ['my-private-model'])).toBe(false);
    expect(isNotFound!('Ollama 오류 (404): model "gemma4:12b" not found')).toBe(true);
    expect(isNotFound!('HTTP 404 Not Found from custom endpoint')).toBe(false);
    expect(isNotFound!('429 Too Many Requests')).toBe(false);
  });

  test('Ollama 의사결정 전용 모델(clef:27b 등)을 후보·표시·커스텀 목록에서 제외하고 안내를 제공한다', () => {
    const cloud: ProviderStatus = {
      id: 'ollamaCloud',
      label: 'Ollama Cloud',
      category: 'ollama',
      available: true,
      detail: '연결됨',
      models: ['clef:27b', 'nomic-embed-text:latest', 'gemma4:31b', 'qwen3:32b-cloud'],
    };
    const saved: LlmConfig = {
      ...config,
      provider: 'ollamaCloud',
      model: 'clef:27b',
      visibleModels: { ollamaCloud: ['clef:27b'] },
      customModels: { ollamaCloud: ['clef:27b', 'my-private-chat:7b'] },
      visibleModelModes: { ollamaCloud: 'manual' },
    };
    expect(getVisibleModelsForProvider(cloud, saved)).toEqual(['gemma4:31b', 'qwen3:32b-cloud']);
    expect(getAllCandidateModelsForProvider(cloud, saved)).toEqual(['gemma4:31b', 'qwen3:32b-cloud', 'my-private-chat:7b']);
    expect(isSelectedModelDecisionOnly('ollamaCloud', 'clef:27b')).toBe(true);
    expect(isSelectedModelDecisionOnly('ollamaLocal', 'clef:27b-cloud')).toBe(true);
    expect(isSelectedModelDecisionOnly('ollamaCloud', 'gemma4:31b')).toBe(false);
    expect(isSelectedModelDecisionOnly('openAiApi', 'clef:27b')).toBe(false);
    expect(formatLlmSelectionHint('Ollama 오류 (400): clef:27b is a decision model and only supports /v1/systemone')).toContain('의사결정 전용');
    expect(formatLlmSelectionHint('선택한 Ollama 모델(clef:27b)은 의사결정 전용(/v1/systemone) 모델이어서 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요. (400)')).toBe('');
    expect(formatLlmSelectionHint('Ollama 오류 (404): model "gemma4:12b" not found')).toContain('404');
  });
});
