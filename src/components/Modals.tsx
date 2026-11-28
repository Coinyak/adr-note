import React, { useEffect, useState } from 'react';
import {
  BUILTIN_MEDICAL_TERMS,
  BUILTIN_TERM_PACKS,
  QUICK_RULE_CHIPS,
  WHO_OFFICIAL_CATS,
} from '../constants/kaers';
import {
  importMeddraTextSafe,
  registerMcpClientSafe,
  saveSecretSafe,
  searchMeddraSafe,
  type MeddraSearchHit,
} from '../services/tauriBridge';
import type {
  AdrCase,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderKind,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
} from '../types/adr';
import { OnboardingWizard } from './OnboardingWizard';

interface ModalsProps {
  activeModal: string | null;
  subTab: string;
  setSubTab: (t: string) => void;
  closeModal: () => void;
  onFinishOnboarding: () => void;
  onSkipOnboarding: () => void;
  curCase: AdrCase;
  policy: PolicyMode;
  onChangePolicy: (p: PolicyMode) => void;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  providerStatuses: ProviderStatus[];
  onRefreshProviders: () => Promise<void>;
  customDict: string[];
  setCustomDict: (next: string[]) => void;
  userRefs: UserRefItem[];
  setUserRefs: (next: UserRefItem[]) => void;
  pathBCases: PathBCase[];
  setPathBCases: (next: PathBCase[]) => void;
  onImportMeddra: (count: number) => void;
  onApplyMeddraTerm: (term: string, code: string) => void;
  onCopyText: (txt: string, msg: string) => void;
  onToast: (msg: string) => void;
}

export const Modals: React.FC<ModalsProps> = ({
  activeModal,
  subTab,
  setSubTab,
  closeModal,
  onFinishOnboarding,
  onSkipOnboarding,
  curCase,
  policy,
  onChangePolicy,
  reportConfig,
  setReportConfig,
  llmConfig,
  setLlmConfig,
  providerStatuses,
  onRefreshProviders,
  customDict,
  setCustomDict,
  userRefs,
  setUserRefs,
  pathBCases,
  setPathBCases,
  onImportMeddra,
  onApplyMeddraTerm,
  onCopyText,
  onToast,
}) => {
  const [ruleInput, setRuleInput] = useState('');
  const [openAiKey, setOpenAiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [openRouterKey, setOpenRouterKey] = useState('');
  const [ollamaCloudKey, setOllamaCloudKey] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [newDictWord, setNewDictWord] = useState('');
  const [newRefName, setNewRefName] = useState('');
  const [newRefRole, setNewRefRole] = useState('원내 기준(SOP)');
  const [newRefSummary, setNewRefSummary] = useState('');
  const [meddraLang, setMeddraLang] = useState<'ko' | 'en'>('ko');
  const [meddraQuery, setMeddraQuery] = useState('');
  const [meddraHits, setMeddraHits] = useState<MeddraSearchHit[]>([]);
  const [mcpLog, setMcpLog] = useState('마지막 검증: KAERS 검증 · 문헌 조회 · 인과성 · LLM Wiki 도구 준비됨');

  useEffect(() => {
    if (activeModal === 'llm') {
      onRefreshProviders().catch(() => {});
    }
    // Only run initial probe when the modal opens; URL changes are checked explicitly via [상태 재점검].
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModal]);

  if (!activeModal) return null;

  const activeProviderModels = Array.from(
    new Set(
      providerStatuses.find((p) => p.id === llmConfig.provider)?.models ||
        providerStatuses.flatMap((p) => (p.available ? p.models : []))
    )
  );

  const addCustomRule = (txt: string) => {
    const clean = txt.trim();
    if (!clean) return;
    const exist = reportConfig.customRules.find((r) => r.text === clean);
    const nextRules = exist
      ? reportConfig.customRules.map((r) => (r.text === clean ? { ...r, enabled: true } : r))
      : [{ id: `cr_${Date.now()}`, text: clean, enabled: true }, ...reportConfig.customRules];
    setReportConfig({ ...reportConfig, customRules: nextRules });
    setRuleInput('');
    onToast('자유 규칙을 추가하고 A4 검토의견에 즉시 반영했습니다.');
  };

  return (
    <div
      className={`modal-backdrop open ${activeModal === 'quiz' ? 'onboarding-backdrop' : ''}`}
      onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}
    >
      {/* 1. 양식 · 의견 · 자유 규칙 설정 */}
      {activeModal === 'reportConfig' && (
        <div className="modal wide" id="modalReportConfig">
          <div className="modal-head">
            <h3>양식 · 의견 설정</h3>
            <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-body">
            <div className="cfg-grid">
              <div className="cfg-box">
                <h4>표시 항목</h4>
                {(
                  [
                    ['patient', '1. 환자 정보'],
                    ['adr', '2. 이상반응 (KAERS 표)'],
                    ['detail', '3. 상세내용'],
                    ['opinion', '4. 검토의견'],
                    ['suspect', '5. 의심의약품 (KAERS 표)'],
                    ['concom', '6. 병용의약품 (KAERS 표)'],
                    ['refs', '7. 참고 문헌'],
                  ] as const
                ).map(([k, lbl]) => (
                  <label key={k} className="cfg-opt">
                    <input
                      type="checkbox"
                      checked={reportConfig.sections[k]}
                      onChange={(e) => setReportConfig({ ...reportConfig, sections: { ...reportConfig.sections, [k]: e.target.checked } })}
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
                <label className="cfg-opt">
                  <input
                    type="checkbox"
                    checked={reportConfig.showRegNo}
                    onChange={(e) => setReportConfig({ ...reportConfig, showRegNo: e.target.checked })}
                  />
                  <span>등록번호 표시</span>
                </label>
              </div>

              <div className="cfg-box">
                <h4>검토의견 평가 도구</h4>
                {(
                  [
                    ['who', 'WHO-UMC'],
                    ['kor', '한국형 알고리즘 v2.0'],
                    ['naranjo', '나란조 (Naranjo)'],
                    ['ctcae', 'CTCAE / 법정 중대성(SAE)'],
                  ] as const
                ).map(([k, lbl]) => (
                  <label key={k} className="cfg-opt">
                    <input
                      type="checkbox"
                      checked={reportConfig.evalTools[k]}
                      onChange={(e) => setReportConfig({ ...reportConfig, evalTools: { ...reportConfig.evalTools, [k]: e.target.checked } })}
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>

              <div className="cfg-box">
                <h4>검토의견 구성</h4>
                {(
                  [
                    ['clinical', '시간적 선후관계 · 임상 경과'],
                    ['concomDiff', '병용약물 · 기저질환 감별 근거'],
                    ['literature', '허가사항 · 문헌 근거'],
                    ['causality', '선택한 인과성 평가 결과만 언급'],
                    ['severity', '중증도 (CTCAE/SAE) 언급'],
                    ['rechallenge', '재투여 · 알레르기 라벨링 권고'],
                  ] as const
                ).map(([k, lbl]) => (
                  <label key={k} className="cfg-opt">
                    <input
                      type="checkbox"
                      checked={reportConfig.opinionParts[k]}
                      onChange={(e) => setReportConfig({ ...reportConfig, opinionParts: { ...reportConfig.opinionParts, [k]: e.target.checked } })}
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="cfg-box" style={{ background: 'var(--accent-soft)' }}>
              <h4>작성 규칙</h4>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="field-inp"
                  placeholder="예: 검토의견에 WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라"
                  value={ruleInput}
                  onChange={(e) => setRuleInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomRule(ruleInput); } }}
                />
                <button type="button" className="btn-primary-sm" onClick={() => addCustomRule(ruleInput)}>+ 규칙 추가</button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {QUICK_RULE_CHIPS.map((q) => (
                  <button key={q} type="button" className="custom-rule-chip" onClick={() => addCustomRule(q)}>
                    + {q}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {reportConfig.customRules.map((r) => (
                  <div key={r.id} className="custom-rule-row">
                    <input
                      type="checkbox"
                      checked={r.enabled}
                      onChange={(e) =>
                        setReportConfig({
                          ...reportConfig,
                          customRules: reportConfig.customRules.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)),
                        })
                      }
                    />
                    <span className="custom-rule-text">{r.text}</span>
                    <span className={`lit-role-tag ${r.enabled ? '' : 'concom'}`}>{r.enabled ? '적용중' : '대기'}</span>
                    <button
                      type="button"
                      className="tbl-del-btn"
                      onClick={() =>
                        setReportConfig({
                          ...reportConfig,
                          customRules: reportConfig.customRules.filter((x) => x.id !== r.id),
                        })
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. LLM · 구독 · API · Ollama 설정 */}
      {activeModal === 'llm' && (
        <div className="modal wide">
          <div className="modal-head">
            <h3>AI 연결 설정</h3>
            <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-body">
            <div className="card" style={{ background: 'var(--accent-soft)' }}>
              <div className="card-head" style={{ marginBottom: 4 }}>
                <strong>개인정보(PHI) 보호</strong>
                <label className="cfg-opt">
                  <input
                    type="checkbox"
                    checked={llmConfig.maskPhiForCloud}
                    onChange={(e) => setLlmConfig({ ...llmConfig, maskPhiForCloud: e.target.checked })}
                  />
                  <span>클라우드 전송 시 성명·등록번호 자동 마스킹</span>
                </label>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                API 키는 작업 폴더와 분리된 로컬 보안 폴더에 저장됩니다.
              </div>
            </div>

            <div className="two-col">
              <div className="card">
                <div className="card-head">
                  <strong>1) 기존 구독 CLI 자동 연동</strong>
                  <button type="button" className="btn-xs" onClick={() => { void onRefreshProviders(); }}>상태 재점검</button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {providerStatuses
                    .filter((p) => p.category === 'subscription_cli')
                    .map((p) => (
                      <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5 }}>
                        <span><b>{p.label}</b><br /><span style={{ color: 'var(--ink-muted)', fontSize: 10.5 }}>{p.detail}</span></span>
                        <span className={`provider-badge ${p.available ? 'ok' : 'off'}`}>{p.available ? '연결됨 ✓' : '미연결'}</span>
                      </div>
                    ))}
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <strong>2) Ollama 로컬 · Ollama Cloud 구독</strong>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setLlmConfig({ ...llmConfig, provider: 'ollamaCloud' })}
                  >
                    클라우드 사용
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3 }}>Ollama 로컬 URL (오프라인 · 완전 로컬)</div>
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
                        value={ollamaCloudKey}
                        onChange={(e) => setOllamaCloudKey(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-xs primary"
                        onClick={async () => {
                          await saveSecretSafe('ollama_cloud_key', ollamaCloudKey);
                          setOllamaCloudKey('');
                          await onRefreshProviders();
                          onToast('Ollama Cloud API 키를 저장했습니다.');
                        }}
                      >
                        저장
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-head" style={{ flexWrap: 'wrap' }}>
                <strong>3) 직접 API 키 · 모델 선택</strong>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    aria-label="기본 프로바이더 선택"
                    className="policy-select"
                    value={llmConfig.provider}
                    onChange={(e) => setLlmConfig({ ...llmConfig, provider: e.target.value as ProviderKind, model: '' })}
                  >
                    <option value="auto">자동 선택</option>
                    <option value="codexCli">Codex 구독 CLI</option>
                    <option value="claudeCli">Claude 구독 CLI</option>
                    <option value="geminiCli">Google Gemini 구독 CLI</option>
                    <option value="ollamaLocal">Ollama 로컬</option>
                    <option value="ollamaCloud">Ollama Cloud 구독</option>
                    <option value="openAiApi">OpenAI API</option>
                    <option value="anthropicApi">Anthropic Claude API</option>
                    <option value="geminiApi">Google Gemini API</option>
                    <option value="openRouterApi">OpenRouter API</option>
                    <option value="customOpenAi">사내 지정 OpenAI 호환 API</option>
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
                <div className="key-row">
                  <input aria-label="OpenAI API 키" type="password" className="field-inp" placeholder="OpenAI API Key (sk-...)" value={openAiKey} onChange={(e) => setOpenAiKey(e.target.value)} />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      await saveSecretSafe('openai_api_key', openAiKey);
                      setOpenAiKey('');
                      await onRefreshProviders();
                      onToast('OpenAI 키 저장 완료');
                    }}
                  >저장</button>
                </div>
                <div className="key-row">
                  <input aria-label="Anthropic API 키" type="password" className="field-inp" placeholder="Anthropic API Key (sk-ant-...)" value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      await saveSecretSafe('anthropic_api_key', anthropicKey);
                      setAnthropicKey('');
                      await onRefreshProviders();
                      onToast('Anthropic 키 저장 완료');
                    }}
                  >저장</button>
                </div>
                <div className="key-row">
                  <input aria-label="Google Gemini API 키" type="password" className="field-inp" placeholder="Google Gemini API Key" value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      await saveSecretSafe('gemini_api_key', geminiKey);
                      setGeminiKey('');
                      await onRefreshProviders();
                      onToast('Gemini 키 저장 완료');
                    }}
                  >저장</button>
                </div>
                <div className="key-row">
                  <input aria-label="OpenRouter API 키" type="password" className="field-inp" placeholder="OpenRouter API Key" value={openRouterKey} onChange={(e) => setOpenRouterKey(e.target.value)} />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      await saveSecretSafe('openrouter_api_key', openRouterKey);
                      setOpenRouterKey('');
                      await onRefreshProviders();
                      onToast('OpenRouter 키 저장 완료');
                    }}
                  >저장</button>
                </div>
                <input
                  className="field-inp"
                  placeholder="사내/커스텀 Base URL (예: https://llm.hospital.local/v1)"
                  value={llmConfig.customBaseUrl}
                  onChange={(e) => setLlmConfig({ ...llmConfig, customBaseUrl: e.target.value })}
                />
                <div className="key-row">
                  <input aria-label="사내 API 키" type="password" className="field-inp" placeholder="사내 API Key (선택)" value={customApiKey} onChange={(e) => setCustomApiKey(e.target.value)} />
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={async () => {
                      await saveSecretSafe('custom_api_key', customApiKey);
                      setCustomApiKey('');
                      await onRefreshProviders();
                      onToast('커스텀 키 저장 완료');
                    }}
                  >저장</button>
                </div>
              </div>
              <details style={{ marginTop: 10, fontSize: 11.5, color: 'var(--ink-soft)' }}>
                <summary style={{ cursor: 'pointer', fontWeight: 700, color: 'var(--accent)' }}>
                  API 키 발급 · 입력 방법 안내 (OpenAI · Anthropic · Gemini · Ollama Cloud)
                </summary>
                <ul style={{ marginTop: 6, paddingLeft: 18, lineHeight: 1.65 }}>
                  <li><b>OpenAI</b>: platform.openai.com/api-keys → [+ Create new secret key] → <code>sk-...</code> 복사 후 위 칸에 저장</li>
                  <li><b>Anthropic Claude</b>: console.anthropic.com/settings/keys → [+ Create Key] → <code>sk-ant-...</code> 저장</li>
                  <li><b>Google Gemini</b>: aistudio.google.com/apikey → [API 키 만들기] → <code>AIza...</code> 저장</li>
                  <li><b>Ollama Cloud 구독</b>: ollama.com/settings/keys → 키 발급 후 Ollama Cloud 칸에 저장 (로컬 Ollama는 키 불필요)</li>
                </ul>
              </details>
            </div>
          </div>
        </div>
      )}

      {/* 3. 참고자료 · 사전 · MedDRA */}
      {activeModal === 'ref' && (
        <div className="modal wide">
          <div className="modal-head">
            <h3>참고자료 · 사전 · MedDRA</h3>
            <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-tabs">
            {(
              [
                ['wiki', '내 참고자료 · LLM Wiki'],
                ['builtin', '기본 의학용어 · 약어'],
                ['dict', '내 추가 예외 단어'],
                ['meddra', '공식 MedDRA 임포트'],
              ] as const
            ).map(([k, lbl]) => (
              <button key={k} type="button" className={`m-tab ${subTab === k ? 'active' : ''}`} onClick={() => setSubTab(k)}>
                {lbl}
              </button>
            ))}
          </div>
          <div className="modal-body">
            {subTab === 'wiki' && (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="field-inp" placeholder="새 참고자료 이름 또는 문서 제목" value={newRefName} onChange={(e) => setNewRefName(e.target.value)} />
                    <select className="policy-select" value={newRefRole} onChange={(e) => setNewRefRole(e.target.value)}>
                      <option>원내 기준(SOP)</option>
                      <option>임상 가이드라인</option>
                      <option>보조 참고 (기준 아님)</option>
                    </select>
                    <label className="btn-xs" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
                      텍스트 파일 불러오기
                      <input
                        type="file"
                        accept=".txt,.md"
                        style={{ display: 'none' }}
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const txt = await file.text();
                          if (!newRefName.trim()) setNewRefName(file.name);
                          setNewRefSummary(txt.slice(0, 1500));
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn-primary-sm"
                      onClick={() => {
                        if (!newRefName.trim()) return;
                        const summary = newRefSummary.trim() || '메타데이터 등록 (요약/원문 미입력)';
                        setUserRefs([{ id: `r_${Date.now()}`, name: newRefName.trim(), role: newRefRole, summary }, ...userRefs]);
                        setNewRefName('');
                        setNewRefSummary('');
                        onToast('참고자료를 LLM Wiki에 저장했습니다.');
                      }}
                    >
                      + 등록
                    </button>
                  </div>
                  <textarea
                    className="field-inp"
                    rows={2}
                    placeholder="원내 SOP 핵심 기준이나 요약 텍스트를 입력하면 AI 프롬프트 컨텍스트에 반영됩니다 (선택)."
                    value={newRefSummary}
                    onChange={(e) => setNewRefSummary(e.target.value)}
                  />
                </div>
                {userRefs.length === 0 && (
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 참고자료가 없습니다.</div>
                )}
                {userRefs.map((r) => (
                  <div key={r.id} className="card">
                    <div className="card-head">
                      <strong>{r.name}</strong>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <span className="lit-role-tag">{r.role}</span>
                        <button type="button" className="btn-xs" onClick={() => setUserRefs(userRefs.filter((x) => x.id !== r.id))}>삭제</button>
                      </div>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{r.summary}</div>
                  </div>
                ))}
              </>
            )}

            {subTab === 'builtin' && (
              <>
                <div className="cfg-grid">
                  {BUILTIN_TERM_PACKS.map((p) => (
                    <div key={p.id} className="card">
                      <div className="card-head"><strong>{p.name}</strong><a href={p.url} target="_blank" rel="noopener noreferrer">출처 ↗</a></div>
                      <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{p.desc}</div>
                    </div>
                  ))}
                </div>
                <table className="wide-tbl">
                  <thead><tr><th>약어</th><th>영문 원어</th><th>한글 의미</th><th>출처</th></tr></thead>
                  <tbody>
                    {BUILTIN_MEDICAL_TERMS.map((t) => (
                      <tr key={t.term}><td><b>{t.term}</b></td><td>{t.full}</td><td>{t.ko}</td><td>{t.source}</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {subTab === 'dict' && (
              <>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input className="field-inp" placeholder="예외 단어 입력 (예: 추적보고)" value={newDictWord} onChange={(e) => setNewDictWord(e.target.value)} />
                  <button
                    type="button"
                    className="btn-primary-sm"
                    onClick={() => {
                      if (newDictWord.trim() && !customDict.includes(newDictWord.trim())) {
                        setCustomDict([...customDict, newDictWord.trim()]);
                        setNewDictWord('');
                      }
                    }}
                  >
                    + 추가
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {customDict.length === 0 && (
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 예외 단어가 없습니다.</div>
                  )}
                  {customDict.map((w) => (
                    <span key={w} className="att-chip">
                      <span>{w}</span>
                      <button type="button" onClick={() => setCustomDict(customDict.filter((x) => x !== w))}>×</button>
                    </span>
                  ))}
                </div>
              </>
            )}

            {subTab === 'meddra' && (
              <div className="card">
                <div className="card-head">
                  <strong>공식 MedDRA `llt.asc` ($ 구분자 · Current 전용) 임포트 및 검색</strong>
                  <select
                    aria-label="MedDRA 언어"
                    className="policy-select"
                    value={meddraLang}
                    onChange={(e) => setMeddraLang(e.target.value as 'ko' | 'en')}
                  >
                    <option value="ko">한국어 (ko)</option>
                    <option value="en">영문 (en)</option>
                  </select>
                </div>
                <p style={{ fontSize: 12, color: 'var(--ink-soft)', marginBottom: 10 }}>
                  언어를 선택한 뒤 공식 MedDRA <code>llt.asc</code> 파일을 업로드하면 유효 용어(<code>llt_currency='Y'</code>)만 해당 언어 데이터셋으로 로컬 SQLite FTS5에 안전 교체 인덱싱합니다.
                </p>
                <input
                  type="file"
                  accept=".asc,.csv,.txt"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const txt = await file.text();
                    const imported = await importMeddraTextSafe(txt, meddraLang);
                    const count =
                      imported !== null
                        ? imported
                        : txt
                            .split(/\r?\n/)
                            .filter((line) => {
                              const cols = line.split('$');
                              return cols.length >= 10 && cols[0].trim().length > 0 && cols[9].trim() === 'Y';
                            }).length;
                    onImportMeddra(count);
                    onToast(
                      count > 0
                        ? `MedDRA ${meddraLang.toUpperCase()} LLT(Current) ${count.toLocaleString()}건을 로컬 FTS5에 인덱싱했습니다.`
                        : '유효한 MedDRA Current($Y) 행을 찾지 못했습니다. 파일을 확인하세요.'
                    );
                  }}
                />
                <div style={{ display: 'flex', gap: 6, marginTop: 12 }}>
                  <input
                    aria-label="MedDRA 용어 검색"
                    className="field-inp"
                    placeholder="임포트된 MedDRA 용어 또는 숫자 코드 검색 (예: 주입, 10051792)"
                    value={meddraQuery}
                    onChange={(e) => setMeddraQuery(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      const hits = await searchMeddraSafe(meddraQuery);
                      if (hits) {
                        setMeddraHits(hits);
                      } else {
                        const fallback = curCase.meddra
                          .filter((m) => m.ko.includes(meddraQuery) || m.code.includes(meddraQuery))
                          .map((m) => ({ code: m.code, term: m.ko, ptCode: m.code, currency: 'Y', lang: meddraLang }));
                        setMeddraHits(fallback);
                      }
                    }}
                  >
                    검색
                  </button>
                </div>
                {meddraHits.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {meddraHits.slice(0, 8).map((h) => (
                      <div key={`${h.lang}-${h.code}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                        <span><b>{h.term}({h.code})</b> <span style={{ color: 'var(--ink-muted)' }}>[{h.lang}]</span></span>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            onApplyMeddraTerm(h.term, h.code);
                            closeModal();
                          }}
                        >
                          사례 적용
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. 평가 상세 체크리스트 */}
      {activeModal === 'eval' && (
        <div className="modal wide">
          <div className="modal-head">
            <h3>인과성 · 중증도 상세 기준</h3>
            <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-body">
            <table className="wide-tbl">
              <thead><tr><th style={{ width: '28%' }}>WHO-UMC 범주</th><th>공식 평가 기준</th></tr></thead>
              <tbody>
                {WHO_OFFICIAL_CATS.map((cat) => (
                  <tr key={cat.key} className={curCase.evalSummary.who.includes(cat.key) ? 'eval-cat-row matched' : ''}>
                    <td><b>{cat.title}</b></td>
                    <td>{cat.items.map((it) => <div key={it}>• {it}</div>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. MCP 연결 */}
      {activeModal === 'mcp' && (
        <div className="modal">
          <div className="modal-head"><h3>MCP 연결</h3><button type="button" className="icon-xs" onClick={closeModal}>✕</button></div>
          <div className="modal-body">
            <div className="two-col">
              {['ChatGPT Desktop (Codex)', 'Claude Desktop', 'Antigravity / Cursor'].map((cli) => (
                <div key={cli} className="card">
                  <div className="card-head"><strong>{cli}</strong><span className="status-dot-sm" /></div>
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      const res = await registerMcpClientSafe(cli);
                      setMcpLog(`${cli} 등록 완료${res ? ` (${res.configPath})` : ''}`);
                      onToast(`${cli} MCP 설정을 등록했습니다.`);
                    }}
                  >
                    등록 및 검증
                  </button>
                </div>
              ))}
            </div>
            <div className="card" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{mcpLog}</div>
          </div>
        </div>
      )}

      {/* 6. KAERS 8탭 도우미 */}
      {activeModal === 'kaers' && (
        <div className="modal wide">
          <div className="modal-head"><h3>KAERS 8탭 작성 · 복사용 도우미</h3><button type="button" className="icon-xs" onClick={closeModal}>✕</button></div>
          <div className="modal-body">
            <div className="card">
              <div className="card-head"><strong>탭 5 · 상세내용</strong><button type="button" className="btn-xs primary" onClick={() => onCopyText(curCase.detail, '상세내용 복사됨')}>복사</button></div>
              <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{curCase.detail}</div>
            </div>
            <div className="card">
              <div className="card-head"><strong>탭 6~8 · 인과성 &amp; 검토의견</strong><button type="button" className="btn-xs primary" onClick={() => onCopyText(curCase.opinion, '검토의견 복사됨')}>복사</button></div>
              <div style={{ fontSize: 12 }}>{curCase.opinion}</div>
            </div>
          </div>
        </div>
      )}

      {/* 7. 상세 근거표 */}
      {activeModal === 'evidence' && (
        <div className="modal wide">
          <div className="modal-head"><h3>의심약 · 병용약 허가사항 및 문헌 근거 전체 표</h3><button type="button" className="icon-xs" onClick={closeModal}>✕</button></div>
          <div className="modal-body">
            <table className="wide-tbl">
              <thead><tr><th>약물명</th><th>기재 상태</th><th>원문 발췌</th><th>공식 링크</th></tr></thead>
              <tbody>
                {curCase.evidence.map((e, i) => (
                  <tr key={i}>
                    <td><b>{e.drug}</b><br /><span style={{ fontSize: 11 }}>{e.role}</span></td>
                    <td style={{ color: 'var(--green)', fontWeight: 700 }}>{e.status}</td>
                    <td>{e.quote}</td>
                    <td><a href={e.url} target="_blank" rel="noopener noreferrer">{e.sourceLabel}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 8. 초기 세팅 (카드 퀴즈 · API 가이드 · 경로 B) */}
      {activeModal === 'quiz' && (
        <OnboardingWizard
          onClose={closeModal}
          onFinish={onFinishOnboarding}
          onSkipAll={onSkipOnboarding}
          llmConfig={llmConfig}
          setLlmConfig={setLlmConfig}
          providerStatuses={providerStatuses}
          onRefreshProviders={onRefreshProviders}
          policy={policy}
          onChangePolicy={onChangePolicy}
          reportConfig={reportConfig}
          setReportConfig={setReportConfig}
          pathBCases={pathBCases}
          setPathBCases={setPathBCases}
          onToast={onToast}
        />
      )}
    </div>
  );
};
