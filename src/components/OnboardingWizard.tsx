import React, { useState } from 'react';
import { QUICK_RULE_CHIPS } from '../constants/kaers';
import { saveSecretSafe } from '../services/tauriBridge';
import type {
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderKind,
  ProviderStatus,
  ReportConfig,
} from '../types/adr';

interface OnboardingWizardProps {
  onClose: () => void;
  onFinish: () => void;
  onSkipAll: () => void;
  onSwitchToDetailed?: () => void;
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  providerStatuses: ProviderStatus[];
  onRefreshProviders: () => Promise<void>;
  policy: PolicyMode;
  onChangePolicy: (p: PolicyMode) => void;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  pathBCases: PathBCase[];
  setPathBCases: (next: PathBCase[]) => void;
  onToast: (msg: string) => void;
}

const STEP_KICKERS = [
  'AI 연결',
  'API 키 가이드',
  '인과성 기준',
  '보고서 문체',
  '평가 도구',
  '개인정보 보호',
  '자유 규칙',
];

const API_GUIDES: Array<{
  id: 'openAiApi' | 'anthropicApi' | 'geminiApi' | 'ollamaCloud' | 'cli';
  tabLabel: string;
  secretKey?: string;
  placeholder?: string;
  url?: string;
  title: string;
  steps: string[];
}> = [
  {
    id: 'openAiApi',
    tabLabel: 'OpenAI',
    secretKey: 'openai_api_key',
    placeholder: 'OpenAI API Key 입력 (sk-proj-...)',
    url: 'https://platform.openai.com/api-keys',
    title: 'OpenAI API 키 발급 및 입력',
    steps: [
      'platform.openai.com/api-keys 로그인 후 [+ Create new secret key]를 누릅니다.',
      '생성된 키(sk-로 시작)를 복사해 아래 칸에 붙여넣습니다.',
      '[안전 저장]을 누르면 로컬 보안 설정 폴더(소유자 전용 권한)에 안전하게 저장됩니다.',
    ],
  },
  {
    id: 'anthropicApi',
    tabLabel: 'Claude',
    secretKey: 'anthropic_api_key',
    placeholder: 'Anthropic API Key 입력 (sk-ant-...)',
    url: 'https://console.anthropic.com/settings/keys',
    title: 'Anthropic Claude API 키 발급 및 입력',
    steps: [
      'console.anthropic.com/settings/keys 에서 [+ Create Key]를 클릭합니다.',
      '발급된 키(sk-ant-로 시작)를 복사해 아래에 붙여넣습니다.',
      '[안전 저장]을 누르면 로컬 보안 설정 폴더에 안전하게 보관됩니다.',
    ],
  },
  {
    id: 'geminiApi',
    tabLabel: 'Gemini',
    secretKey: 'gemini_api_key',
    placeholder: 'Google Gemini API Key 입력 (AIza...)',
    url: 'https://aistudio.google.com/apikey',
    title: 'Google Gemini API 키 발급 및 입력',
    steps: [
      'aistudio.google.com/apikey 에서 [API 키 만들기]를 클릭합니다.',
      '생성된 키(AIza로 시작)를 복사해 아래에 붙여넣습니다.',
      '[안전 저장]을 누르면 바로 연결됩니다.',
    ],
  },
  {
    id: 'ollamaCloud',
    tabLabel: 'Ollama Cloud',
    secretKey: 'ollama_cloud_key',
    placeholder: 'OLLAMA_API_KEY 입력 (클라우드 구독용)',
    url: 'https://ollama.com/settings/keys',
    title: 'Ollama 로컬(무키) & Ollama Cloud 구독 연결',
    steps: [
      '로컬 Ollama(127.0.0.1:11434)는 API 키 없이 오프라인으로 바로 동작합니다.',
      'Ollama Cloud 구독 시 ollama.com/settings/keys 에서 발급받은 키를 아래에 저장합니다.',
      '클라우드 전송 시 환자 성명·등록번호는 자동으로 가명 처리됩니다.',
    ],
  },
  {
    id: 'cli',
    tabLabel: '구독 CLI 안내',
    title: '기존 ChatGPT · Claude · Gemini 구독 그대로 연결하기',
    steps: [
      '이 PC에 codex, claude, gemini CLI가 로그인돼 있다면 API 키 입력 없이 자동 연동됩니다.',
      '1단계에서 [자동 연동]을 선택하면 사용 가능한 도구를 자동으로 사용합니다.',
    ],
  },
];

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  onClose,
  onFinish,
  onSkipAll,
  onSwitchToDetailed,
  llmConfig,
  setLlmConfig,
  providerStatuses,
  onRefreshProviders,
  policy,
  onChangePolicy,
  reportConfig,
  setReportConfig,
  pathBCases,
  setPathBCases,
  onToast,
}) => {
  const [tab, setTab] = useState<'quiz' | 'pathB'>('quiz');
  const readyProviders = providerStatuses.filter((p) => p.available);
  const [showSummary, setShowSummary] = useState(() => readyProviders.length > 0);
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<'next' | 'prev'>('next');
  const [guideTab, setGuideTab] = useState<(typeof API_GUIDES)[number]['id']>('openAiApi');
  const [keyDraft, setKeyDraft] = useState('');
  const [ruleInput, setRuleInput] = useState('');

  const [pbTitle, setPbTitle] = useState('');
  const [pbEmr, setPbEmr] = useState('');
  const [pbDetail, setPbDetail] = useState('');
  const [pbEval, setPbEval] = useState('');

  const goStep = (next: number) => {
    setDir(next >= step ? 'next' : 'prev');
    setStep(Math.max(0, Math.min(STEP_KICKERS.length - 1, next)));
  };

  const activeGuide = API_GUIDES.find((g) => g.id === guideTab) || API_GUIDES[0];
  const guideModels = providerStatuses.find((p) => p.id === activeGuide.id)?.models || [];

  const selectAiMode = (provider: ProviderKind, nextGuide?: (typeof API_GUIDES)[number]['id']) => {
    const enabled = llmConfig.enabledProviders || [];
    const nextEnabled =
      provider === 'ollamaLocal'
        ? Array.from(new Set([...enabled, 'ollamaLocal']))
        : enabled;
    setLlmConfig({ ...llmConfig, provider, enabledProviders: nextEnabled });
    if (nextGuide) setGuideTab(nextGuide);
    onToast('AI 연결 방식을 선택했습니다.');
  };

  const addQuickRule = (txt: string) => {
    const clean = txt.trim();
    if (!clean) return;
    if (reportConfig.customRules.some((r) => r.text === clean)) return;
    setReportConfig({
      ...reportConfig,
      customRules: [{ id: `cr_${Date.now()}`, text: clean, enabled: true }, ...reportConfig.customRules],
    });
    setRuleInput('');
    onToast('자유 규칙에 추가했습니다.');
  };

  return (
    <div className="onb-shell" id="modalQuiz" data-testid="onboarding-wizard">
      <div className="onb-top">
        {showSummary ? (
        <div className="onb-deck-body" data-testid="connected-summary-view">
          <div className="onb-card-stage">
            <div className="onb-kicker">연결된 설정 요약</div>
            <h2 className="onb-card-title">AI · 보고서 설정이 준비되어 있습니다</h2>
            <p className="onb-card-desc">
              현재 연결된 AI와 보고서 기준 요약입니다. 필요 시 마법사를 다시 실행하거나 자세한 설정으로 이동할 수 있습니다.
            </p>
            <div className="card" style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>연결된 AI</div>
              {readyProviders.length > 0 ? (
                readyProviders.map((p) => (
                  <div key={p.id} style={{ fontSize: 12, marginBottom: 4 }}>
                    • <b>{p.label}</b> ({p.models.length > 0 ? p.models.slice(0, 3).join(', ') : p.detail})
                  </div>
                ))
              ) : (
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>연결된 AI 없음</div>
              )}
              <div style={{ fontSize: 12, marginTop: 8, color: 'var(--ink-soft)' }}>
                인과성 기준: <b>{policy === 'clinical' ? '임상 실무형 (WHO-UMC)' : policy === 'strict' ? '규제 감사형' : '교육·연구형'}</b> · 문체: <b>{reportConfig.ending === 'polite' ? '존댓말' : '함/임체'}</b>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn-xs" onClick={() => setShowSummary(false)}>
                다시 연결 (마법사)
              </button>
              {onSwitchToDetailed && (
                <button type="button" className="btn-xs primary" onClick={onSwitchToDetailed}>
                  자세한 설정
                </button>
              )}
              <button type="button" className="btn-xs" onClick={onClose}>
                닫기
              </button>
            </div>
          </div>
        </div>
      ) : tab === 'quiz' ? (
          <div className="onb-dots" role="tablist" aria-label="초기 세팅 단계">
            {STEP_KICKERS.map((lbl, idx) => (
              <button
                key={lbl}
                type="button"
                aria-label={lbl}
                className={`onb-dot ${step === idx ? 'active' : idx < step ? 'done' : ''}`}
                onClick={() => goStep(idx)}
              />
            ))}
          </div>
        ) : (
          <button type="button" className="btn-ghost-sm" onClick={() => setTab('quiz')}>
            ← 카드 퀴즈로 돌아가기
          </button>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {onSwitchToDetailed && (
            <button type="button" className="btn-xs" onClick={onSwitchToDetailed}>
              자세한 설정
            </button>
          )}
          <button type="button" className="util-link-btn" onClick={onSkipAll}>
            건너뛰기
          </button>
          <button type="button" className="icon-xs" aria-label="초기 세팅 닫기" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      {showSummary ? (
        <div className="onb-deck-body" data-testid="connected-summary-view">
          <div className="onb-card-stage">
            <div className="onb-kicker">연결된 설정 요약</div>
            <h2 className="onb-card-title">AI · 보고서 설정이 준비되어 있습니다</h2>
            <p className="onb-card-desc">
              현재 연결된 AI와 보고서 기준 요약입니다. 필요 시 마법사를 다시 실행하거나 자세한 설정으로 이동할 수 있습니다.
            </p>
            <div className="card" style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>연결된 AI</div>
              {readyProviders.length > 0 ? (
                readyProviders.map((p) => (
                  <div key={p.id} style={{ fontSize: 12, marginBottom: 4 }}>
                    • <b>{p.label}</b> ({p.models.length > 0 ? p.models.slice(0, 3).join(', ') : p.detail})
                  </div>
                ))
              ) : (
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>연결된 AI 없음</div>
              )}
              <div style={{ fontSize: 12, marginTop: 8, color: 'var(--ink-soft)' }}>
                인과성 기준: <b>{policy === 'clinical' ? '임상 실무형 (WHO-UMC)' : policy === 'strict' ? '규제 감사형' : '교육·연구형'}</b> · 문체: <b>{reportConfig.ending === 'polite' ? '존댓말' : '함/임체'}</b>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn-xs" onClick={() => setShowSummary(false)}>
                다시 연결 (마법사)
              </button>
              {onSwitchToDetailed && (
                <button type="button" className="btn-xs primary" onClick={onSwitchToDetailed}>
                  자세한 설정
                </button>
              )}
              <button type="button" className="btn-xs" onClick={onClose}>
                닫기
              </button>
            </div>
          </div>
        </div>
      ) : tab === 'quiz' ? (
        <>
          <div className="onb-deck-body">
            <div key={step} className={`onb-card-stage ${dir === 'prev' ? 'anim-prev' : 'anim-next'}`}>
              <div className="onb-kicker">
                {STEP_KICKERS[step]} · {step + 1} / {STEP_KICKERS.length}
              </div>

              {step === 0 && (
                <>
                  <h2 className="onb-card-title">어떤 방식으로 AI를 연결할까요?</h2>
                  <p className="onb-card-desc">
                    사용할 연결 방식을 고르세요. 나중에 언제든 바꿀 수 있습니다.
                  </p>
                  <div className="onb-option-stack">
                    <button
                      type="button"
                      className={`onb-choice-card ${llmConfig.provider === 'auto' ? 'active' : ''}`}
                      onClick={() => selectAiMode('auto', 'cli')}
                    >
                      <div>
                        <span className="onb-choice-title">자동 연동</span>
                        <span className="onb-choice-sub">이 PC의 구독 CLI 또는 저장된 키를 자동으로 연결합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${['openAiApi', 'anthropicApi', 'geminiApi', 'openRouterApi', 'customOpenAi'].includes(llmConfig.provider) ? 'active' : ''}`}
                      onClick={() => selectAiMode('openAiApi', 'openAiApi')}
                    >
                      <div>
                        <span className="onb-choice-title">직접 API 키 연결 (OpenAI · Claude · Gemini)</span>
                        <span className="onb-choice-sub">다음 카드에서 API 키를 입력합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${llmConfig.provider === 'ollamaLocal' || llmConfig.provider === 'ollamaCloud' ? 'active' : ''}`}
                      onClick={() => selectAiMode('ollamaLocal', 'ollamaCloud')}
                    >
                      <div>
                        <span className="onb-choice-title">Ollama 로컬 · Ollama Cloud</span>
                        <span className="onb-choice-sub">로컬 Ollama 또는 ollama.com 계정을 사용합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                  </div>
                  {readyProviders.length > 0 && (
                    <div className="onb-detected-bar">
                      이 PC에서 바로 연결 가능 감지됨: {readyProviders.map((p) => p.label.split('(')[0].trim()).join(' · ')}
                    </div>
                  )}
                </>
              )}

              {step === 1 && (
                <>
                  <h2 className="onb-card-title">API 키 발급 방법과 입력</h2>
                  <p className="onb-card-desc">
                    제공자를 선택해 키를 입력하세요. 아직 없다면 건너뛸 수 있습니다.
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {API_GUIDES.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        className={`sort-pill ${guideTab === g.id ? 'active' : ''}`}
                        onClick={() => { setGuideTab(g.id); setKeyDraft(''); }}
                      >
                        {g.tabLabel}
                      </button>
                    ))}
                  </div>
                  <div className="onb-guide-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13 }}>{activeGuide.title}</strong>
                      {activeGuide.url && (
                        <a href={activeGuide.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11.5, fontWeight: 700 }}>
                          발급 페이지 열기 ↗
                        </a>
                      )}
                    </div>
                    <ol className="onb-guide-steps">
                      {activeGuide.steps.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ol>
                    {activeGuide.secretKey && (
                      <>
                        <div className="key-row" style={{ marginTop: 4 }}>
                          <input
                            aria-label={`${activeGuide.tabLabel} 키 입력`}
                            type="password"
                            className="field-inp"
                            placeholder={activeGuide.placeholder}
                            value={keyDraft}
                            onChange={(e) => setKeyDraft(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn-primary-sm"
                            onClick={async () => {
                              if (!keyDraft.trim()) {
                                onToast('발급받은 API 키를 먼저 붙여넣어 주세요.');
                                return;
                              }
                              await saveSecretSafe(activeGuide.secretKey!, keyDraft);
                              setKeyDraft('');
                              const nextEnabled = Array.from(
                                new Set([...(llmConfig.enabledProviders || []), activeGuide.id])
                              );
                              setLlmConfig({
                                ...llmConfig,
                                provider: activeGuide.id as ProviderKind,
                                model: '',
                                enabledProviders: nextEnabled,
                              });
                              await onRefreshProviders();
                              onToast(`${activeGuide.tabLabel} 키를 저장하고 기본 연결로 지정했습니다.`);
                            }}
                          >
                            안전 저장
                          </button>
                        </div>
                        {guideModels.length > 0 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink-soft)', whiteSpace: 'nowrap' }}>사용할 모델:</span>
                            <select
                              aria-label="온보딩 모델 선택"
                              className="policy-select"
                              style={{ flex: 1 }}
                              value={guideModels.includes(llmConfig.model) ? llmConfig.model : ''}
                              onChange={(e) =>
                                setLlmConfig({ ...llmConfig, provider: activeGuide.id as ProviderKind, model: e.target.value })
                              }
                            >
                              <option value="">기본 모델 (자동)</option>
                              {guideModels.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </select>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}

              {step === 2 && (
                <>
                  <h2 className="onb-card-title">인과성 평가 기준</h2>
                  <p className="onb-card-desc">
                    병용약제나 지연 발현 사례에 적용할 기본 기준을 고르세요.
                  </p>
                  <div className="onb-option-stack">
                    <button
                      type="button"
                      className={`onb-choice-card ${policy === 'clinical' ? 'active' : ''}`}
                      onClick={() => onChangePolicy('clinical')}
                    >
                      <div>
                        <span className="onb-choice-title">임상 실무형 (WHO-UMC 우선)</span>
                        <span className="onb-choice-sub">발현 빈도와 시간적 선후관계가 가장 뚜렷한 주 의심약을 우선 판정합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${policy === 'strict' ? 'active' : ''}`}
                      onClick={() => onChangePolicy('strict')}
                    >
                      <div>
                        <span className="onb-choice-title">규제 감사형 (엄격 보수 기준)</span>
                        <span className="onb-choice-sub">병용약 배제가 불확실하거나 지연 발현이면 Possible로 보수적 하향 평가합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${policy === 'academic' ? 'active' : ''}`}
                      onClick={() => onChangePolicy('academic')}
                    >
                      <div>
                        <span className="onb-choice-title">교육 · 연구형 (병용 비교 병기)</span>
                        <span className="onb-choice-sub">의심약과 잠재 병용약의 문헌 빈도·기전을 나란히 비교 기술합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                  </div>
                </>
              )}

              {step === 3 && (
                <>
                  <h2 className="onb-card-title">상세내용 스타일과 검토의견 어미</h2>
                  <p className="onb-card-desc">
                    보고서 3번(상세내용)과 4번(검토의견)의 기본 정리 방식을 선택합니다.
                  </p>
                  <div className="onb-choice-grid">
                    <button
                      type="button"
                      className={`onb-choice-card ${reportConfig.detailStyle === 'timeline' ? 'active' : ''}`}
                      onClick={() => setReportConfig({ ...reportConfig, detailStyle: 'timeline' })}
                    >
                      <div>
                        <span className="onb-choice-title">시간대별 정리형</span>
                        <span className="onb-choice-sub">• 날짜 · 시각 중심 요약</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${reportConfig.detailStyle === 'prose' ? 'active' : ''}`}
                      onClick={() => setReportConfig({ ...reportConfig, detailStyle: 'prose' })}
                    >
                      <div>
                        <span className="onb-choice-title">일반 서술형</span>
                        <span className="onb-choice-sub">연결된 의무기록 문단형</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${reportConfig.ending === 'concise' ? 'active' : ''}`}
                      onClick={() => setReportConfig({ ...reportConfig, ending: 'concise' })}
                    >
                      <div>
                        <span className="onb-choice-title">간결 보고체</span>
                        <span className="onb-choice-sub">~함 · ~임 · ~됨 어미</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${reportConfig.ending === 'polite' ? 'active' : ''}`}
                      onClick={() => setReportConfig({ ...reportConfig, ending: 'polite' })}
                    >
                      <div>
                        <span className="onb-choice-title">정중한 존댓말</span>
                        <span className="onb-choice-sub">~합니다 · ~됩니다 어미</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                  </div>
                </>
              )}

              {step === 4 && (
                <>
                  <h2 className="onb-card-title">어떤 평가 도구를 사용할까요?</h2>
                  <p className="onb-card-desc">
                    선택한 도구가 검토의견에 반영되며, 분석 패널에서는 4가지를 모두 볼 수 있습니다.
                  </p>
                  <div className="onb-choice-grid">
                    {(
                      [
                        ['who', 'WHO-UMC', '표준 인과성 6단계'],
                        ['kor', '한국형 알고리즘 v2.0', '8개 가중 항목 점수화'],
                        ['naranjo', '나란조 (Naranjo)', '10문항 국제 점수 척도'],
                        ['ctcae', 'CTCAE · 법정 SAE', '중증도 · 신속보고 검토'],
                      ] as const
                    ).map(([k, title, desc]) => (
                      <button
                        key={k}
                        type="button"
                        className={`onb-choice-card ${reportConfig.evalTools[k] ? 'active' : ''}`}
                        onClick={() =>
                          setReportConfig({
                            ...reportConfig,
                            evalTools: { ...reportConfig.evalTools, [k]: !reportConfig.evalTools[k] },
                          })
                        }
                      >
                        <div>
                          <span className="onb-choice-title">{title}</span>
                          <span className="onb-choice-sub">{desc}</span>
                        </div>
                        <span className="onb-check-circle">✓</span>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {step === 5 && (
                <>
                  <h2 className="onb-card-title">개인정보(PHI) 보호 설정</h2>
                  <p className="onb-card-desc">
                    외부 전송 시 가명화 여부와 보고서 등록번호 표시를 설정합니다.
                  </p>
                  <div className="onb-option-stack">
                    <button
                      type="button"
                      className={`onb-choice-card ${llmConfig.maskPhiForCloud ? 'active' : ''}`}
                      onClick={() => setLlmConfig({ ...llmConfig, maskPhiForCloud: !llmConfig.maskPhiForCloud })}
                    >
                      <div>
                        <span className="onb-choice-title">클라우드 전송 시 환자 개인정보 자동 마스킹 (권장)</span>
                        <span className="onb-choice-sub">성명·등록번호·주민번호·연락처를 가명 토큰으로 자동 치환합니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${reportConfig.showRegNo ? 'active' : ''}`}
                      onClick={() => setReportConfig({ ...reportConfig, showRegNo: !reportConfig.showRegNo })}
                    >
                      <div>
                        <span className="onb-choice-title">A4 본문·표에 등록번호 포함</span>
                        <span className="onb-choice-sub">끄면(기본값) 환자 등록번호가 보고서 본문에서 자동 제외됩니다.</span>
                      </div>
                      <span className="onb-check-circle">✓</span>
                    </button>
                  </div>
                </>
              )}

              {step === 6 && (
                <>
                  <h2 className="onb-card-title">작성 규칙</h2>
                  <p className="onb-card-desc">
                    원하는 문체나 작성 기준을 추가하세요.
                  </p>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="field-inp"
                      placeholder="예: WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라"
                      value={ruleInput}
                      onChange={(e) => setRuleInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                          e.preventDefault();
                          addQuickRule(ruleInput);
                        }
                      }}
                    />
                    <button type="button" className="btn-primary-sm" style={{ height: 34 }} onClick={() => addQuickRule(ruleInput)}>
                      + 추가
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {QUICK_RULE_CHIPS.map((q) => (
                      <button key={q} type="button" className="custom-rule-chip" onClick={() => addQuickRule(q)}>
                        + {q}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                      활성 자유 규칙 {reportConfig.customRules.filter((r) => r.enabled).length}개 · 학습 사례 {pathBCases.length}건
                    </span>
                    <button type="button" className="btn-xs" onClick={() => setTab('pathB')}>
                      내 과거 사례로 추가 학습하기 →
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="onb-footer">
            <button
              type="button"
              className="btn-ghost-sm"
              disabled={step === 0}
              style={{ opacity: step === 0 ? 0.4 : 1 }}
              onClick={() => goStep(step - 1)}
            >
              ← 이전
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="util-link-btn"
                onClick={() => (step < STEP_KICKERS.length - 1 ? goStep(step + 1) : onSkipAll())}
              >
                이 단계 건너뛰기
              </button>
              {step < STEP_KICKERS.length - 1 ? (
                <button type="button" className="onb-btn-next" onClick={() => goStep(step + 1)}>
                  다음 →
                </button>
              ) : (
                <button type="button" className="onb-btn-next" onClick={onFinish}>
                  ✓ 설정 완료하고 시작하기
                </button>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="modal-body" style={{ padding: '18px 28px 24px' }}>
          <div className="card">
            <div className="card-head">
              <strong>경로 B · 내 사례 다건 학습 (EMR 원문 → 상세내용 → 평가)</strong>
              <button type="button" className="btn-xs primary" onClick={onFinish}>
                ✓ 완료하고 시작하기
              </button>
            </div>
            <input
              className="field-inp"
              placeholder="사례 제목 (예: Vancomycin Red Man 증후군)"
              value={pbTitle}
              onChange={(e) => setPbTitle(e.target.value)}
              style={{ marginBottom: 8 }}
            />
            <div className="three-col" style={{ marginBottom: 8 }}>
              <textarea className="field-inp" rows={3} placeholder="① EMR 원문" value={pbEmr} onChange={(e) => setPbEmr(e.target.value)} />
              <textarea className="field-inp" rows={3} placeholder="② 내 상세내용" value={pbDetail} onChange={(e) => setPbDetail(e.target.value)} />
              <textarea className="field-inp" rows={3} placeholder="③ 내 평가·검토의견" value={pbEval} onChange={(e) => setPbEval(e.target.value)} />
            </div>
            <button
              type="button"
              className="btn-primary-sm"
              onClick={() => {
                if (!pbTitle.trim() || !pbEmr.trim()) return;
                setPathBCases([{ id: `pb_${Date.now()}`, title: pbTitle.trim(), emr: pbEmr, detail: pbDetail, evalText: pbEval }, ...pathBCases]);
                setPbTitle('');
                setPbEmr('');
                setPbDetail('');
                setPbEval('');
                onToast('3단 학습 사례를 저장했습니다.');
              }}
            >
              + 3단 사례 추가
            </button>
          </div>
          {pathBCases.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 학습 사례가 없습니다.</div>
          )}
          {pathBCases.map((p) => (
            <div key={p.id} className="card">
              <div className="card-head">
                <strong>{p.title}</strong>
                <button type="button" className="btn-xs" onClick={() => setPathBCases(pathBCases.filter((x) => x.id !== p.id))}>삭제</button>
              </div>
              <div className="three-col" style={{ fontSize: 11 }}>
                <div className="pb-step-card"><span className="pb-step-lbl">① EMR</span>{p.emr}</div>
                <div className="pb-step-card"><span className="pb-step-lbl">② 상세</span>{p.detail}</div>
                <div className="pb-step-card"><span className="pb-step-lbl">③ 평가</span>{p.evalText}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
