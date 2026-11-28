import React, { useEffect, useState } from 'react';
import { QUICK_RULE_CHIPS } from '../constants/kaers';
import { detectProvidersSafe, saveSecretSafe } from '../services/tauriBridge';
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
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  policy: PolicyMode;
  onChangePolicy: (p: PolicyMode) => void;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  pathBCases: PathBCase[];
  setPathBCases: (next: PathBCase[]) => void;
  onToast: (msg: string) => void;
}

const STEP_LABELS = [
  '1. AI 연결 방식',
  '2. API 키 가이드',
  '3. 인과성 정책',
  '4. 상세 · 어미',
  '5. 평가 도구',
  '6. PHI · 라벨링',
  '7. 자유 규칙',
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
    tabLabel: 'OpenAI (ChatGPT API)',
    secretKey: 'openai_api_key',
    placeholder: 'OpenAI API Key 입력 (예: sk-proj-...)',
    url: 'https://platform.openai.com/api-keys',
    title: 'OpenAI API 키 발급 및 입력 방법',
    steps: [
      '아래 링크(platform.openai.com/api-keys)에 로그인한 뒤 [+ Create new secret key]를 누릅니다.',
      '생성된 키(sk-로 시작)는 창을 닫으면 다시 볼 수 없으므로 바로 복사합니다.',
      '아래 입력칸에 붙여넣고 [안전 저장소에 저장]을 누르면 macOS 키체인 / Windows 자격 증명에 암호화 보관됩니다.',
    ],
  },
  {
    id: 'anthropicApi',
    tabLabel: 'Anthropic Claude',
    secretKey: 'anthropic_api_key',
    placeholder: 'Anthropic API Key 입력 (예: sk-ant-...)',
    url: 'https://console.anthropic.com/settings/keys',
    title: 'Anthropic Claude API 키 발급 및 입력 방법',
    steps: [
      'Claude Console(console.anthropic.com/settings/keys)에서 [+ Create Key]를 클릭합니다.',
      '발급된 키(sk-ant-로 시작)를 복사합니다.',
      '아래 입력칸에 붙여넣고 [안전 저장소에 저장]을 누릅니다.',
    ],
  },
  {
    id: 'geminiApi',
    tabLabel: 'Google Gemini',
    secretKey: 'gemini_api_key',
    placeholder: 'Google Gemini API Key 입력 (예: AIza...)',
    url: 'https://aistudio.google.com/apikey',
    title: 'Google AI Studio Gemini 키 발급 및 입력 방법',
    steps: [
      'Google AI Studio(aistudio.google.com/apikey)에서 [API 키 만들기]를 클릭합니다.',
      '생성된 키(AIza로 시작)를 복사합니다.',
      '아래 입력칸에 붙여넣고 [안전 저장소에 저장]을 누릅니다.',
    ],
  },
  {
    id: 'ollamaCloud',
    tabLabel: 'Ollama 로컬 · Cloud 구독',
    secretKey: 'ollama_cloud_key',
    placeholder: 'OLLAMA_API_KEY 입력 (클라우드 구독 시에만 필요)',
    url: 'https://ollama.com/settings/keys',
    title: 'Ollama 로컬(무키) & Ollama Cloud 구독(https://ollama.com/api) 연결 방법',
    steps: [
      '오프라인 완전 로컬(PHI 무전송): PC에서 Ollama를 실행(127.0.0.1:11434)하면 API 키 없이 바로 연결됩니다.',
      'Ollama Cloud 구독: ollama.com/settings/keys 에서 API 키를 발급받아 아래에 저장하면 gemma4:31b 등 클라우드 모델을 사용합니다.',
      '개인정보 보호를 위해 클라우드 연결 시 환자명·등록번호는 자동 가명화 후 전송됩니다.',
    ],
  },
  {
    id: 'cli',
    tabLabel: '구독 CLI (이음 방식)',
    title: '기존 ChatGPT · Claude · Gemini 유료 구독 그대로 연결하기',
    steps: [
      '이미 터미널에서 codex, claude, gemini 중 하나를 로그인해 두셨다면 별도 API 키를 입력할 필요가 없습니다.',
      '1단계에서 [자동 선택] 또는 해당 구독 CLI를 고르면 앱이 로컬 설치 경로를 자동 감지해 호출합니다.',
      '원내 정책상 API 키 방식이 더 편하다면 위 탭에서 직접 API 키를 등록해 혼용할 수 있습니다.',
    ],
  },
];

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  onClose,
  onFinish,
  onSkipAll,
  llmConfig,
  setLlmConfig,
  policy,
  onChangePolicy,
  reportConfig,
  setReportConfig,
  pathBCases,
  setPathBCases,
  onToast,
}) => {
  const [tab, setTab] = useState<'quiz' | 'pathB'>('quiz');
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<'next' | 'prev'>('next');
  const [guideTab, setGuideTab] = useState<(typeof API_GUIDES)[number]['id']>('openAiApi');
  const [keyDraft, setKeyDraft] = useState('');
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [irrPrinciple, setIrrPrinciple] = useState<'avoidPerm' | 'caution'>('avoidPerm');
  const [ruleInput, setRuleInput] = useState('');

  const [pbTitle, setPbTitle] = useState('');
  const [pbEmr, setPbEmr] = useState('');
  const [pbDetail, setPbDetail] = useState('');
  const [pbEval, setPbEval] = useState('');

  useEffect(() => {
    detectProvidersSafe(llmConfig).then(setProviders).catch(() => {});
    // Probe once when wizard opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goStep = (next: number) => {
    setDir(next >= step ? 'next' : 'prev');
    setStep(Math.max(0, Math.min(STEP_LABELS.length - 1, next)));
  };

  const activeGuide = API_GUIDES.find((g) => g.id === guideTab) || API_GUIDES[0];

  const selectAiMode = (provider: ProviderKind, nextGuide?: (typeof API_GUIDES)[number]['id']) => {
    setLlmConfig({ ...llmConfig, provider });
    if (nextGuide) setGuideTab(nextGuide);
    onToast('AI 연결 방식 선택을 반영했습니다.');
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
    <div className="modal wide" id="modalQuiz" data-testid="onboarding-wizard">
      <div className="modal-head">
        <h3>초기 세팅 — AI 연결 · API 가이드 · 내 임상 보고서 기준</h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="btn-xs" onClick={onSkipAll}>
            전체 건너뛰기
          </button>
          <button type="button" className="icon-xs" aria-label="초기 세팅 닫기" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="modal-tabs">
        <button
          type="button"
          className={`m-tab ${tab === 'quiz' ? 'active' : ''}`}
          onClick={() => setTab('quiz')}
        >
          카드 퀴즈 ({step + 1}/{STEP_LABELS.length})
        </button>
        <button
          type="button"
          className={`m-tab ${tab === 'pathB' ? 'active' : ''}`}
          onClick={() => setTab('pathB')}
        >
          경로 B · 내 사례 다건 학습 ({pathBCases.length}건)
        </button>
      </div>

      <div className="modal-body">
        {tab === 'quiz' ? (
          <>
            <div className="onb-progress-wrap">
              <div className="onb-progress-track">
                <div
                  className="onb-progress-fill"
                  style={{ width: `${((step + 1) / STEP_LABELS.length) * 100}%` }}
                />
              </div>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent)', whiteSpace: 'nowrap' }}>
                {step + 1} / {STEP_LABELS.length}단계
              </span>
            </div>

            <div className="onb-step-pills">
              {STEP_LABELS.map((lbl, idx) => (
                <button
                  key={lbl}
                  type="button"
                  className={`onb-step-dot ${step === idx ? 'active' : idx < step ? 'done' : ''}`}
                  onClick={() => goStep(idx)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div key={step} className={`onb-card-stage ${dir === 'prev' ? 'anim-prev' : 'anim-next'}`}>
              {step === 0 && (
                <>
                  <div className="onb-card-title">1. 어떤 AI 연결 방식을 주로 사용하실까요?</div>
                  <div className="onb-card-desc">
                    보유하신 유료 구독 CLI(Codex/Claude/Gemini), 직접 API 키, Ollama 로컬/클라우드 구독 중 편한 방식을 고르세요. 나중에 상단 <b>AI 연결</b>에서 언제든 바꿀 수 있습니다.
                  </div>
                  <div className="onb-choice-grid">
                    <button
                      type="button"
                      className={`onb-choice-card ${llmConfig.provider === 'auto' ? 'active' : ''}`}
                      onClick={() => selectAiMode('auto', 'cli')}
                    >
                      <span className="onb-choice-title">자동 연동 (구독 CLI · API · Ollama 우선순위)</span>
                      <span className="onb-choice-sub">사용 가능한 CLI나 저장된 API 키·Ollama를 자동으로 선택합니다.</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${['openAiApi', 'anthropicApi', 'geminiApi', 'openRouterApi', 'customOpenAi'].includes(llmConfig.provider) ? 'active' : ''}`}
                      onClick={() => selectAiMode('openAiApi', 'openAiApi')}
                    >
                      <span className="onb-choice-title">직접 API 키 연결 (OpenAI · Claude · Gemini)</span>
                      <span className="onb-choice-sub">다음 카드의 안내에 따라 API 키를 안전 저장소에 등록합니다.</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${llmConfig.provider === 'ollamaLocal' || llmConfig.provider === 'ollamaCloud' ? 'active' : ''}`}
                      onClick={() => selectAiMode('ollamaCloud', 'ollamaCloud')}
                    >
                      <span className="onb-choice-title">Ollama 로컬(오프라인) · Ollama Cloud 구독</span>
                      <span className="onb-choice-sub">내 PC 무료 실행 또는 ollama.com 구독 키로 연결합니다.</span>
                    </button>
                  </div>
                  {providers.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                      {providers.slice(0, 6).map((p) => (
                        <span key={p.id} className={`provider-badge ${p.available ? 'ok' : 'off'}`}>
                          {p.label.split('(')[0].trim()}: {p.available ? '사용 가능' : '미설정'}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              )}

              {step === 1 && (
                <>
                  <div className="onb-card-title">2. API 키 발급 위치 · 입력 방법 &amp; 즉시 등록</div>
                  <div className="onb-card-desc">
                    필요한 제공자를 선택하면 <b>어디서 키를 발급받는지</b>와 <b>입력 칸</b>이 바로 나옵니다. 아직 키가 없다면 <b>이 단계 건너뛰기</b>를 누르세요.
                  </div>
                  <div className="onb-step-pills">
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
                      <strong style={{ fontSize: 12.5 }}>{activeGuide.title}</strong>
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
                            if (activeGuide.id !== 'cli') {
                              setLlmConfig({ ...llmConfig, provider: activeGuide.id as ProviderKind });
                            }
                            detectProvidersSafe(llmConfig).then(setProviders).catch(() => {});
                            onToast(`${activeGuide.tabLabel} 키를 OS 안전 저장소에 저장하고 기본 연결로 지정했습니다.`);
                          }}
                        >
                          안전 저장소에 저장
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {step === 2 && (
                <>
                  <div className="onb-card-title">3. 병용약이 겹칠 때 인과성은 어떻게 해석할까요?</div>
                  <div className="onb-card-desc">
                    동일 시점 병용약제가 있거나 퇴원 후 지연 발현된 사례에서 기본 적용할 기관·개인 판정 정책을 선택합니다.
                  </div>
                  <div className="onb-choice-grid">
                    <button
                      type="button"
                      className={`onb-choice-card ${policy === 'clinical' ? 'active' : ''}`}
                      onClick={() => onChangePolicy('clinical')}
                    >
                      <span className="onb-choice-title">임상 실무형 (WHO-UMC 우선)</span>
                      <span className="onb-choice-sub">발현 빈도·시간적 선후가 가장 뚜렷한 주 의심약을 임상적으로 우선 판정합니다.</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${policy === 'strict' ? 'active' : ''}`}
                      onClick={() => onChangePolicy('strict')}
                    >
                      <span className="onb-choice-title">규제 감사형 (엄격 보수 기준)</span>
                      <span className="onb-choice-sub">병용약 배제가 불확실하거나 지연 발현이면 Possible로 보수적 하향 평가합니다.</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${policy === 'academic' ? 'active' : ''}`}
                      onClick={() => onChangePolicy('academic')}
                    >
                      <span className="onb-choice-title">교육 · 연구형 (병용 비교 병기)</span>
                      <span className="onb-choice-sub">의심약과 잠재 병용약의 문헌상 빈도·기전을 나란히 비교 기술합니다.</span>
                    </button>
                  </div>
                </>
              )}

              {step === 3 && (
                <>
                  <div className="onb-card-title">4. 상세내용 작성 스타일과 검토의견 어미</div>
                  <div className="onb-card-desc">
                    KAERS 보고서 3번(상세내용)과 4번(검토의견)의 기본 문체를 고르세요.
                  </div>
                  <div className="two-col">
                    <div className="cfg-box">
                      <h4>상세내용 정리 방식</h4>
                      <button
                        type="button"
                        className={`onb-choice-card ${reportConfig.detailStyle === 'timeline' ? 'active' : ''}`}
                        onClick={() => setReportConfig({ ...reportConfig, detailStyle: 'timeline' })}
                      >
                        <span className="onb-choice-title">시간대별 정리형 (• 날짜 · 시각 요약)</span>
                        <span className="onb-choice-sub">투약·증상·처치 흐름을 한눈에 보이게 정리</span>
                      </button>
                      <button
                        type="button"
                        className={`onb-choice-card ${reportConfig.detailStyle === 'prose' ? 'active' : ''}`}
                        onClick={() => setReportConfig({ ...reportConfig, detailStyle: 'prose' })}
                      >
                        <span className="onb-choice-title">일반 서술형 (자연스러운 문단형)</span>
                        <span className="onb-choice-sub">의무기록 경과 요약 스타일의 연결 문장</span>
                      </button>
                    </div>
                    <div className="cfg-box">
                      <h4>검토의견 기본 어미</h4>
                      <button
                        type="button"
                        className={`onb-choice-card ${reportConfig.ending === 'concise' ? 'active' : ''}`}
                        onClick={() => setReportConfig({ ...reportConfig, ending: 'concise' })}
                      >
                        <span className="onb-choice-title">간결 보고체 (~함 · ~임 · ~됨)</span>
                        <span className="onb-choice-sub">전통적인 약물이상반응 평가 보고서 어미</span>
                      </button>
                      <button
                        type="button"
                        className={`onb-choice-card ${reportConfig.ending === 'polite' ? 'active' : ''}`}
                        onClick={() => setReportConfig({ ...reportConfig, ending: 'polite' })}
                      >
                        <span className="onb-choice-title">정중한 존댓말 (~합니다 · ~됩니다)</span>
                        <span className="onb-choice-sub">원내 협진·환자 회신에 바로 쓸 수 있는 문체</span>
                      </button>
                    </div>
                  </div>
                </>
              )}

              {step === 4 && (
                <>
                  <div className="onb-card-title">5. 사용할 인과성 · 중증도 평가 도구</div>
                  <div className="onb-card-desc">
                    체크한 평가 도구만 검토의견 문장과 오른쪽 분석 카드에 표시됩니다.
                  </div>
                  <div className="onb-choice-grid">
                    {(
                      [
                        ['who', 'WHO-UMC 기준', '국내외 표준 인과성 6단계'],
                        ['kor', '한국형 알고리즘 v2.0', '8개 가중 항목 점수화 (Certain ~ Unlikely)'],
                        ['naranjo', '나란조 (Naranjo)', '10문항 국제 임상약학 점수 척도'],
                        ['ctcae', 'CTCAE · 법정 중대성(SAE)', '증상 중증도(G1~G5) 및 신속보고 여부'],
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
                        <span className="onb-choice-title">{reportConfig.evalTools[k] ? '✓ ' : ''}{title}</span>
                        <span className="onb-choice-sub">{desc}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {step === 5 && (
                <>
                  <div className="onb-card-title">6. 개인정보(PHI) 보호 및 1차 IRR 라벨링 원칙</div>
                  <div className="onb-card-desc">
                    클라우드 AI 전송 보안과 원내 알레르기 경고 라벨링 기본 원칙을 설정합니다.
                  </div>
                  <div className="onb-choice-grid">
                    <button
                      type="button"
                      className={`onb-choice-card ${llmConfig.maskPhiForCloud ? 'active' : ''}`}
                      onClick={() => setLlmConfig({ ...llmConfig, maskPhiForCloud: !llmConfig.maskPhiForCloud })}
                    >
                      <span className="onb-choice-title">{llmConfig.maskPhiForCloud ? '✓ ' : ''}클라우드 전송 시 PHI 자동 마스킹</span>
                      <span className="onb-choice-sub">환자명·등록번호·주민번호·연락처를 가명 토큰으로 자동 치환합니다 (로컬 Ollama는 생략).</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${reportConfig.showRegNo ? 'active' : ''}`}
                      onClick={() => setReportConfig({ ...reportConfig, showRegNo: !reportConfig.showRegNo })}
                    >
                      <span className="onb-choice-title">{reportConfig.showRegNo ? '✓ ' : ''}A4 본문에 등록번호 포함</span>
                      <span className="onb-choice-sub">끄면(기본값) 환자 등록번호가 보고서 본문·요약표에서 제외됩니다.</span>
                    </button>
                    <button
                      type="button"
                      className={`onb-choice-card ${irrPrinciple === 'avoidPerm' ? 'active' : ''}`}
                      onClick={() => setIrrPrinciple(irrPrinciple === 'avoidPerm' ? 'caution' : 'avoidPerm')}
                    >
                      <span className="onb-choice-title">
                        {irrPrinciple === 'avoidPerm' ? '1차 IRR: 전처치 가능 시 영구 금기 지양' : '1차 IRR: 보수적 주의 라벨 권고'}
                      </span>
                      <span className="onb-choice-sub">클릭해 전환 — 후속 투여 무증상 사례의 EMR 라벨 권고 기준입니다.</span>
                    </button>
                  </div>
                </>
              )}

              {step === 6 && (
                <>
                  <div className="onb-card-title">7. 나만의 AI 자유 규칙 추가 &amp; 세팅 완료</div>
                  <div className="onb-card-desc">
                    원하는 AI 작성 규칙을 자연어로 추가하거나, 내 과거 사례(경로 B)를 학습시켜 바로 시작하세요.
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="field-inp"
                      placeholder="예: 검토의견에 WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라"
                      value={ruleInput}
                      onChange={(e) => setRuleInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                          e.preventDefault();
                          addQuickRule(ruleInput);
                        }
                      }}
                    />
                    <button type="button" className="btn-primary-sm" onClick={() => addQuickRule(ruleInput)}>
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
                      현재 활성 자유 규칙 {reportConfig.customRules.filter((r) => r.enabled).length}개 · 3단 학습 사례 {pathBCases.length}건
                    </span>
                    <button type="button" className="btn-xs" onClick={() => setTab('pathB')}>
                      경로 B · 내 과거 사례 학습하기 →
                    </button>
                  </div>
                </>
              )}
            </div>

            <div className="onb-footer">
              <button
                type="button"
                className="btn-ghost-sm"
                disabled={step === 0}
                style={{ opacity: step === 0 ? 0.45 : 1 }}
                onClick={() => goStep(step - 1)}
              >
                ← 이전
              </button>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => (step < STEP_LABELS.length - 1 ? goStep(step + 1) : onSkipAll())}
                >
                  이 단계 건너뛰기
                </button>
                {step < STEP_LABELS.length - 1 ? (
                  <button type="button" className="btn-primary-sm" onClick={() => goStep(step + 1)}>
                    다음 →
                  </button>
                ) : (
                  <button type="button" className="btn-primary-sm" onClick={onFinish}>
                    ✓ 설정 완료하고 시작하기
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="card">
              <div className="card-head">
                <strong>경로 B · 내 사례 다건 학습 (EMR 원문 → 상세내용 → 평가)</strong>
                <button type="button" className="btn-xs primary" onClick={onFinish}>
                  ✓ 학습 마치고 시작하기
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
          </>
        )}
      </div>
    </div>
  );
};
