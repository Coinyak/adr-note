import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  APP_FALLBACK_VERSION,
  checkAppUpdateSafe,
  checkMfdsApisSafe,
  hasSecretSafe,
  type AppUpdateStatus,
} from '../../services/tauri/settings';
import type { MeddraStatus } from '../../services/tauri/meddra';
import { DEFAULT_UI_SETTINGS } from '../../utils/aiEffects';
import { UpdateSettings } from '../AppUpdate';
import { MedicalApiSettings } from '../MedicalApiSettings';
import type { ModalsProps } from '../Modals';
import { OnboardingWizard } from '../OnboardingWizard';
import { UiUxSettingsTab } from '../UiUxSettingsTab';
import { AiSettingsPanel } from './settings/AiSettingsPanel';
import { EvaluationSettingsPanel } from './settings/EvaluationSettingsPanel';
import { McpSettingsPanel } from './settings/McpSettingsPanel';
import { ReferenceMeddraPanel } from './settings/ReferenceMeddraPanel';
import {
  createSecretKeyHandlers,
  type EvaluationProfileDraft,
  type SettingsMode,
  type SettingsTab,
} from './settings/settingsUtils';
import { useAiConnectionState } from './settings/useAiConnectionState';
import { useEvaluationSettingsState } from './settings/useEvaluationSettingsState';
import { useReferenceMeddraState } from './settings/useReferenceMeddraState';

export type { EvaluationProfileDraft, SettingsMode, SettingsTab };

const EMPTY_MEDDRA_STATUS: MeddraStatus = { koCount: 0, enCount: 0, totalCount: 0 };

export const SettingsModal: React.FC<ModalsProps> = ({
  onUpdateAvailable,
  activeModal,
  settingsMode,
  setSettingsMode,
  settingsTab,
  setSettingsTab,
  subTab,
  setSubTab,
  closeModal,
  onFinishOnboarding,
  curCase,
  policy,
  onChangePolicy,
  onApplyEvaluationConfig,
  onExtractRulesFromLongText,
  reportConfig,
  setReportConfig,
  writingSettings,
  caseRules,
  llmConfig,
  setLlmConfig,
  onToggleEnabledProvider,
  providerStatuses,
  onRefreshProviders,
  customDict,
  setCustomDict,
  userRefs,
  setUserRefs,
  pathBCases,
  setPathBCases,
  meddraStatus = EMPTY_MEDDRA_STATUS,
  onRefreshMeddraStatus,
  onImportMeddra,
  onApplyMeddraTerm,
  onToast,
  onOpenPhiPreview,
  uiSettings = DEFAULT_UI_SETTINGS,
  onUpdateUiSettings,
  theme = 'clean',
  onUpdateTheme,
}) => {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [dataGoKrKey, setDataGoKrKey] = useState('');
  const [openFdaKey, setOpenFdaKey] = useState('');
  const [ncbiKey, setNcbiKey] = useState('');
  const [medApiStatus, setMedApiStatus] = useState({
    dataGoKr: false,
    openFda: false,
    ncbi: false,
  });
  const [appVersionStatus, setAppVersionStatus] = useState<AppUpdateStatus | null>(null);
  const [mcpLog, setMcpLog] = useState('등록 상태는 이 화면에서 확인할 수 없습니다.');

  const isSettingsOpen = activeModal === 'settings' || activeModal === 'llm' || activeModal === 'quiz';
  const effectiveSettingsMode: SettingsMode =
    activeModal === 'quiz' ? 'card' : activeModal === 'llm' ? 'detailed' : settingsMode;
  const isReportPanelVisible =
    activeModal === 'rules' ||
    activeModal === 'reportConfig' ||
    (isSettingsOpen && effectiveSettingsMode === 'detailed' && settingsTab === 'report');
  const isMeddraPanelVisible =
    (activeModal === 'ref' || (isSettingsOpen && effectiveSettingsMode === 'detailed' && settingsTab === 'ref')) &&
    subTab === 'meddra';
  const isAiPanelActive =
    isSettingsOpen &&
    effectiveSettingsMode === 'detailed' &&
    (settingsTab === 'ai' || activeModal === 'llm');

  const evaluationState = useEvaluationSettingsState({
    activeModal,
    isReportPanelVisible,
    curCase,
    reportConfig,
    setReportConfig,
    onApplyEvaluationConfig,
    onExtractRulesFromLongText,
    onToast,
  });

  const aiState = useAiConnectionState({
    isAiPanelActive,
    llmConfig,
    setLlmConfig,
    onToggleEnabledProvider,
    providerStatuses,
    onRefreshProviders,
    onToast,
  });

  const referenceState = useReferenceMeddraState({
    isMeddraPanelVisible,
    curCase,
    onRefreshMeddraStatus,
    onImportMeddra,
    onToast,
  });

  const refreshMedApiStatus = useCallback(async () => {
    const [d, f, n] = await Promise.all([
      hasSecretSafe('data_go_kr_api_key').catch(() => false),
      hasSecretSafe('openfda_api_key').catch(() => false),
      hasSecretSafe('ncbi_pubmed_api_key').catch(() => false),
    ]);
    if (mountedRef.current) {
      setMedApiStatus({ dataGoKr: d, openFda: f, ncbi: n });
    }
  }, []);

  const { saveKeyWithToast, removeKeyWithToast } = createSecretKeyHandlers(
    onToast,
    () => mountedRef.current,
  );

  useEffect(() => {
    if (!isSettingsOpen || effectiveSettingsMode !== 'detailed') return;
    let active = true;
    void checkAppUpdateSafe()
      .then((res) => {
        if (active) setAppVersionStatus(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isSettingsOpen, effectiveSettingsMode]);

  useEffect(() => {
    if (isSettingsOpen && effectiveSettingsMode === 'detailed' && settingsTab === 'medicalApi') {
      refreshMedApiStatus().catch(() => {});
    }
  }, [effectiveSettingsMode, isSettingsOpen, refreshMedApiStatus, settingsTab]);

  if (!activeModal) return null;
  if (!isSettingsOpen && !['reportConfig', 'rules', 'ref', 'mcp'].includes(activeModal)) return null;

  const renderReportPanel = () => (
    <EvaluationSettingsPanel
      state={evaluationState}
      curCase={curCase}
      policy={policy}
      onChangePolicy={onChangePolicy}
      onApplyEvaluationConfig={onApplyEvaluationConfig}
      reportConfig={reportConfig}
      setReportConfig={setReportConfig}
      writingSettings={writingSettings}
      caseRules={caseRules}
      onToast={onToast}
    />
  );

  const renderRefBody = () => (
    <ReferenceMeddraPanel
      subTab={subTab}
      state={referenceState}
      userRefs={userRefs}
      setUserRefs={setUserRefs}
      customDict={customDict}
      setCustomDict={setCustomDict}
      meddraStatus={meddraStatus}
      onApplyMeddraTerm={onApplyMeddraTerm}
      closeModal={closeModal}
      onToast={onToast}
    />
  );

  return (
    <div
      className={`modal-backdrop open ${isSettingsOpen && effectiveSettingsMode === 'card' ? 'onboarding-backdrop' : ''}`}
      onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}
    >
      {isSettingsOpen && effectiveSettingsMode === 'card' && (
        <OnboardingWizard
          onClose={closeModal}
          onFinish={onFinishOnboarding}
          onSwitchToDetailed={() => setSettingsMode('detailed')}
          llmConfig={llmConfig}
          setLlmConfig={setLlmConfig}
          providerStatuses={providerStatuses}
          onRefreshProviders={onRefreshProviders}
          onLoginCodex={aiState.connectCodex}
          policy={policy}
          onChangePolicy={onChangePolicy}
          reportConfig={reportConfig}
          setReportConfig={setReportConfig}
          pathBCases={pathBCases}
          setPathBCases={setPathBCases}
          onToast={onToast}
        />
      )}

      {isSettingsOpen && effectiveSettingsMode === 'detailed' && (
        <div className="modal wide" data-testid="detailed-settings-modal">
          <div className="modal-head">
            <h3>설정</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className="settings-mode-switch" role="tablist" aria-label="설정 보기 방식">
                <button
                  type="button"
                  className="settings-mode-btn"
                  onClick={() => setSettingsMode('card')}
                >
                  간편 설정 (카드형)
                </button>
                <button
                  type="button"
                  className="settings-mode-btn active"
                  onClick={() => setSettingsMode('detailed')}
                >
                  자세한 설정
                </button>
              </div>
              <button type="button" className="icon-xs" aria-label="설정 닫기" onClick={closeModal}>✕</button>
            </div>
          </div>

          <div className="modal-tabs">
            {(
              [
                ['ai', 'AI · 모델'],
                ['medicalApi', '공공데이터 · 의학 API'],
                ['report', '평가 방식 · 규칙'],
                ['uiux', '화면 · UI/UX'],
                ['ref', '참고자료 · MedDRA'],
                ['mcp', '다른 앱에서 사용 (MCP)'],
                ['update', '업데이트'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`m-tab ${settingsTab === k ? 'active' : ''}`}
                onClick={() => setSettingsTab(k)}
              >
                {lbl}
              </button>
            ))}
          </div>

          {settingsTab === 'ref' && (
            <div className="modal-tabs" style={{ background: 'var(--panel)' }}>
              {(
                [
                  ['wiki', '내 참고자료'],
                  ['builtin', '기본 의학용어 · 약어'],
                  ['dict', '예외 단어'],
                  ['meddra', '공식 MedDRA 임포트'],
                ] as const
              ).map(([k, lbl]) => (
                <button key={k} type="button" className={`m-tab ${subTab === k ? 'active' : ''}`} onClick={() => setSubTab(k)}>
                  {lbl}
                </button>
              ))}
            </div>
          )}

          <div className="modal-body">
            {settingsTab === 'ai' && (
              <AiSettingsPanel
                state={aiState}
                llmConfig={llmConfig}
                setLlmConfig={setLlmConfig}
                providerStatuses={providerStatuses}
                onRefreshProviders={onRefreshProviders}
                onOpenPhiPreview={onOpenPhiPreview}
                onToast={onToast}
              />
            )}
            {settingsTab === 'medicalApi' && (
              <MedicalApiSettings
                dataGoKr={{ value: dataGoKrKey, setValue: setDataGoKrKey, connected: medApiStatus.dataGoKr }}
                openFda={{ value: openFdaKey, setValue: setOpenFdaKey, connected: medApiStatus.openFda }}
                ncbi={{ value: ncbiKey, setValue: setNcbiKey, connected: medApiStatus.ncbi }}
                saveKey={saveKeyWithToast}
                removeKey={removeKeyWithToast}
                refreshStatus={refreshMedApiStatus}
                onCheckMfdsApis={checkMfdsApisSafe}
              />
            )}
            {settingsTab === 'report' && renderReportPanel()}
            {settingsTab === 'uiux' && (
              <UiUxSettingsTab
                uiSettings={uiSettings}
                onChangeUiSettings={(next) => onUpdateUiSettings?.(next)}
                theme={theme}
                onChangeTheme={(next) => onUpdateTheme?.(next)}
              />
            )}
            {settingsTab === 'ref' && renderRefBody()}
            {settingsTab === 'mcp' && <McpSettingsPanel onToast={onToast} mcpLog={mcpLog} setMcpLog={setMcpLog} />}
            {settingsTab === 'update' && <UpdateSettings onAvailable={onUpdateAvailable} />}
          </div>
          <div className="settings-version-footer" data-testid="settings-version-footer">
            <span>
              현재 버전: <b>ADR Note v{appVersionStatus?.currentVersion || APP_FALLBACK_VERSION}</b>
              {' · '}
              마지막 업데이트: {appVersionStatus?.installedAt || '설치 버전에서 확인 가능'}
            </span>
            {settingsTab !== 'update' && (
              <button type="button" className="btn-xs" onClick={() => setSettingsTab('update')}>
                업데이트 확인
              </button>
            )}
          </div>
        </div>
      )}

      {(activeModal === 'reportConfig' || activeModal === 'rules') && (
        <div className="modal wide" id="modalReportConfig">
          <div className="modal-head">
            <h3>평가 방식 · 규칙</h3>
            <button type="button" className="icon-xs" aria-label="설정 닫기" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-body">{renderReportPanel()}</div>
        </div>
      )}

      {activeModal === 'ref' && (
        <div className="modal wide">
          <div className="modal-head">
            <h3>참고자료 · 사전 · MedDRA</h3>
            <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-tabs">
            {(
              [
                ['wiki', '내 참고자료'],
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
          <div className="modal-body">{renderRefBody()}</div>
        </div>
      )}
    </div>
  );
};
