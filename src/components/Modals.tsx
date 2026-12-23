import React, { useEffect, useRef, useState } from 'react';
import { type AppUpdateInfo } from '../services/tauri/settings';
import { type MeddraStatus } from '../services/tauri/meddra';
import type { AdrCase, DeskTheme, EvalTab, LlmConfig, PathBCase, PolicyMode, ProviderStatus, ReportConfig, UiSettings, UserRefItem, WritingSettings } from '../types/adr';

import type { LongTextRuleExtractionResult } from '../utils/ruleSuggestion';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import type { SettingsMode, SettingsTab, EvaluationProfileDraft } from './modals/SettingsModal';
export type { SettingsMode, SettingsTab, EvaluationProfileDraft } from './modals/SettingsModal';
import { SettingsModal } from './modals/SettingsModal';
import { EvaluationModal } from './modals/EvaluationModal';
import { TimelineModal } from './modals/TimelineModal';
import { EvidenceModal } from './modals/EvidenceModal';
import { KaersModal } from './modals/KaersModal';

export interface ModalsProps {
  onUpdateAvailable: (update: AppUpdateInfo) => void;
  activeModal: string | null;
  evalTab: EvalTab;
  setEvalTab: (t: EvalTab) => void;
  settingsMode: SettingsMode;
  setSettingsMode: (m: SettingsMode) => void;
  settingsTab: SettingsTab;
  setSettingsTab: (t: SettingsTab) => void;
  subTab: string;
  setSubTab: (t: string) => void;
  closeModal: () => void;
  onFinishOnboarding: () => void;
  curCase: AdrCase;
  policy: PolicyMode;
  onChangePolicy: (p: PolicyMode) => void;
  onApplyEvaluationConfig: (draft: EvaluationProfileDraft) => void;
  onExtractRulesFromLongText?: (params: {
    sourceText: string;
    existingCriteria?: string;
    existingStyleRules?: string[];
    signal?: AbortSignal;
  }) => Promise<LongTextRuleExtractionResult & { error?: string }>;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  writingSettings?: WritingSettings;
  caseRules?: readonly string[];
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  onToggleEnabledProvider?: (id: string, enable: boolean) => Promise<void> | void;
  providerStatuses: ProviderStatus[];
  onRefreshProviders: (overrideCfg?: LlmConfig) => Promise<void>;
  customDict: string[];
  setCustomDict: (next: string[]) => void;
  userRefs: UserRefItem[];
  setUserRefs: (next: UserRefItem[]) => void;
  pathBCases: PathBCase[];
  setPathBCases: (next: PathBCase[]) => void;
  meddraStatus?: MeddraStatus;
  onRefreshMeddraStatus?: () => Promise<MeddraStatus | null>;
  onImportMeddra: (lang: 'ko' | 'en', count: number) => void;
  onApplyMeddraTerm: (term: string, code: string) => void;
  onCopyText: (txt: string, msg: string) => void;
  onUpdateEvalSummary?: (patch: Partial<AdrCase['evalSummary']>, silent?: boolean) => void;
  onToast: (msg: string) => void;
  onOpenPhiPreview?: () => void;
  uiSettings?: UiSettings;
  onUpdateUiSettings?: (next: UiSettings) => void;
  theme?: DeskTheme;
  onUpdateTheme?: (next: DeskTheme) => void;
  reviewVerification?: ReviewVerificationSummary | null;
}

export const Modals: React.FC<ModalsProps> = ({
  activeModal, closeModal, curCase, evalTab, setEvalTab, onUpdateEvalSummary, onToast, onCopyText, reviewVerification,
  ...settingsProps
}) => {
  const [selectedTimelineIdx, setSelectedTimelineIdx] = useState<number | null>(null);

  useEffect(() => {
    setSelectedTimelineIdx(null);
  }, [activeModal, curCase.id]);

  const settingsActive = Boolean(activeModal && ['settings', 'llm', 'quiz', 'reportConfig', 'rules', 'ref', 'mcp'].includes(activeModal));
  const composingRef = useRef(false);

  // Closing or switching a modal tears down any composition that was in
  // progress; a plain re-render with the same modal must keep it.
  useEffect(() => {
    composingRef.current = false;
  }, [activeModal]);

  // Modals owns the Escape listener for every modal, including SettingsModal.
  // The latter stays mounted while another modal is open to keep its local
  // draft state, so it must not register a second listener.
  useEffect(() => {
    if (!activeModal) return;
    const onCompositionStart = () => { composingRef.current = true; };
    const onCompositionEnd = () => { composingRef.current = false; };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || composingRef.current || e.keyCode === 229) return;
      e.preventDefault();
      closeModal();
    };
    window.addEventListener('compositionstart', onCompositionStart, true);
    window.addEventListener('compositionend', onCompositionEnd, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('compositionstart', onCompositionStart, true);
      window.removeEventListener('compositionend', onCompositionEnd, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeModal, closeModal]);

  if (!activeModal) return null;

  return (
    <>
      <SettingsModal activeModal={activeModal} closeModal={closeModal} curCase={curCase} evalTab={evalTab} setEvalTab={setEvalTab} onCopyText={onCopyText} onUpdateEvalSummary={onUpdateEvalSummary} onToast={onToast} {...settingsProps} />
      {!settingsActive && (
    <div className="modal-backdrop open" onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}>
      {activeModal === 'eval' && (
        <EvaluationModal curCase={curCase} evalTab={evalTab} setEvalTab={setEvalTab} onUpdateEvalSummary={onUpdateEvalSummary} onToast={onToast} onClose={closeModal} />
      )}
      {activeModal === 'timeline' && (
        <TimelineModal curCase={curCase} selectedTimelineIdx={selectedTimelineIdx} setSelectedTimelineIdx={setSelectedTimelineIdx} onClose={closeModal} />
      )}
      {activeModal === 'evidence' && <EvidenceModal curCase={curCase} onClose={closeModal} />}
      {activeModal === 'kaers' && <KaersModal curCase={curCase} reportConfig={settingsProps.reportConfig} reviewVerification={reviewVerification} onCopyText={onCopyText} onClose={closeModal} />}
    </div>
      )}
    </>
  );
};
