import React from 'react';
import type { LlmConfig, ProviderKind, ProviderStatus, ReasoningEffort } from '../../../types/adr';
import {
  getAllCandidateModelsForProvider,
  getCustomModelsForProvider,
  getUnavailableSavedModels,
  getVisibleModelsForProvider,
  PROVIDER_GROUP_META,
} from '../../../utils/llmModels';
import { isImeComposing } from './settingsUtils';
import type { AiConnectionState } from './useAiConnectionState';

interface AiSettingsPanelProps {
  state: AiConnectionState;
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  providerStatuses: ProviderStatus[];
  onRefreshProviders: (overrideCfg?: LlmConfig) => Promise<void>;
  onOpenPhiPreview?: () => void;
  onToast: (message: string) => void;
}

const DEFAULT_FALLBACK_ORDER = [
  'ollamaLocal',
  'ollamaCloud',
  'openAiApi',
  'codexCli',
  'anthropicApi',
  'claudeCli',
  'antigravityCli',
  'geminiApi',
  'geminiCli',
  'openRouterApi',
  'customOpenAi',
] as const;

export const AiSettingsPanel: React.FC<AiSettingsPanelProps> = ({
  state,
  llmConfig,
  setLlmConfig,
  providerStatuses,
  onRefreshProviders,
  onOpenPhiPreview,
  onToast,
}) => {
  const { connectedProviders, selectableProviders } = state;
  const selectedProviderStatus = providerStatuses.find((p) => p.id === llmConfig.provider);
  const activeProviderModels = Array.from(
    new Set(
      selectedProviderStatus
        ? getVisibleModelsForProvider(selectedProviderStatus, llmConfig)
        : connectedProviders.flatMap((p) => getVisibleModelsForProvider(p, llmConfig)),
    ),
  );
  const availableForFallback = providerStatuses.filter((provider) => provider.available);
  const savedOrder = llmConfig.fallbackOrder || [...DEFAULT_FALLBACK_ORDER];
  const orderedFallback = [...availableForFallback].sort((a, b) => {
    const left = savedOrder.indexOf(a.id);
    const right = savedOrder.indexOf(b.id);
    return (left < 0 ? 999 : left) - (right < 0 ? 999 : right);
  });

  const apiKeyFields = [
    {
      providerId: 'openAiApi' as const,
      secretName: 'openai_api_key',
      ariaLabel: 'OpenAI API 키',
      placeholder: 'OpenAI API Key (sk-...)',
      value: state.openAiKey,
      setValue: state.setOpenAiKey,
      savedToast: 'OpenAI 키 저장 완료',
      removedToast: 'OpenAI 연결 해제',
    },
    {
      providerId: 'anthropicApi' as const,
      secretName: 'anthropic_api_key',
      ariaLabel: 'Anthropic API 키',
      placeholder: 'Anthropic API Key (sk-ant-...)',
      value: state.anthropicKey,
      setValue: state.setAnthropicKey,
      savedToast: 'Anthropic 키 저장 완료',
      removedToast: 'Anthropic 연결 해제',
    },
    {
      providerId: 'geminiApi' as const,
      secretName: 'gemini_api_key',
      ariaLabel: 'Google Gemini API 키',
      placeholder: 'Google Gemini API Key',
      value: state.geminiKey,
      setValue: state.setGeminiKey,
      savedToast: 'Gemini 키 저장 완료',
      removedToast: 'Gemini 연결 해제',
    },
    {
      providerId: 'openRouterApi' as const,
      secretName: 'openrouter_api_key',
      ariaLabel: 'OpenRouter API 키',
      placeholder: 'OpenRouter API Key',
      value: state.openRouterKey,
      setValue: state.setOpenRouterKey,
      savedToast: 'OpenRouter 키 저장 완료',
      removedToast: 'OpenRouter 연결 해제',
    },
  ];

  const keyStorageBanner = providerStatuses.find((p) => p.detail.startsWith('API 키 보관'));
  const localOllamaStatus = providerStatuses.find((p) => p.id === 'ollamaLocal');
  const isLocalOllamaOn = Boolean(localOllamaStatus?.available);
  const canLocalOllama = Boolean(localOllamaStatus?.installed) || isLocalOllamaOn;

  return (
    <>
      <div className="card" style={{ background: 'var(--accent-soft)' }}>
        <div className="card-head" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 8 }}>
          <strong>개인정보 보호 · 추론 강도</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label className="cfg-opt">
              <input
                type="checkbox"
                checked={llmConfig.maskPhiForCloud}
                onChange={(e) => setLlmConfig({ ...llmConfig, maskPhiForCloud: e.target.checked })}
              />
              <span>클라우드 전송 시 성명·등록번호 자동 마스킹</span>
            </label>
            {onOpenPhiPreview && (
              <button
                type="button"
                className="btn-xs"
                onClick={onOpenPhiPreview}
              >
                현재 보고서 마스킹 미리보기
              </button>
            )}
            <select
              aria-label="기본 추론 강도"
              className="policy-select"
              value={llmConfig.reasoningEffort || 'auto'}
              onChange={(e) => setLlmConfig({ ...llmConfig, reasoningEffort: e.target.value as ReasoningEffort })}
            >
              <option value="auto">추론 강도: 자동 (쓰기·첨삭 낮음, 리뷰 보통)</option>
              <option value="low">추론 강도: 낮음 (가장 빠름)</option>
              <option value="medium">추론 강도: 보통</option>
              <option value="high">추론 강도: 높음 (가장 느림)</option>
            </select>
          </div>
        </div>
        <p style={{ margin: '0 0 6px', fontSize: 11, color: 'var(--ink-soft)' }}>
          Gemini·Antigravity 모델은 추론 강도가 높을수록 첫 응답까지 오래 걸립니다. 쓰기·첨삭은 자동(낮음)을,
          인과성·문헌 검토는 보통 이상을 권장합니다.
        </p>
        <div style={{ marginBottom: 6 }}>
          <label className="cfg-opt" style={{ opacity: llmConfig.maskPhiForCloud ? 1 : 0.55 }}>
            <input
              type="checkbox"
              disabled={!llmConfig.maskPhiForCloud}
              checked={Boolean(llmConfig.maskPhiForCloud && llmConfig.confirmPhiBeforeSend)}
              onChange={(e) => setLlmConfig({ ...llmConfig, confirmPhiBeforeSend: e.target.checked })}
            />
            <span>외부 AI 전송 전 마스킹 대상 확인창 표시</span>
          </label>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
          환자·보고자 성명, 주민·외국인등록번호, 병록번호 변형, 생년월일, 연락처, 이메일을 외부 전송 전 로컬에서 가명 처리합니다. API 키는 작업 폴더와 분리해 보관됩니다.
        </div>
      </div>

      {orderedFallback.length > 0 && (
        <div className="card">
          <div className="card-head"><strong>자동 전환 순서</strong></div>
          {orderedFallback.map((provider, index) => (
            <div key={provider.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ flex: 1 }}>{provider.label}</span>
              <button
                type="button"
                className="btn-xs"
                aria-label={`${provider.label} 순서 올리기`}
                disabled={index === 0}
                onClick={() => {
                  const ids = Array.from(new Set([...savedOrder, ...orderedFallback.map((item) => item.id)]));
                  const a = ids.indexOf(orderedFallback[index - 1].id);
                  const b = ids.indexOf(provider.id);
                  [ids[a], ids[b]] = [ids[b], ids[a]];
                  setLlmConfig({ ...llmConfig, fallbackOrder: ids });
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="btn-xs"
                aria-label={`${provider.label} 순서 내리기`}
                disabled={index === orderedFallback.length - 1}
                onClick={() => {
                  const ids = Array.from(new Set([...savedOrder, ...orderedFallback.map((item) => item.id)]));
                  const a = ids.indexOf(provider.id);
                  const b = ids.indexOf(orderedFallback[index + 1].id);
                  [ids[a], ids[b]] = [ids[b], ids[a]];
                  setLlmConfig({ ...llmConfig, fallbackOrder: ids });
                }}
              >
                ↓
              </button>
            </div>
          ))}
        </div>
      )}

      {keyStorageBanner && (
        <div role="alert" className="card" style={{ color: 'var(--ink)' }}>
          {keyStorageBanner.detail}
        </div>
      )}

      <div className="two-col">
        <div className="card">
          <div className="card-head">
            <strong>1) 구독 CLI 연결 (선택)</strong>
            <button
              type="button"
              className="btn-xs"
              disabled={state.refreshingProviders}
              onClick={() => { void state.refreshProvidersWithState(); }}
            >
              {state.refreshingProviders ? '점검 중…' : '상태 재점검'}
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {providerStatuses
              .filter((p) => p.category === 'subscription_cli')
              .map((p) => {
                const canConnect = Boolean(p.installed) || p.available;
                const isBusy = Boolean(state.busyProviderIds[p.id]);
                const installUrl = p.id === 'claudeCli'
                  ? 'https://code.claude.com/docs/en/setup'
                  : p.id === 'antigravityCli'
                    ? 'https://antigravity.google/docs/getting-started'
                    : 'https://geminicli.com/docs/get-started/installation/';
                const winInstallCmd = 'irm https://antigravity.google/cli/install.ps1 | iex';
                return (
                  <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ flex: '1 1 200px' }}>
                      <b>{p.label}</b><br />
                      <span style={{ color: 'var(--ink-muted)', fontSize: 10.5 }}>{p.detail}</span>
                    </span>
                    {p.id === 'codexCli' && (
                      <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        {p.authenticated ? (
                          <span>ChatGPT 로그인됨 ✓</span>
                        ) : (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={state.codexLoginBusy}
                            onClick={() => { void state.connectCodex(); }}
                          >
                            {state.codexLoginBusy ? '로그인 준비 중…' : 'ChatGPT 로그인'}
                          </button>
                        )}
                        {!p.installed && <span>첫 로그인 시 공식 구성요소를 다운로드합니다.</span>}
                      </span>
                    )}
                    {!p.installed && p.id === 'antigravityCli' && (
                      <button
                        type="button"
                        className="btn-xs"
                        title={`PowerShell: ${winInstallCmd}`}
                        onClick={() => {
                          void navigator.clipboard?.writeText(winInstallCmd).then(
                            () => onToast('Antigravity CLI 설치 명령을 복사했습니다.'),
                            () => onToast('클립보드 복사에 실패했습니다.'),
                          );
                        }}
                      >
                        설치 명령 복사
                      </button>
                    )}
                    {!p.installed && p.id !== 'codexCli' && (
                      <a className="btn-xs" href={installUrl} target="_blank" rel="noopener noreferrer">설치 안내 ↗</a>
                    )}
                    <button
                      type="button"
                      className={`btn-xs ${p.available ? '' : 'primary'}`}
                      disabled={!canConnect || isBusy}
                      onClick={() => { void state.toggleEnabledProvider(p.id, !p.available); }}
                    >
                      {isBusy
                        ? (p.available ? '해제 중…' : '연결 중…')
                        : (p.available ? (p.id === 'codexCli' ? '앱 연결 해제' : '연결 해제') : '연결')}
                    </button>
                  </div>
                );
              })}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <strong>2) Ollama 로컬 · Ollama Cloud</strong>
            <button
              type="button"
              className={`btn-xs ${isLocalOllamaOn ? '' : 'primary'}`}
              disabled={!canLocalOllama}
              aria-label="Ollama 로컬 연결 토글"
              onClick={() => { void state.toggleEnabledProvider('ollamaLocal', !isLocalOllamaOn); }}
            >
              {isLocalOllamaOn ? '로컬 해제' : '로컬 연결'}
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                Ollama 로컬 URL ({localOllamaStatus?.detail || '127.0.0.1:11434'})
              </div>
              <input
                className="field-inp"
                value={llmConfig.ollamaLocalUrl}
                onChange={(e) => setLlmConfig({ ...llmConfig, ollamaLocalUrl: e.target.value })}
              />
            </div>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3 }}>Ollama Cloud 구독 API 키 (ollama.com/api)</div>
              <div className="key-row">
                <input
                  aria-label="Ollama Cloud API 키"
                  type="password"
                  className="field-inp"
                  placeholder="OLLAMA_API_KEY 입력"
                  value={state.ollamaCloudKey}
                  onChange={(e) => state.setOllamaCloudKey(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={() =>
                    void state.saveKeyWithToast(
                      'ollama_cloud_key',
                      state.ollamaCloudKey,
                      () => state.setOllamaCloudKey(''),
                      'Ollama Cloud API 키를 저장했습니다.',
                      () => state.toggleEnabledProvider('ollamaCloud', true),
                    )
                  }
                >
                  저장
                </button>
                {providerStatuses.find((p) => p.id === 'ollamaCloud')?.available && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() =>
                      void state.removeKeyWithToast(
                        'ollama_cloud_key',
                        'Ollama Cloud 연결을 해제했습니다.',
                        () => state.toggleEnabledProvider('ollamaCloud', false),
                      )
                    }
                  >
                    연결 해제
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <strong>3) 직접 API 키</strong>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              aria-label="기본 프로바이더 선택"
              className="policy-select"
              value={llmConfig.provider}
              onChange={(e) => setLlmConfig({ ...llmConfig, provider: e.target.value as ProviderKind, model: '' })}
            >
              <option value="auto">자동 선택</option>
              {selectableProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label.split('(')[0].trim()}
                  {p.available ? '' : ' (미연결)'}
                </option>
              ))}
            </select>
            <select
              aria-label="모델 선택"
              className="policy-select"
              value={activeProviderModels.includes(llmConfig.model) ? llmConfig.model : ''}
              onChange={(e) => setLlmConfig({ ...llmConfig, model: e.target.value })}
            >
              <option value="">기본 모델 (자동)</option>
              {activeProviderModels.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <input
              aria-label="모델명"
              className="field-inp"
              style={{ width: 165 }}
              placeholder="직접 입력 (선택)"
              value={llmConfig.model}
              onChange={(e) => setLlmConfig({ ...llmConfig, model: e.target.value })}
            />
          </div>
        </div>
        <div className="two-col">
          {apiKeyFields.map((field) => (
            <div key={field.providerId} className="key-row">
              <input
                aria-label={field.ariaLabel}
                type="password"
                className="field-inp"
                placeholder={field.placeholder}
                value={field.value}
                onChange={(e) => field.setValue(e.target.value)}
              />
              <button
                type="button"
                className="btn-xs primary"
                onClick={() =>
                  void state.saveKeyWithToast(
                    field.secretName,
                    field.value,
                    () => field.setValue(''),
                    field.savedToast,
                    () => onRefreshProviders(),
                  )
                }
              >
                저장
              </button>
              {providerStatuses.find((p) => p.id === field.providerId)?.available && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    void state.removeKeyWithToast(
                      field.secretName,
                      field.removedToast,
                      () => onRefreshProviders(),
                    )
                  }
                >
                  해제
                </button>
              )}
            </div>
          ))}
          <input
            className="field-inp"
            placeholder="사내/커스텀 Base URL (예: https://llm.hospital.local/v1)"
            value={llmConfig.customBaseUrl}
            onChange={(e) => setLlmConfig({ ...llmConfig, customBaseUrl: e.target.value })}
          />
          <div className="key-row">
            <input
              aria-label="사내 API 키"
              type="password"
              className="field-inp"
              placeholder="사내 API Key (선택)"
              value={state.customApiKey}
              onChange={(e) => state.setCustomApiKey(e.target.value)}
            />
            <button
              type="button"
              className="btn-xs"
              onClick={() =>
                void state.saveKeyWithToast(
                  'custom_api_key',
                  state.customApiKey,
                  () => state.setCustomApiKey(''),
                  '커스텀 키 저장 완료',
                  () => onRefreshProviders(),
                )
              }
            >
              저장
            </button>
            {providerStatuses.find((p) => p.id === 'customOpenAi')?.available && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void state.removeKeyWithToast('custom_api_key', '커스텀 키 연결 해제', () => onRefreshProviders())
                }
              >
                해제
              </button>
            )}
          </div>
        </div>
        <details style={{ marginTop: 10, fontSize: 11.5, color: 'var(--ink-soft)' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700, color: 'var(--accent)' }}>
            API 키 발급 · 입력 안내
          </summary>
          <ul style={{ marginTop: 6, paddingLeft: 18, lineHeight: 1.65 }}>
            <li><b>OpenAI</b>: platform.openai.com/api-keys → 새 키 생성 후 저장</li>
            <li><b>Anthropic Claude</b>: console.anthropic.com/settings/keys → 새 키 생성 후 저장</li>
            <li><b>Google Gemini</b>: aistudio.google.com/apikey → API 키 만들기 후 저장</li>
            <li><b>Ollama Cloud</b>: ollama.com/settings/keys → 키 발급 후 저장</li>
          </ul>
        </details>
      </div>

      <div className="card" data-testid="model-visibility-card">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <strong>4) 사용할 모델(LLM) 선택 (체크한 모델만 채팅창에 표시)</strong>
          {connectedProviders.some((p) => getAllCandidateModelsForProvider(p, llmConfig).length > 8) && (
            <input
              className="field-inp"
              style={{ width: 170, height: 26 }}
              placeholder="모델명 검색…"
              value={state.modelFilterQ}
              onChange={(e) => state.setModelFilterQ(e.target.value)}
            />
          )}
        </div>
        {connectedProviders.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            먼저 위에서 사용할 AI를 연결하세요.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {connectedProviders.map((p) => {
              const meta = PROVIDER_GROUP_META[p.id as Exclude<ProviderKind, 'auto'>];
              const allModels = getAllCandidateModelsForProvider(p, llmConfig);
              const selected = getVisibleModelsForProvider(p, llmConfig);
              const unavailableSet = new Set(getUnavailableSavedModels(p, llmConfig));
              const customSet = new Set(getCustomModelsForProvider(llmConfig, p.id));
              const filteredModels = state.modelFilterQ.trim()
                ? allModels.filter((m) => m.toLowerCase().includes(state.modelFilterQ.trim().toLowerCase()))
                : allModels;
              const draft = state.customModelDrafts[p.id] || '';
              return (
                <div key={p.id} className="model-filter-group">
                  <div className="model-filter-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong style={{ fontSize: 12 }}>{meta?.company ?? p.label}</strong>
                      {meta?.badge && <span className="llm-group-badge">{meta.badge}</span>}
                      <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>선택 {selected.length}개</span>
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {(p.id === 'codexCli' || p.id === 'antigravityCli') && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => setLlmConfig({
                            ...llmConfig,
                            visibleModelModes: { ...(llmConfig.visibleModelModes || {}), [p.id]: 'auto' },
                          })}
                        >
                          자동 선택
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => state.setProviderVisibleModels(p.id, Array.from(new Set([...(p.models || []), ...customSet])))}
                      >
                        전체 선택
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => state.setProviderVisibleModels(p.id, [])}
                      >
                        전체 해제
                      </button>
                    </div>
                  </div>
                  {allModels.length === 0 && (
                    <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      감지된 모델이 없습니다. 상단 ‘상태 재점검’을 누르거나 아래 입력칸에서 모델명을 직접 추가하세요.
                    </div>
                  )}
                  <div className="model-picker-list">
                    {filteredModels.map((m) => {
                      const savedChecked = (llmConfig.visibleModels?.[p.id] || []).includes(m);
                      const isCustom = customSet.has(m);
                      const checked = selected.includes(m) || savedChecked;
                      const isMissingOnServer = !isCustom && (unavailableSet.has(m) || (p.available && p.models.length > 0 && !p.models.includes(m)));
                      return (
                        <label key={m} className={`model-check-chip ${checked ? 'checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              // 서버에서 사라진 stale 모델만 남아 selected가 라이브 목록으로
                              // 폴백된 상태에서도 현재 체크된 기준(selected)에서 토글한다.
                              const currentVisible = selected;
                              const next = e.target.checked
                                ? [...currentVisible.filter((item) => !unavailableSet.has(item)), m]
                                : currentVisible.filter((x) => x !== m);
                              state.setProviderVisibleModels(p.id, next);
                            }}
                          />
                          <span>{m}{isCustom ? ' (직접 추가)' : isMissingOnServer ? ' (서버 미확인)' : ''}</span>
                        </label>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="field-inp"
                      style={{ height: 28, fontSize: 11.5 }}
                      placeholder="직접 모델명 추가"
                      value={draft}
                      onChange={(e) => state.setCustomModelDrafts({ ...state.customModelDrafts, [p.id]: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isImeComposing(e) && draft.trim()) {
                          e.preventDefault();
                          state.addProviderCustomModel(p.id, draft.trim());
                          state.setCustomModelDrafts({ ...state.customModelDrafts, [p.id]: '' });
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        if (!draft.trim()) return;
                        state.addProviderCustomModel(p.id, draft.trim());
                        state.setCustomModelDrafts({ ...state.customModelDrafts, [p.id]: '' });
                      }}
                    >
                      + 추가
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
};
