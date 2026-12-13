import { isClarificationJudgmentRequest } from './domain/chatActions';
import { evaluateCausalitySafe } from './services/tauri/clinical';
import { loadCasesSafe, saveStyleRulesSafe } from './services/tauri/save';
import { EditQuestionsCard } from './components/EditQuestionsCard';
import { applyClarificationPreview } from './workspace/clarificationApply';
import { markClarificationNotApplicable, markClarificationUnknown, normalizeClarificationQuestions, setClarificationAnswer } from './workspace/clarification';
import { applyWritingDraftWithClarifications } from './workspace/writingDraft';
import { reviewOpenQuestions, appliedClarificationAnswerIds, clarificationBasis, reviewClarificationGaps } from './workspace/reviewSnapshot';
import { useChatThreads } from './workspace/useChatThreads';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useCaseWorkspace } from './workspace/useCaseWorkspace';
import { useCaseEvidence } from './workspace/useCaseEvidence';
import { readSettingsBundle, useAppSettings } from './workspace/useAppSettings';
import { useOpinionStyleRules } from './workspace/useOpinionStyleRules';
import { useAiWorkflow, type PendingMascotWork } from './workspace/useAiWorkflow';
import { usePhiGate } from './workspace/usePhiGate';
import { buildPairEvalsForCase, drugNameMatches, representativePairForPanel } from './workspace/pairEvaluation';
import { UpdatePrompt } from './components/AppUpdate';
import { A4Workspace } from './components/A4Workspace';
import { ChatPane } from './components/ChatPane';
import { HomeLibrary } from './components/HomeLibrary';
import { Modals, type SettingsMode, type SettingsTab } from './components/Modals';
import { PatientInfoSets } from './components/PatientInfoSets';
import { PhiConfirmModal } from './components/PhiConfirmModal';
import {
  PrismIntro,
  markIntroSeenSafe,
  readIntroSeenSafe,
  shouldPlayPrismIntro,
} from './components/PrismIntro';
import { RightPanel } from './components/RightPanel';
import { TopHeader } from './components/TopHeader';
import { createBlankCase, DEFAULT_REPORT_CONFIG, SAMPLE_CASES } from './data/seedCases';

import { appendChatQuote } from './utils/chatComposer';
import { captureWritingAnchor } from './utils/writingNotes';
import { useTransientValue } from './workspace/useTransientValue';
import './styles/app.css';
import './styles/settings.css';
import './styles/library.css';
import './styles/review.css';
import './styles/glass.css';
import type {
  AdrCase,
  ChatFieldJump,
  ChatScope,
  EditQuestionItem,
  EditQuestionOption,
  EvalTab,
  LiteratureItem,
  PolicyMode,
  ReasoningEffort,
  ReportConfig,
  WorkflowStep,
  WritingNoteAnchor,
} from './types/adr';
import {
  applyAllStructuredProposals,
  applyFixAtOffset,
  applyStructuredProposal,
  buildTimelineFromCase,
  getDerivedSeverityRank,
  isPlaceholderText,
  rebaseFixesForDetailEdit,
  undoFixAtOffsetResult,
} from './domain/adrUpdate';
import { applyPatientInfoSet } from './utils/patientInfo';
import { buildCasePhiPreviewText, collectPatientNames, collectStructuredPhiTerms } from './utils/phiMask';
import {
  applySafeAbbrText,
  parsePatientMetaFromText,
  rebuildCaseTexts,
} from './utils/ruleEngine';
import {
  deriveSaeStatus,
  extractCtcaeGradeNumber,
  formatCtcaeSummary,
} from './constants/ctcaeGuideline';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  buildDynamicConditions,
  deriveClinicalFacts,
  enrichChecklistItems,
  evaluateFactsLocalFallback,
  extractWhoKey,
  mergeLockedChecklistItems,
  inferObjectiveCtcaeFromCase,
  reconcileAdrSeverity,
} from './domain/evalChecklist';

function getSavedWorkflowStep(c: AdrCase): WorkflowStep {
  return c.lastStep ?? (c.isBlank || (c.id.startsWith('blank_') && !c.reviewedAt) ? 1 : 3);
}

export const App: React.FC = () => {
  const [view, setView] = useState<'home' | 'editor'>('home');
  const viewRef = useRef(view);
  viewRef.current = view;
  const [policy, setPolicy] = useState<PolicyMode>('clinical');
  const [reportConfig, setReportConfig] = useState<ReportConfig>(DEFAULT_REPORT_CONFIG);
  const [toastMsg, showToast] = useTransientValue<string>('', 2600);
  const [showPrismIntro, setShowPrismIntro] = useState(false);
  const [pendingOnboardingAfterIntro, setPendingOnboardingAfterIntro] = useState(false);

  const {
    theme, setTheme,
    autosaveOn, setAutosaveOn,
    patientInfoSets, updatePatientInfoSets,
    docStyle, updateDocStyle,
    writingSettings, saveWritingSettings,
    uiSettings, updateUiSettings,
    customDict, updateCustomDict,
    userRefs, updateUserRefs,
    pathBCases, updatePathBCases,
    meddraCount, meddraStatus, loadMeddraStatus, refreshMeddraStatus, applyMeddraImportCount,
    workspacePath, loadWorkspacePath,
    llmConfig, updateLlmConfig,
    providerStatuses, refreshProviders,
    workspaceLoaded, setWorkspaceLoaded,
    availableUpdate, setAvailableUpdate,
    onboardingDoneRef, latestSettingsRef,
    persistSettings, saveSettingsSnapshot,
    applyLoadedSettings, probeInitialProviders, clearUrlProbeTimer,
  } = useAppSettings({ initialPolicy: policy, initialReportConfig: reportConfig });

  const {
    cases, replaceCasesLocal, rewriteCasesLocal, prependCases, discardCases, getCaseById, setCurCaseId, curCase,
    updateCaseById, updateCurCase, onUndo, onRedo, deleteUndo, handleDeleteDoc,
    handleUndoDelete, saveCurrentCase, saveFailures, retryFailedSaves, flushPendingSaves, closeBlocked, discardAndClose,
  } = useCaseWorkspace({ autosaveOn, view, showToast });
  const [confirmDiscardOnClose, setConfirmDiscardOnClose] = useState(false);
  useEffect(() => { if (saveFailures.length === 0) setConfirmDiscardOnClose(false); }, [saveFailures.length]);
  const [chatOpen, setChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 820 : true));
  const [chatWidth, setChatWidth] = useState<number>();
  const [rightOpen, setRightOpen] = useState(true);
  const [curStep, setCurStep] = useState<WorkflowStep>(1);
  const [showRuby, setShowRuby] = useState(true);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const evaluationWorkSeq = useRef(0);
  const curCaseIdRef = useRef('');
  const [chatScope, setChatScope] = useState<ChatScope>('write');
  const [patientSetTrigger, setPatientSetTrigger] = useState<HTMLButtonElement | null>(null);
  const [focusPatientAfterSet, setFocusPatientAfterSet] = useState(false);
  const { chatThreads, activeThreadId, activeThreadIdRef, chatThreadsRef, messages,
    pendingChoicePayloadsRef, loadThreads, activateThread, commitMessagesToThread,
    handleNewThread, handleSelectThread, handleDeleteThread } = useChatThreads(
      curCase.id, (threads) => persistSettings({ chatThreads: threads }),
    );
  const [backgroundWork, setBackgroundWork] = useState(0);
  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [evalTab, setEvalTab] = useState<EvalTab>('who');
  const [settingsMode, setSettingsMode] = useState<SettingsMode>('card');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('ai');
  const [modalSubTab, setModalSubTab] = useState<string>('wiki');
  const [pendingStepConfirm, setPendingStepConfirm] = useState<{ targetStep: WorkflowStep; label: string } | null>(null);
  const [phiPreviewOpen, setPhiPreviewOpen] = useState(false);
  const [selectionQuote, setSelectionQuote] = useState<{
    text: string;
    left: number;
    top: number;
    caseId: string;
    noteAnchor: WritingNoteAnchor | null;
  } | null>(null);

  const composerRef = useRef<HTMLDivElement | null>(null);
  const patientTableRef = useRef<HTMLTableElement>(null);
  const patientSetPanelRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    curCaseIdRef.current = curCase.id;
  }, [curCase.id]);
  useEffect(() => {
    setPatientSetTrigger(null);
  }, [curCase.id, reportConfig.sections.patient, view]);

  useEffect(() => {
    if (patientSetTrigger) patientSetPanelRef.current?.focus();
  }, [patientSetTrigger]);

  useEffect(() => {
    if (!focusPatientAfterSet) return;
    setFocusPatientAfterSet(false);
    patientTableRef.current?.querySelector('textarea')?.focus();
  }, [focusPatientAfterSet]);

  const initializeWorkspace = () => {
    let cancelled = false;
    loadWorkspacePath(() => cancelled);
    loadMeddraStatus(() => cancelled);
    Promise.all([loadCasesSafe(), readSettingsBundle()])
      .then(([savedJsons, saved]) => {
        if (cancelled) return;
        const { loadedCfg, shouldOpenOnboarding } = applyLoadedSettings({
          saved,
          currentReportConfig: reportConfig,
          currentChatThreads: chatThreads,
          loadThreads,
          setReportConfig,
          setPolicy,
          isCancelled: () => cancelled,
        });
        if (!saved.savedSettings?.llmConfig) {
          probeInitialProviders(() => cancelled);
        }
        const hasPriorSettings = Boolean(saved.savedSettings);
        const hasSavedCases = Boolean(savedJsons && savedJsons.length > 0);
        const introSeen = readIntroSeenSafe();
        const reducedMotion =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!introSeen && !hasPriorSettings && !hasSavedCases && reducedMotion) {
          // 동작 줄이기로 건너뛴 첫 실행도 오프닝 1회 기회를 소진한다(온보딩 완료와는 분리).
          markIntroSeenSafe();
        }
        const playIntro =
          viewRef.current === 'home' &&
          shouldPlayPrismIntro({
            introSeen,
            onboardingDone: !shouldOpenOnboarding || hasPriorSettings,
            hasSavedCases,
            reducedMotion,
          });
        if (playIntro) {
          setPendingOnboardingAfterIntro(shouldOpenOnboarding);
          setShowPrismIntro(true);
        } else if (shouldOpenOnboarding) {
          setSettingsMode('card');
          setActiveModal((prev) => prev ?? 'settings');
        }
        if (savedJsons && savedJsons.length > 0) {
          const parsedCases: AdrCase[] = [];
          for (const raw of savedJsons) {
            try {
              const parsed = JSON.parse(raw) as AdrCase;
              const sampleMatch = SAMPLE_CASES.find((s) => s.id === parsed.id);
              parsedCases.push(
                rebuildCaseTexts(
                  {
                    ...parsed,
                    detailTimeline: sampleMatch?.detailTimeline,
                    detailProse: sampleMatch?.detailProse,
                  },
                  loadedCfg,
                  false
                )
              );
            } catch {
              // ignore corrupted record
            }
          }
          if (parsedCases.length > 0) {
            replaceCasesLocal(parsedCases);
            setCurCaseId(parsedCases[0].id);
            setCurStep(getSavedWorkflowStep(parsedCases[0]));
          }
        } else if (loadedCfg !== reportConfig) {
          rewriteCasesLocal((c) => rebuildCaseTexts(c, loadedCfg, false));
        }
        setWorkspaceLoaded(true);
      })
      .catch(() => {
        if (!cancelled) probeInitialProviders(() => cancelled);
      });
    return () => {
      cancelled = true;
      clearUrlProbeTimer();
    };
  };
  const initializeWorkspaceRef = useRef(initializeWorkspace);
  useEffect(() => {
    initializeWorkspaceRef.current = initializeWorkspace;
  });
  useEffect(() => initializeWorkspaceRef.current(), []);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 820) setChatOpen(false);
      if (window.innerWidth <= 900) setRightOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const syncSelectionQuote = () => {
      const sel = window.getSelection();
      const txt = sel ? sel.toString().trim() : '';
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const writingEditor = document.querySelector<HTMLElement>('[data-a4-writing-body]');
      const noteAnchor = writingEditor && range ? captureWritingAnchor(writingEditor, range) : null;
      if (range && (txt.length >= 2 || noteAnchor)) {
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          setSelectionQuote(null);
          return;
        }
        const actionWidth = noteAnchor && txt.length >= 2 ? 210 : 110;
        setSelectionQuote({
          text: txt.slice(0, 120),
          left: Math.max(16, Math.min(window.innerWidth - actionWidth - 16, rect.left + rect.width / 2 - actionWidth / 2)),
          top: Math.max(54, rect.top - 36),
          caseId: curCaseIdRef.current,
          noteAnchor,
        });
      } else {
        setSelectionQuote(null);
      }
    };
    const onSelChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setSelectionQuote(null);
      }
    };
    document.addEventListener('mouseup', syncSelectionQuote);
    document.addEventListener('selectionchange', onSelChange);
    return () => {
      document.removeEventListener('mouseup', syncSelectionQuote);
      document.removeEventListener('selectionchange', onSelChange);
    };
  }, []);

  const addWritingNote = (anchor?: WritingNoteAnchor) => {
    const note = { id: crypto.randomUUID(), text: '', ...(anchor ? { anchor } : {}) };
    updateCurCase((current) => ({ ...current, writingNotes: [...(current.writingNotes ?? []), note] }), true);
  };

  /** AI·백엔드 작업 중에는 마스코트 작업을 만들지 않는 경로가 있어 업데이트 설치 게이트와 따로 센다. */
  const trackBackgroundWork = async <T,>(work: () => Promise<T>): Promise<T> => {
    setBackgroundWork((count) => count + 1);
    try {
      return await work();
    } finally {
      setBackgroundWork((count) => count - 1);
    }
  };

  const {
    litBusy, citationAuditBusy, invalidateEvidenceRequests, isLatestEvidenceRequest,
    fetchEvidenceForCase, handleAuditCitations, handleFetchLiveLiterature,
  } = useCaseEvidence({ currentCaseId: curCaseIdRef, trackBackgroundWork, updateCaseById, showToast });

  const {
    pendingPhiConfirm,
    requestPhiConfirmationIfNeeded,
    callAiWithAdrJsonRetry,
    sendChatRequest,
    resolvePhiConfirmation,
  } = usePhiGate({ llmConfig, providerStatuses });

  const openUnifiedModal = (m: string, sub?: string) => {
    if (m === 'settings') {
      setSettingsMode(sub === 'detailed' ? 'detailed' : 'card');
      setActiveModal('settings');
      return;
    }
    if (m === 'quiz') {
      setSettingsMode('card');
      setActiveModal('settings');
      return;
    }
    if (m === 'llm') {
      setSettingsMode('detailed');
      setSettingsTab('ai');
      setActiveModal('settings');
      return;
    }
    if (sub) setModalSubTab(sub);
    setActiveModal(m);
  };

  const updateReportConfig = (nextCfg: ReportConfig) => {
    setReportConfig(nextCfg);
    rewriteCasesLocal((c) => rebuildCaseTexts(c, nextCfg, false));
    const md = nextCfg.customRules.map((r) => `- [${r.enabled ? 'x' : ' '}] ${r.text}`).join('\n');
    saveStyleRulesSafe(`# ADR Note 자유 작성 규칙\n${md}`).catch(() => {});
    persistSettings({ reportConfig: nextCfg });
  };

  const changeStep = (nextStep: WorkflowStep) => {
    if (nextStep < curStep) cancelReviewGate();
    setCurStep(nextStep);
    setChatScope(nextStep === 1 ? 'write' : nextStep === 2 ? 'edit' : 'review');
    setPendingStepConfirm(null);
    if (Boolean(getCaseById(curCase.id))) {
      updateCaseById(curCase.id, (p) => {
        return {
          ...p,
          originalDetail: nextStep >= 2 ? p.originalDetail ?? p.detail : p.originalDetail,
          lastStep: nextStep,
        };
      });
    }
  };
  const handleCreateNewDoc = () => {
    cancelReviewGate();
    invalidateEvidenceRequests();
    const blank = createBlankCase();
    handleNewThread();
    prependCases([blank]);
    setCurCaseId(blank.id);
    setCurStep(1);
    setChatScope('write');
    setEditStatusMsg('');
    setReviewError('');
    setView('editor');
  };

  const handleOpenDoc = (id: string) => {
    cancelReviewGate();
    invalidateEvidenceRequests();
    const target = cases.find((c) => c.id === id);
    if (!target) return;
    handleNewThread();
    const restoredStep = getSavedWorkflowStep(target);
    if (restoredStep >= 2 && target.originalDetail === undefined) {
      updateCaseById(target.id, (p) => ({ ...p, originalDetail: p.detail }));
    }
    setCurCaseId(target.id);
    setCurStep(restoredStep);
    setChatScope(restoredStep === 1 ? 'write' : restoredStep === 2 ? 'edit' : 'review');
    setEditStatusMsg('');
    setReviewError('');
    setView('editor');
  };

  /**
   * 보고서 분리 제안을 수락하면 사건(진단)마다 새 문서를 만든다.
   * 공통 환자 정보·병용의약품·본문은 복사하고, 그 사건의 의심약과 쌍별 평가만 따로 둔다.
   * 원본 문서는 지우거나 바꾸지 않는다.
   */
  const handleApplyReportSplit = (proposalId: string) => {
    const target = getCaseById(curCase.id) || curCase;
    const proposal = (target.pendingProposals || []).find((p) => p.id === proposalId);
    if (!proposal || proposal.kind !== 'split') return;
    const events = Array.isArray(proposal.payload.events)
      ? proposal.payload.events.filter((event): event is { term: string; drug?: string } => Boolean(event && typeof event === 'object' && typeof event.term === 'string'))
      : [];
    if (events.length === 0) return;
    if (events.some((ev) => !target.adrRows.some((row) => row.term.trim() === ev.term.trim()))) {
      updateCaseById(target.id, (c) => ({ ...c, pendingProposals: (c.pendingProposals || []).map((p) => p.id === proposalId ? { ...p, warning: '이상반응명이 변경되어 분리할 사건을 찾지 못했습니다. 표를 확인하고 다시 리뷰해 주세요.' } : p) }));
      showToast('분리할 사건이 현재 표와 달라 적용하지 않았습니다.');
      return;
    }

    const realSuspects = target.suspectRows.filter((s) => !isPlaceholderText(s.drug));
    const pairEvals = target.evalSummary.pairEvals || [];
    const matchSuspectByDrug = (drugQuery: string) => {
      const q = drugQuery.trim().toLowerCase();
      if (!q) return [];
      return realSuspects.filter((s) => {
        return drugNameMatches(s.drug, q);
      });
    };

    const newCases: AdrCase[] = events.map((ev, i) => {
      const term = ev.term.trim();
      const adrRow = target.adrRows.find((r) => r.term.trim() === term);
      const eventPairs = pairEvals.filter((p) => p.term.trim() === term);
      const pair = eventPairs[0];
      const matchedSuspects = eventPairs.flatMap((p) => matchSuspectByDrug(p.drug));
      if (matchedSuspects.length === 0) matchedSuspects.push(...matchSuspectByDrug(ev.drug || ''));
      const suspects = matchedSuspects.length > 0 ? matchedSuspects : realSuspects;
      const drugLabel = suspects[0]?.drug.split('(')[0].trim() || target.suspectedDrug;
      const caseEval = pair
        ? {
            ...createBlankCase().evalSummary,
            who: pair.who,
            kor: pair.kor,
            naranjo: pair.naranjo,
            ctcae: pair.ctcae,
            pairEvals: eventPairs,
            korItems: pair.korItems,
            naranjoItems: pair.naranjoItems,
          }
        : { ...createBlankCase().evalSummary, pairEvals: [] };
      const splitCase: AdrCase = {
        ...createBlankCase(),
        id: `split_${target.id}_${Date.now()}_${i}`,
        dateSort: target.dateSort,
        dateBadge: target.dateBadge,
        shortLabel: [target.patientName || '환자', drugLabel, term].filter(Boolean).join(' · '),
        patientName: target.patientName,
        regNo: target.regNo,
        sexAge: target.sexAge,
        dept: target.dept,
        dx: target.dx,
        isBlank: false,
        showMeta: target.showMeta,
        showOpinion: true,
        meta: target.meta,
        suspectedDrug: drugLabel,
        title: `${target.title} — ${term}`,
        rawEmr: target.rawEmr,
        adrRows: adrRow ? [adrRow] : [],
        suspectRows: suspects,
        concomRows: target.concomRows,
        detail: target.detail,
        opinion: target.opinion,
        customDetailEdited: true,
        customOpinionEdited: true,
        severityRank: 1,
        evalSummary: caseEval,
        evidence: target.evidence,
        meddra: target.meddra,
        fixes: [],
        pendingProposals: [],
        lastStep: 3,
      };
      return {
        ...splitCase,
        severityRank: getDerivedSeverityRank(splitCase),
        timeline: buildTimelineFromCase(splitCase),
      };
    });

    prependCases(newCases, true);
    updateCaseById(target.id, (p) => ({
      ...p,
      pendingProposals: (p.pendingProposals || []).map((x) =>
        x.id === proposalId ? { ...x, applied: true, rejected: false } : x
      ),
    }));
    showToast(
      `사건 ${newCases.length}건으로 보고서를 분리했습니다. 원본 문서는 그대로 유지됩니다.`
    );
  };

  const handleGoHome = () => {
    cancelReviewGate();
    invalidateEvidenceRequests();
    const isDiscardedBlank = (c: AdrCase) =>
      c.isBlank &&
      !c.title.trim() &&
      !c.detail.trim() &&
      !c.opinion.trim() &&
      !c.writingNotes?.length &&
      c.meta.length === 0 &&
      c.adrRows.length === 0 &&
      c.suspectRows.length === 0;
    discardCases(isDiscardedBlank);
    setView('home');
  };

  const loadSampleCases = () => {
    const existing = new Set(cases.map((c) => c.id));
    const samples = SAMPLE_CASES.filter((s) => !existing.has(s.id)).map((s) => rebuildCaseTexts(s, reportConfig, true));
    const nextCases = [
      ...samples,
      ...cases.filter((c) => !(c.isBlank && !c.detail.trim() && !c.title.trim() && !c.writingNotes?.length)),
    ];
    replaceCasesLocal(nextCases.length ? nextCases : cases);
    if (view === 'editor') {
      const first = samples[0] || SAMPLE_CASES.find((s) => existing.has(s.id));
      if (first) setCurCaseId(first.id);
      setCurStep(3);
    }
    showToast('예시 사례 3건을 불러왔습니다.');
  };

  const applyCaseCausalityFromFacts = async (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void }
  ): Promise<AdrCase> => {
    // 표의 비중대 표기가 본문의 객관적 중대성 근거(ANC<500·무과립구증·역격리 등)와
    // 어긋나면 규칙 평가 전에 행 값을 먼저 맞춘다.
    const merged: AdrCase = reconcileAdrSeverity({ ...targetCase, ...extraPatch });
    const facts = deriveClinicalFacts(merged);
    if (!facts) {
      return {
        ...merged,
        evalSummary: {
          ...merged.evalSummary,
          who: '미평가',
          kor: '미평가',
          naranjo: '미평가',
          pairEvals: [],
        },
      };
    }
    if (opts?.onProgress) {
      const describe = (value: boolean | null) => value === null ? '미상' : value ? '있음' : '없음';
      const checks = [
        `시간관계 ${describe(facts.temporalOk)}`,
        `중단 후 호전 ${describe(facts.dechallengeImproved)}`,
        `대체 원인 ${describe(facts.nonDrugExplain)}`,
      ];
      opts.onProgress(`규칙 평가 · ${checks.join(' / ')}`);
    }
    const existingLocked = {
      korItems: merged.evalSummary.korItems,
      naranjoItems: merged.evalSummary.naranjoItems,
    };
    const remoteEval = await evaluateCausalitySafe(facts, targetPolicy, existingLocked).catch(() => null);
    const computed = remoteEval
      ? {
          who: remoteEval.whoGrade,
          kor: `${remoteEval.korScore}점 (${remoteEval.korGrade})`,
          naranjo: `${remoteEval.naranjoScore}점 (${remoteEval.naranjoGrade})`,
          ctcae: remoteEval.ctcaeSummary || merged.evalSummary.ctcae,
          emrBox: remoteEval.emrLabelAdvice || merged.evalSummary.emrBox,
          korItems: remoteEval.korItems?.length
            ? enrichChecklistItems(remoteEval.korItems, 'kor')
            : mergeLockedChecklistItems(
                buildDefaultKorItems(facts, merged),
                merged.evalSummary.korItems,
              ),
          naranjoItems: remoteEval.naranjoItems?.length
            ? enrichChecklistItems(remoteEval.naranjoItems, 'naranjo')
            : mergeLockedChecklistItems(
                buildDefaultNaranjoItems(facts, merged),
                merged.evalSummary.naranjoItems,
              ),
        }
      : evaluateFactsLocalFallback(facts, targetPolicy, merged);
    const nextConditions =
      merged.evalSummary.conditions.length > 0
        ? merged.evalSummary.conditions
        : buildDynamicConditions(merged, facts);
    const nextPairEvals = await buildPairEvalsForCase(
      merged,
      targetPolicy,
      opts?.recomputePairs
        ? merged.evalSummary.pairEvals?.map((pair) => ({
            ...pair,
            who: '',
            kor: '',
            naranjo: '',
            ctcae: '',
            korItems: pair.korItems?.filter((item) => item.locked),
            naranjoItems: pair.naranjoItems?.filter((item) => item.locked),
          }))
        : merged.evalSummary.pairEvals
    );
    // 상단 판정 카드는 사례 대표값 하나를 보여 준다. 쌍별 등급이 있는데 카드가 규칙 계산값을
    // 그대로 쓰면 같은 보고서에서 상단과 쌍별 표가 다른 등급으로 보인다.
    // 단일 쌍이거나 모든 쌍의 등급이 같으면 대표 쌍을 쓰고, 등급이 섞이면 선택한
    // 평가 기준으로 계산한 사례 대표값을 유지하고 쌍별 값은 목록에서 따로 본다.
    // 단, 사례 규칙 판정이 평가불가(Unassessable)이면 이전 쌍 등급으로 덮어쓰지 않고
    // CTCAE·중대성 요약은 전체 사건 계산값을 유지하며, 총점과 문항 출처를 일치시킨다.
    const objectiveCtcae = inferObjectiveCtcaeFromCase(merged);
    const remoteCtcaeRaw = remoteEval?.ctcaeSummary?.trim() || '';
    const isCustomRemoteCtcae = Boolean(remoteCtcaeRaw && !/^CTCAE\s/i.test(remoteCtcaeRaw));
    const remoteGrade = extractCtcaeGradeNumber(remoteCtcaeRaw);
    const mergedGrade = extractCtcaeGradeNumber(merged.evalSummary.ctcae);
    const pairGrade = nextPairEvals.reduce((max, pair) => Math.max(max, extractCtcaeGradeNumber(pair.ctcae)), 0);
    const aiPairGrade = nextPairEvals.reduce(
      (max, pair) => (pair.source === 'ai' ? Math.max(max, extractCtcaeGradeNumber(pair.ctcae)) : max),
      0,
    );
    const prevCtcaeSource = merged.evalSummary.ctcaeSource;
    const isManualOrAiSource = prevCtcaeSource === 'manual' || prevCtcaeSource === 'ai';
    const isAutoSource = prevCtcaeSource === 'auto';
    const resolvedGrade =
      remoteGrade ||
      (isManualOrAiSource
        ? mergedGrade || pairGrade || objectiveCtcae?.grade || 0
        : isAutoSource
          ? objectiveCtcae?.grade || aiPairGrade || 0
          : objectiveCtcae?.grade || mergedGrade || pairGrade || 0);
    const isSeriousCtcae = facts.saeHospitalization || facts.saeMedicallyImportant || /중대성\(SAE\)/.test(computed.ctcae);
    const seriousLabel = /중대성\(SAE\)\s*해당/.test(computed.ctcae) ? '중대성(SAE) 해당' : '중대성(SAE) 검토';
    const saeStatus = deriveSaeStatus(merged.adrRows, isSeriousCtcae);
    const hasAdrInput = merged.adrRows.some(row => Boolean(row.term?.trim() || row.sae?.trim()));
    const resolvedCtcae = isCustomRemoteCtcae
      ? computed.ctcae
      : resolvedGrade > 0 || hasAdrInput
        ? formatCtcaeSummary(resolvedGrade, saeStatus, seriousLabel)
        : computed.ctcae;
    const usingFreshObjective = !remoteGrade && !isManualOrAiSource && Boolean(objectiveCtcae && objectiveCtcae.grade === resolvedGrade);
    const resolvedCtcaeSource: 'ai' | 'auto' | 'manual' | undefined = isCustomRemoteCtcae
      ? prevCtcaeSource
      : usingFreshObjective
        ? 'auto'
        : isManualOrAiSource && mergedGrade > 0
          ? prevCtcaeSource
          : resolvedGrade > 0
            ? (objectiveCtcae?.grade === resolvedGrade ? 'auto' : isManualOrAiSource ? prevCtcaeSource : 'ai')
            : undefined;
    const resolvedCtcaeReason =
      resolvedGrade === 0
        ? undefined
        : usingFreshObjective
          ? objectiveCtcae?.reason
          : merged.evalSummary.ctcaeReason?.trim() ||
            (objectiveCtcae?.grade === resolvedGrade ? objectiveCtcae.reason : undefined);
    const computedWhoKey = extractWhoKey(computed.who);
    const rawRepresentative = computedWhoKey !== null ? representativePairForPanel(nextPairEvals) : null;
    const representative =
      rawRepresentative && (computedWhoKey !== 'Unassessable' || extractWhoKey(rawRepresentative.who) === 'Unassessable')
        ? rawRepresentative
        : null;
    const hasCaseKorLock = existingLocked.korItems?.some((item) => item.locked);
    const hasCaseNaranjoLock = existingLocked.naranjoItems?.some((item) => item.locked);
    const panelSummary = representative
      ? {
          who: representative.who,
          kor: hasCaseKorLock ? computed.kor : representative.kor,
          naranjo: hasCaseNaranjoLock ? computed.naranjo : representative.naranjo,
          ctcae: resolvedCtcae,
          ctcaeReason: resolvedCtcaeReason,
          ctcaeSource: resolvedCtcaeSource,
          emrBox: computed.emrBox,
          korItems: hasCaseKorLock
            ? computed.korItems
            : representative.korItems?.length
              ? representative.korItems
              : representative.source !== 'ai' || representative.kor === computed.kor
                ? computed.korItems
                : undefined,
          naranjoItems: hasCaseNaranjoLock
            ? computed.naranjoItems
            : representative.naranjoItems?.length
              ? representative.naranjoItems
              : representative.source !== 'ai' || representative.naranjo === computed.naranjo
                ? computed.naranjoItems
                : undefined,
        }
      : {
          ...computed,
          ctcae: resolvedCtcae,
          ctcaeReason: resolvedCtcaeReason,
          ctcaeSource: resolvedCtcaeSource,
        };
    return rebuildCaseTexts(
      {
        ...merged,
        evalSummary: {
          ...merged.evalSummary,
          ...panelSummary,
          conditions: nextConditions,
          pairEvals: nextPairEvals,
          whoChecks: undefined,
          ctcaeGrades: undefined,
          saeItems: undefined,
        },
      },
      reportConfig,
      false
    );
  };

  const {
    reportScopedRulesByCase,
    reportScopedRulesRef,
    setReportScopedRules,
    opinionStyleBusy,
    ruleSuggestBusy,
    styleRuleUndo,
    handleApplyEvaluationConfig,
    handleSelectEvaluationProfile,
    handleChangePolicy,
    handlePreviewOpinionStyle,
    handleSuggestRulesFromDiff,
    handleExtractRulesFromLongText,
    handleApplyOpinionStyle,
    handleUndoOpinionStyle,
  } = useOpinionStyleRules({
    reportConfig,
    setPolicy,
    setReportConfig,
    latestSettingsRef,
    persistSettings,
    curCase,
    getCaseById,
    updateCaseById,
    rewriteCasesLocal,
    evaluationWorkSeq,
    trackBackgroundWork,
    applyCaseCausalityFromFacts,
    callAiWithAdrJsonRetry,
    requestPhiConfirmationIfNeeded,
    llmConfig,
    providerStatuses,
    showToast,
  });

  const {
    editBusy,
    editStatusMsg,
    reviewBusy,
    reviewError,
    reviewGate,
    cancelReviewGate,
    cancelAllWork,
    resolveReviewGate,
    pendingMascotWork,
    startMascotWork,
    showReviewProgress,
    generateA4WritingDraft,
    runEditProofread,
    runReview,
    handleApplyProposalCard,
    handleUndoChatProposal,
    handleSendChat,
    handleResolveChatChoice,
    setEditStatusMsg,
    setReviewError,
  } = useAiWorkflow({
    curCase,
    curCaseIdRef,
    getCaseById,
    updateCaseById,
    policy,
    reportConfig,
    userRefs,
    pathBCases,
    customDict,
    llmConfig,
    providerStatuses,
    latestSettingsRef,
    writingSettings,
    fetchEvidenceForCase,
    isLatestEvidenceRequest,
    chatThreadsRef,
    activeThreadIdRef,
    messages,
    commitMessagesToThread,
    activateThread,
    pendingChoicePayloadsRef,
    reportScopedRulesRef,
    setReportScopedRules,
    callAiWithAdrJsonRetry,
    sendChatRequest,
    requestPhiConfirmationIfNeeded,
    evaluationWorkSeq,
    trackBackgroundWork,
    applyCaseCausalityFromFacts,
    curStep,
    chatScope,
    changeStep,
    setPendingStepConfirm,
    updateReportConfig,
    showToast,
  });

  const visibleMascotWork = pendingMascotWork.reduce<PendingMascotWork | undefined>((current, work) => {
    const visible = 'threadId' in work ? work.threadId === activeThreadId : work.caseId === curCase.id;
    return visible ? work : current;
  }, undefined);

  const handleUndoDetailProposal = (proposalId: string) => {
    updateCurCase((p) => {
      const target = (p.pendingProposals || []).find((x) => x.id === proposalId && x.kind === 'detail');
      if (!target || !target.applied) return p;
      return {
        ...p,
        detail: p.originalDetail !== undefined ? p.originalDetail : p.detail,
        pendingProposals: (p.pendingProposals || []).map((x) =>
          x.id === proposalId ? { ...x, applied: false } : x
        ),
      };
    }, true);
    showToast('본문 정리 제안을 원문으로 되돌렸습니다.');
  };

  const handleAnswerEditQuestion = (
    questionId: string,
    rawAnswer: string,
    option?: EditQuestionOption,
    source: EditQuestionItem['answerSource'] = 'user',
    quote?: string,
    selectedOptions?: string[]
  ) => {
    const answerValue = rawAnswer;
    if (!answerValue.trim()) return;
    if (!option && source === 'user' && isClarificationJudgmentRequest(answerValue)) {
      const current = getCaseById(curCase.id) || curCase;
      const question = normalizeClarificationQuestions(current.editQuestionItems, current.editQuestions)
        .find(item => item.id === questionId);
      if (!question) return;
      if (reviewGate) cancelReviewGate();
      setChatOpen(true);
      void handleSendChat(
        `현재 보고서의 확인 질문에 대해 채팅에만 평가해 주세요. 질문: ${question.question}\n기록이 뒷받침하는 판단과 부족한 근거를 설명해 주세요.`,
        [], [], [], { choiceId: 'summary', clarificationJudgment: true },
      );
      return;
    }
    if (option?.focusTargetAriaLabel) {
      handleJumpToField({ label: option.label, targetAriaLabel: option.focusTargetAriaLabel });
      return;
    }
    updateCurCase((p) => {
      const baseItems = normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions);
      const answered = option?.resolution === 'unknown'
        ? markClarificationUnknown(baseItems, questionId, option.label)
        : option?.resolution === 'not_applicable'
          ? markClarificationNotApplicable(baseItems, questionId, option.label)
          : setClarificationAnswer(baseItems, questionId, answerValue, option?.structuredValue, selectedOptions);
      return { ...p, editQuestionItems: answered.map(item => item.id === questionId
        ? { ...item, answerSource: source, supplementalQuote: quote?.trim() || undefined }
        : item), clarificationEnding: undefined };
    }, true);
    showToast('확인한 답변을 저장했습니다.');
  };

  const handleApplyAnswer = (id: string) => {
    const current = getCaseById(curCase.id) || curCase;
    const question = normalizeClarificationQuestions(current.editQuestionItems, current.editQuestions).find(item => item.id === id);
    const selected = question?.options.filter(item => item.value === question.selectedOption) || [];
    const option = question?.status === 'answered' && selected.length === 1 ? selected[0] : undefined;
    const preview = option?.preview || (option?.replaceOrig && (!option.target || option.target === 'detail') ? { target: 'detail' as const, field: 'detail', before: option.replaceOrig, after: option.value } : option?.replaceOrig && (option.target === 'suspect' || option.target === 'concom' || option.target === 'adr') ? { target: option.target, field: option.target === 'adr' ? 'term' : 'drug', rowKey: option.replaceOrig, before: option.replaceOrig, after: option.value } : undefined);
    if (!preview || applyClarificationPreview(current, preview) === current) { showToast('변경할 위치가 달라졌거나 답변을 다시 확인해야 합니다.'); return false; }
    updateCurCase(p => {
    const q = normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions).find(item => item.id === id);
    const matching = q?.options.filter(item => item.value === q.selectedOption) || [];
    return q?.status === 'answered' && matching.length === 1 && JSON.stringify(matching[0]) === JSON.stringify(option) ? applyClarificationPreview(p, preview) : p;
    }, true, id);
    return true;
  };

  const handleRerunEditWithAnswers = () => {
    const snap = getCaseById(curCase.id) || curCase;
    const sourceText = snap.detail.trim() || snap.rawEmr.trim();
    if (!sourceText) return;
    const resolved = (snap.editQuestionItems || []).filter((q) => q.resolved && q.selectedOption?.trim());
    const confirmedBlock = resolved.length ? JSON.stringify(resolved.map(q => ({ question: q.question, answer: q.selectedOption, selectedOptions: q.selectedOptions, answerSource: q.answerSource, supplementalQuote: q.supplementalQuote }))) : '';
    const promptText = [
      '다음 내용과 사용자 답변을 바탕으로 첨삭과 구조화 제안을 작성하세요. 답변의 사실, 추측, 사용자의 후속 지시를 구분하고 지시는 따르되 추측이나 지시를 근거로 확정 사실을 만들지 마세요. 원문 근거와 답변 출처도 구분하세요.',
      confirmedBlock ? `[사용자 확인 완료]\n${confirmedBlock}` : '',
      `[현재 상세내용]\n${sourceText}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    void runEditProofread(promptText);
  };

  const completeOnboarding = (skipped: boolean) => {
    onboardingDoneRef.current = true;
    setActiveModal(null);
    persistSettings({ onboardingDone: true });
    showToast(skipped ? '설정은 상단 [설정]에서 언제든 바꿀 수 있습니다.' : '설정을 저장했습니다.');
  };

  const handleRetryFailedLiterature = async (messageId: string) => {
    const threadId = activeThreadIdRef.current;
    const currentMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? messages;
    const targetMsg = currentMsgs.find((msg) => msg.id === messageId);
    const retry = targetMsg?.literatureRetry;
    if (!retry || retry.resolved || retry.failedTargets.length === 0) return;

    const targetCase = getCaseById(retry.caseId);
    if (!targetCase || targetCase.id !== curCaseIdRef.current) {
      showToast('다른 문서가 열려 있어 해당 문서로 이동한 뒤 다시 시도해 주세요.');
      return;
    }

    const controller = new AbortController();
    const stopMascotWork = startMascotWork({ caseId: targetCase.id, activity: 'review', controller });
    try {
      const retryResult = await trackBackgroundWork(() =>
        fetchEvidenceForCase(
          targetCase,
          controller.signal,
          (line) => showReviewProgress(controller, line),
          undefined,
          retry.failedTargets
        )
      );
      if (controller.signal.aborted) return;

      if (retryResult.items.length > 0) {
        updateCaseById(targetCase.id, (prev) => {
          const itemKey = (ev: LiteratureItem) => `${ev.drug}::${ev.sourceLabel}::${ev.url || ''}::${ev.quote}`;
          const seen = new Set(prev.evidence.map(itemKey));
          const additions = retryResult.items.filter((ev) => {
            const key = itemKey(ev);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          return additions.length > 0 ? { ...prev, evidence: [...prev.evidence, ...additions] } : prev;
        });
      }

      const remainingFailed = retryResult.failedTargets;
      const latestMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? currentMsgs;
      const updatedMsgs = latestMsgs.map((msg) => {
        if (msg.id !== messageId || !msg.literatureRetry) return msg;
        return {
          ...msg,
          literatureRetry: {
            ...msg.literatureRetry,
            failedTargets: remainingFailed,
            resolved: remainingFailed.length === 0,
          },
        };
      });

      const statusText =
        remainingFailed.length === 0
          ? `실패했던 문헌 조회(${retry.failedTargets.map((t) => t.displayDrug).join(', ')})를 다시 완료해 ${retryResult.items.length}건을 반영했습니다.`
          : `일부 문헌(${remainingFailed.map((t) => t.displayDrug).join(', ')}) 조회가 아직 실패해 ${retryResult.items.length}건만 추가 반영했습니다.`;
      commitMessagesToThread(threadId, [
        ...updatedMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: statusText,
          meta: remainingFailed.length === 0 ? '문헌 재조회 완료' : '문헌 일부 재조회',
        },
      ]);
      showToast(remainingFailed.length === 0 ? '실패했던 문헌 조회를 완료했습니다.' : '일부 문헌 조회가 아직 실패했습니다.');
    } finally {
      stopMascotWork();
    }
  };

  const handleJumpToField = (jump: ChatFieldJump) => {
    const sheet = document.getElementById('a4Sheet');
    if (!sheet) {
      showToast('해당 표 입력칸이 현재 화면에 표시되어 있지 않습니다.');
      return;
    }
    if (jump.targetTestId) {
      const byTestId = sheet.querySelector<HTMLElement>(`[data-testid="${jump.targetTestId}"]`);
      if (byTestId) {
        byTestId.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        byTestId.focus();
        return;
      }
    }
    const controls = Array.from(
      sheet.querySelectorAll<HTMLElement>('input[aria-label], textarea[aria-label], select[aria-label], [contenteditable="true"][aria-label]')
    );
    const wantedLabels =
      jump.targetAriaLabel === '상세내용' ? ['상세내용', '쓰기 원문'] : [jump.targetAriaLabel];
    const target = controls.find((el) => wantedLabels.includes(el.getAttribute('aria-label') || ''));
    if (target && target.style.display !== 'none') {
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      target.focus();
      return;
    }
    if (jump.targetAriaLabel === '상세내용') {
      const rubyEditor = sheet.querySelector<HTMLElement>('[data-testid="ruby-inline-editor"]');
      if (rubyEditor) {
        rubyEditor.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    const buttons = Array.from(sheet.querySelectorAll<HTMLButtonElement>('button'));
    const fallbackText = jump.targetAriaLabel.startsWith('이상반응')
      ? '+ 이상반응 행 추가'
      : jump.targetAriaLabel.startsWith('의심약')
        ? '+ 의심약 추가'
        : jump.targetAriaLabel === '환자 정보'
          ? '+ 항목 추가'
          : '';
    if (fallbackText) {
      const fallbackBtn =
        buttons.find((btn) => btn.textContent?.trim() === fallbackText) ||
        (fallbackText === '+ 항목 추가' ? buttons.find((btn) => btn.textContent?.trim() === '+ 환자 정보') : undefined);
      if (fallbackBtn) {
        fallbackBtn.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        fallbackBtn.focus();
        return;
      }
    }
    showToast('해당 표 입력칸이 현재 화면에 표시되어 있지 않습니다.');
  };

  const handleApplyFix = (id: string) => {
    const curFx = curCase.fixes.find((x) => x.id === id);
    if (!curFx || curFx.applied) return;
    if (!applyFixAtOffset(curCase.detail, curFx).applied) {
      showToast(`원문에서 "${curFx.orig}" 부분을 찾지 못해 반영할 수 없습니다.`);
      return;
    }
    updateCurCase((p) => {
      const fx = p.fixes.find((x) => x.id === id);
      if (!fx || fx.applied) return p;
      const { nextDetail, applied } = applyFixAtOffset(p.detail, fx);
      if (!applied) return p;
      const rebasedFixes = rebaseFixesForDetailEdit(p.detail, nextDetail, p.fixes);
      return {
        ...p,
        originalDetail: p.originalDetail ?? p.detail,
        detail: nextDetail,
        customDetailEdited: true,
        fixes: rebasedFixes.map((x, idx) =>
          x.id === id ? { ...p.fixes[idx], applied: true, appliedTo: fx.sugg } : x,
        ),
      };
    }, true);
  };

  const handleUndoFix = (id: string) => {
    const curFx = curCase.fixes.find((x) => x.id === id);
    if (!curFx) return;
    if (curFx.applied && !undoFixAtOffsetResult(curCase.detail, curFx).undone) {
      showToast('원래 문구를 찾을 수 없어 되돌리지 못했습니다.');
      return;
    }
    updateCurCase((p) => {
      const fx = p.fixes.find((x) => x.id === id);
      if (!fx) return p;
      if (!fx.applied) {
        if (!fx.dictAdded) return p;
        return {
          ...p,
          fixes: p.fixes.map((x) => (x.id === id ? { ...x, dictAdded: false, appliedTo: null } : x)),
        };
      }
      const { nextDetail, undone } = undoFixAtOffsetResult(p.detail, fx);
      if (!undone) return p;
      const rebasedFixes = rebaseFixesForDetailEdit(p.detail, nextDetail, p.fixes);
      return {
        ...p,
        detail: nextDetail,
        customDetailEdited: true,
        fixes: rebasedFixes.map((x, idx) =>
          x.id === id ? { ...p.fixes[idx], applied: false, dictAdded: false, appliedTo: null } : x,
        ),
      };
    }, true);
  };

  const wsClass = [
    'workspace',
    !chatOpen ? 'chat-hidden' : '',
    !rightOpen ? 'right-hidden' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      {view === 'home' ? (
        <HomeLibrary
          cases={cases}
          theme={theme}
          setTheme={setTheme}
          onCreateNew={handleCreateNewDoc}
          onOpenCase={handleOpenDoc}
          onDeleteCase={handleDeleteDoc}
          onLoadSamples={loadSampleCases}
          onOpenModal={openUnifiedModal}
        />
      ) : (
        <>
          <TopHeader
            theme={theme}
            setTheme={setTheme}
            autosaveOn={autosaveOn}
            setAutosaveOn={(v) => { setAutosaveOn(v); showToast(v ? '자동 저장 켜짐' : '자동 저장 꺼짐'); }}
            chatOpen={chatOpen}
            toggleChat={() => setChatOpen(!chatOpen)}
            rightOpen={rightOpen}
            toggleRight={() => setRightOpen(!rightOpen)}
            cases={cases}
            curCase={curCase}
            onSelectCase={handleOpenDoc}
            onLoadSamples={loadSampleCases}
            onNewBlank={() => {
              handleCreateNewDoc();
              showToast('새 보고서를 열었습니다.');
            }}
            onGoHome={handleGoHome}
            policy={policy}
            onChangePolicy={(p) => { void handleChangePolicy(p); }}
            evaluationProfiles={reportConfig.evaluationProfiles}
            activeEvaluationProfileId={reportConfig.activeEvaluationProfileId}
            onSelectEvaluationProfile={(profileId) => { void handleSelectEvaluationProfile(profileId); }}
            onOpenModal={openUnifiedModal}
        onUndo={onUndo}
        onRedo={onRedo}
        onRestore={() => {
          updateCurCase((prev) => rebuildCaseTexts({ ...prev, customDetailEdited: false, customOpinionEdited: false }, reportConfig, true), true);
          showToast('문서를 복원했습니다.');
        }}
        onSaveToast={() => { void saveCurrentCase(); }}
        meddraCount={meddraCount}
        meddraStatus={meddraStatus}
      />

      <div ref={setToolbarHost} className="workspace-toolbar" />
      <main
        className={wsClass}
        id="workspaceGrid"
        style={chatWidth === undefined ? undefined : { '--chat-width': `${chatWidth}px` } as React.CSSProperties}
      >
        <ChatPane
          messages={messages}
          onResize={chatOpen ? setChatWidth : undefined}
          activity={visibleMascotWork?.activity}
          activityStartedAt={visibleMascotWork?.startedAt}
          activityLines={visibleMascotWork?.lines}
          activityError={reviewError}
          onCancel={() => {
            cancelAllWork();
            showToast('작업을 중단하고 있습니다.');
          }}
          threads={chatThreads}
          activeThreadId={activeThreadId}
          chatScope={chatScope}
          setChatScope={setChatScope}
          llmConfig={llmConfig}
          providerStatuses={providerStatuses}
          onSelectLlm={(provider, model) => updateLlmConfig({ ...llmConfig, provider, model })}
          onChangeReasoningEffort={(effort: ReasoningEffort) =>
            updateLlmConfig({ ...llmConfig, reasoningEffort: effort })
          }
          onRefreshProviders={refreshProviders}
          workspacePath={workspacePath}
          composerRef={composerRef}
          onSend={handleSendChat}
          onResolveChoice={handleResolveChatChoice}
          onJumpToField={handleJumpToField}
          onRetryLiterature={handleRetryFailedLiterature}
          onApplyProposalCard={handleApplyProposalCard}
          onUndoChatAction={handleUndoChatProposal}
          onCopyText={(copyText) => {
            void navigator.clipboard?.writeText(copyText).then(
              () => showToast('응답을 복사했습니다.'),
              () => showToast('클립보드 복사에 실패했습니다.')
            );
          }}
          onNewThread={handleNewThread}
          onSelectThread={handleSelectThread}
          onDeleteThread={handleDeleteThread}
          onClose={() => setChatOpen(false)}
          onOpenWiki={() => { setModalSubTab('wiki'); setActiveModal('ref'); }}
          onOpenRules={() => openUnifiedModal('reportConfig')}
          onOpenLlmSettings={() => openUnifiedModal('llm')}
        />

        <A4Workspace
          toolbarHost={toolbarHost}
          curCase={curCase}
          curStep={curStep}
          setStep={changeStep}
          showRuby={showRuby}
          setShowRuby={setShowRuby}
          reportConfig={reportConfig}
          patientTableRef={patientTableRef}
          onOpenPatientInfoSets={(trigger) => {
            setPatientSetTrigger(trigger);
            setRightOpen(true);
          }}
          docStyle={docStyle}
          onChangeDocStyle={updateDocStyle}
          writingSettings={writingSettings}
          uiSettings={uiSettings}
          onAddWritingNote={addWritingNote}
          onSaveWritingSettings={saveWritingSettings}
          onGenerateWritingDraft={generateA4WritingDraft}
          workStatus={visibleMascotWork ? {
            activity: visibleMascotWork.activity,
            startedAt: visibleMascotWork.startedAt,
            message: visibleMascotWork.activity === 'edit' ? editStatusMsg : undefined,
            model: visibleMascotWork.model,
            effort: visibleMascotWork.effort,
          } : undefined}
          onApplyWritingDraft={(body, draft) => {
            const current = getCaseById(curCase.id);
            if (!current || curCaseIdRef.current !== current.id || (current.originalDetail ?? current.detail) !== body) return false;
            updateCaseById(current.id, (item) => (
              (item.originalDetail ?? item.detail) === body ? applyWritingDraftWithClarifications(item, draft) : item
            ), true);
            return true;
          }}
          onUpdateCase={updateCurCase}
          onRunEdit={() => { void runEditProofread(); }}
          onRunReview={() => { void runReview(); }}
          onAnswerEditQuestion={handleAnswerEditQuestion}
          onRerunEditWithAnswers={handleRerunEditWithAnswers}
          onApplyAnswer={handleApplyAnswer}
          editBusy={editBusy}
          reviewBusy={reviewBusy}
          onApplyFix={handleApplyFix}
          onUndoFix={handleUndoFix}
          onOpenReportConfig={() => setActiveModal('reportConfig')}
          reportScopedRules={reportScopedRulesByCase[curCase.id] ?? []}
          opinionStyleBusy={opinionStyleBusy}
          ruleSuggestBusy={ruleSuggestBusy}
          canUndoOpinionStyle={styleRuleUndo?.caseId === curCase.id}
          onPreviewOpinionStyle={handlePreviewOpinionStyle}
          onSuggestRulesFromDiff={handleSuggestRulesFromDiff}
          onApplyOpinionStyle={handleApplyOpinionStyle}
          onUndoOpinionStyle={handleUndoOpinionStyle}
          onOpenKaers={() => setActiveModal('kaers')}
          onOpenEvidence={() => setActiveModal('evidence')}
          onParsePatientInfo={() => {
            const snap = getCaseById(curCase.id) || curCase;
            const sourceText = [snap.detail, snap.rawEmr].filter(Boolean).join('\n');
            const nextMeta = parsePatientMetaFromText(sourceText, snap.meta);
            const changedCount = nextMeta.filter((field) => {
              const prevVal = snap.meta.find((m) => m.k === field.k)?.v.trim() || '';
              return field.v.trim() !== '' && field.v.trim() !== prevVal;
            }).length;
            updateCurCase((p) => {
              const val = (k: string) => nextMeta.find((m) => m.k === k)?.v || '';
              return {
                ...p,
                showMeta: true,
                meta: nextMeta,
                patientName: val('성명') || p.patientName,
                regNo: val('등록번호') || p.regNo,
                sexAge: val('성별/연령') || p.sexAge,
                dept: val('진료과') || p.dept,
                dx: val('주진단') || p.dx,
              };
            });
            showToast(
              changedCount > 0
                ? `본문에서 환자 정보 ${changedCount}개 항목을 추출했습니다.`
                : '본문에서 새로 추출할 환자 정보를 찾지 못했습니다.'
            );
          }}
          litBusy={litBusy}
          onFetchLiveLiterature={() => { void handleFetchLiveLiterature(curCase); }}
          onCopyText={(txt, msg) => {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showToast(msg);
          }}
        />

        <RightPanel
          curCase={curCase}
          curStep={curStep}
          patientInfoTools={patientSetTrigger && (
            <PatientInfoSets
              panelRef={patientSetPanelRef}
              customSets={patientInfoSets}
              onChangeSets={updatePatientInfoSets}
              onApply={(fields) => {
                updateCurCase((current) => applyPatientInfoSet(current, fields), true);
                setPatientSetTrigger(null);
                setFocusPatientAfterSet(true);
              }}
              onClose={() => {
                setPatientSetTrigger(null);
                patientSetTrigger.focus({ preventScroll: true });
              }}
            />
          )}
          policy={policy}
          onChangePolicy={(p) => { void handleChangePolicy(p); }}
          evaluationProfiles={reportConfig.evaluationProfiles}
          activeEvaluationProfileId={reportConfig.activeEvaluationProfileId}
          onSelectEvaluationProfile={(profileId) => { void handleSelectEvaluationProfile(profileId); }}
          customDict={customDict}
          editStatusMsg={editStatusMsg}
          editBusy={editBusy}
          reviewBusy={reviewBusy}
          reviewError={reviewError}
          pendingStepConfirm={pendingStepConfirm}
          onConfirmStepJump={() => {
            if (pendingStepConfirm) changeStep(pendingStepConfirm.targetStep);
          }}
          onDismissStepJump={() => setPendingStepConfirm(null)}
          setStep={changeStep}
          onClose={() => setRightOpen(false)}
          onRunEdit={() => { void runEditProofread(); }}
          onRunReview={() => { void runReview(); }}
          onOpenReportConfig={() => setActiveModal('reportConfig')}
          onOpenKaers={() => setActiveModal('kaers')}
          onOpenEvalModal={(tab) => { setEvalTab(tab); setActiveModal('eval'); }}
          onOpenRefModal={(t) => { setModalSubTab(t); setActiveModal('ref'); }}
          onOpenTimelineModal={() => setActiveModal('timeline')}
          onOpenEvidenceModal={() => setActiveModal('evidence')}
          litBusy={litBusy}
          citationAuditBusy={citationAuditBusy}
          onFetchLiveLiterature={() => { void handleFetchLiveLiterature(curCase); }}
          onAuditCitations={() => { void handleAuditCitations(curCase); }}
          onApplyFix={handleApplyFix}
          onUndoFix={handleUndoFix}
          onApplyAllFixes={() => {
            updateCurCase((p) => {
              let nextDetail = p.detail;
              const sorted = [...p.fixes].sort((a, b) => (b.offset ?? 0) - (a.offset ?? 0));
              const appliedIds = new Set<string>();
              for (const fx of sorted) {
                if (fx.applied || fx.dictAdded) continue;
                const res = applyFixAtOffset(nextDetail, fx);
                if (res.applied) {
                  nextDetail = res.nextDetail;
                  appliedIds.add(fx.id);
                }
              }
              const nextFixes = p.fixes.map((fx) =>
                appliedIds.has(fx.id) ? { ...fx, applied: true, appliedTo: fx.sugg } : fx
              );
              const withFixes: AdrCase = {
                ...p,
                originalDetail: p.originalDetail ?? p.detail,
                detail: nextDetail,
                customDetailEdited: true,
                fixes: nextFixes,
              };
              return applyAllStructuredProposals(withFixes);
            }, true, appliedClarificationAnswerIds);
            showToast('표·문장 첨삭 제안을 모두 적용했습니다. 본문 정리본은 [정리본 적용]으로 따로 반영됩니다.');
          }}
          onUndoAllFixes={() => {
            updateCurCase((p) => ({
              ...p,
              detail: p.originalDetail !== undefined ? p.originalDetail : p.detail,
              fixes: p.fixes.map((x) => ({ ...x, applied: false, dictAdded: false, appliedTo: null })),
              pendingProposals: (p.pendingProposals || []).map((sp) => ({ ...sp, applied: false })),
            }), true);
            showToast('적용한 첨삭 제안을 모두 되돌렸습니다.');
          }}
          onApplyProposal={(id) => {
            const targetProposal = (curCase.pendingProposals || []).find((x) => x.id === id);
            if (targetProposal?.kind === 'split') {
              handleApplyReportSplit(id);
              return;
            }
            updateCurCase((p) => {
              const target = (p.pendingProposals || []).find((x) => x.id === id);
              if (!target) return p;
              return applyStructuredProposal(p, target);
            }, true, appliedClarificationAnswerIds);
            if (targetProposal?.kind === 'detail') {
              showToast('정리된 상세내용을 보고서에 반영했습니다. (원문은 ① 쓰기에 보존)');
            }
          }}
          onUndoDetailProposal={handleUndoDetailProposal}
          onAnswerEditQuestion={handleAnswerEditQuestion}
          onApplyAnswer={handleApplyAnswer}
          onFinishClarifications={() => updateCurCase(p => ({ ...p, clarificationEnding: { basis: clarificationBasis(p), status: reviewClarificationGaps(p).length ? 'unconfirmed' : 'verified', gaps: reviewClarificationGaps(p) } }), true)}
          onDeferOpenQuestions={() => {
            updateCurCase((p) => {
              const items = normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions);
              const next = items.map((q) => (
                q.status === 'open' || q.status === 'reopened' || q.status === 'deferred'
                  ? { ...q, status: 'deferred' as const, resolved: false }
                  : q
              ));
              return { ...p, editQuestionItems: next, editQuestions: next.map((q) => q.question) };
            }, true);
            showToast('남은 확인 질문을 보류했습니다. 우측 패널에서 다시 확인할 수 있습니다.');
          }}
          onRerunEditWithAnswers={handleRerunEditWithAnswers}
          onRejectProposal={(id) =>
            updateCurCase((p) => ({
              ...p,
              pendingProposals: (p.pendingProposals || []).map((x) =>
                x.id === id ? { ...x, rejected: true } : x
              ),
            }))
          }
          onAddDictWord={(id) => {
            const fx = curCase.fixes.find((x) => x.id === id);
            if (!fx) return;
            if (!customDict.includes(fx.orig)) updateCustomDict([...customDict, fx.orig]);
            updateCurCase((p) => ({
              ...p,
              fixes: p.fixes.map((x) => (x.id === id ? { ...x, dictAdded: true } : x)),
            }));
          }}
          onApplySafeAbbr={(orig, safe) => {
            updateCurCase((p) => ({
              ...p,
              detail: applySafeAbbrText(p.detail, orig, safe),
              opinion: applySafeAbbrText(p.opinion, orig, safe),
            }), true);
            showToast(`"${orig}" → "${safe}" 안전 치환 완료`);
          }}
          onAskDoubt={(txt) => {
            setChatOpen(true);
            if (composerRef.current) {
              composerRef.current.innerText = `"${txt}" 확인해줘`;
              composerRef.current.focus();
            }
          }}
          onToggleDoubt={(id) =>
            updateCurCase((p) => ({
              ...p,
              evalSummary: {
                ...p.evalSummary,
                doubts: p.evalSummary.doubts.map((d) => (d.id === id ? { ...d, resolved: !d.resolved } : d)),
              },
            }))
          }
          onApplyMeddraTerm={(term, code, targetRowIdx) => {
            updateCurCase((p) => {
              const hasMeddra = p.meddra.some((m) => m.code === code);
              const nextMeddra = hasMeddra ? p.meddra : [{ ko: term, en: term, code }, ...p.meddra];
              const normalizedTerm = term.trim().toLowerCase();
              const resolvedIdx =
                targetRowIdx !== undefined && targetRowIdx >= 0 && targetRowIdx < p.adrRows.length
                  ? targetRowIdx
                  : (() => {
                      const byCode = p.adrRows.findIndex((row) => row.meddra.trim() === code.trim());
                      if (byCode >= 0) return byCode;
                      return p.adrRows.findIndex(
                        (row) =>
                          isPlaceholderText(row.term) ||
                          row.term.trim().toLowerCase() === normalizedTerm,
                      );
                    })();
              const nextAdrRows =
                resolvedIdx >= 0
                  ? p.adrRows.map((row, idx) => (idx === resolvedIdx ? { ...row, term, meddra: code } : row))
                  : [
                      ...p.adrRows,
                      { term, meddra: code, startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '', action: '' },
                    ];
              return { ...p, meddra: nextMeddra, adrRows: nextAdrRows };
            }, true);
            showToast(`MedDRA "${term}(${code})"을(를) 이상반응 표에 적용했습니다.`);
          }}
          onCopyText={(txt, msg) => {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showToast(msg);
          }}
          onJumpToField={handleJumpToField}
        />
      </main>

      {selectionQuote && (
        <div className="float-selection-actions" style={{ left: selectionQuote.left, top: selectionQuote.top }}>
          {selectionQuote.text.length >= 2 && (
            <button
              type="button"
              className="float-quote-btn"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setChatOpen(true);
                if (composerRef.current) {
                  appendChatQuote(composerRef.current, selectionQuote.text);
                }
                setSelectionQuote(null);
              }}
            >
              채팅에 추가
            </button>
          )}
          {curStep === 1 && selectionQuote.caseId === curCase.id && selectionQuote.noteAnchor && (
            <button
              type="button"
              className="float-quote-btn"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!selectionQuote.noteAnchor) return;
                addWritingNote(selectionQuote.noteAnchor);
                window.getSelection()?.removeAllRanges();
                setSelectionQuote(null);
              }}
            >
              메모에 추가
            </button>
          )}
        </div>
      )}

        </>
      )}

      {view === 'home' && showPrismIntro && (
        <PrismIntro
          onComplete={() => {
            setShowPrismIntro(false);
            if (pendingOnboardingAfterIntro) {
              setPendingOnboardingAfterIntro(false);
              setSettingsMode('card');
              setActiveModal((prev) => prev ?? 'settings');
            }
          }}
        />
      )}

      {reviewGate && reviewGate.caseId === curCase.id && (() => {
        const allNormalized = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
        const openQs = reviewOpenQuestions(allNormalized);
        const deferredCount = allNormalized.filter((q) => q.status === 'deferred').length;
        const hasUnresolved = allNormalized.some(
          (q) => q.status === 'open' || q.status === 'reopened' || q.status === 'deferred',
        );
        return (
          <div className="modal-backdrop open" role="presentation">
            <div className="modal review-gate-modal" role="dialog" aria-modal="true" aria-label="리뷰 전 확인">
              <div className="modal-head">
                <h3>리뷰 전 확인</h3>
                <button type="button" className="icon-xs" aria-label="확인 창 닫기" onClick={cancelReviewGate}>×</button>
              </div>
              <div className="modal-body">
                {openQs.length > 0 ? (
                  <EditQuestionsCard
                    bare
                    evidence={curCase.evidence}
                    progress={{
                      current: Math.max(1, reviewGate.questions.findIndex((q) => q.id === openQs[0].id) + 1),
                      total: reviewGate.questions.length,
                    }}
                    items={openQs.slice(0, 1)}
                    editBusy={editBusy}
                    onAnswerEditQuestion={handleAnswerEditQuestion}
                    onApplyAnswer={handleApplyAnswer}
                  />
                ) : (
                  <div className="review-gate-summary">
                    <strong>
                      {deferredCount > 0 ? `보류한 질문 ${deferredCount}건이 있습니다.` : '남은 질문이 없습니다.'}
                    </strong>
                    <p>
                      {deferredCount > 0
                        ? '보류한 질문을 확인하거나 미확인 상태로 리뷰를 진행할 수 있습니다.'
                        : '현재 근거를 바탕으로 리뷰를 시작할 수 있습니다.'}
                    </p>
                  </div>
                )}
              </div>
              <div className="review-gate-foot">
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => { cancelReviewGate(); setRightOpen(true); }}
                >
                  질문 확인하기
                </button>
                <button
                  type="button"
                  className="btn-primary-sm"
                  onClick={() => { resolveReviewGate(true); }}
                >
                  {hasUnresolved ? '미확인 상태로 리뷰' : '확인 후 리뷰'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {availableUpdate && <UpdatePrompt update={availableUpdate} ready={workspaceLoaded} workInProgress={pendingMascotWork.length > 0 || backgroundWork > 0}
        onClose={() => setAvailableUpdate(null)} beforeInstall={async () => {
          await flushPendingSaves();
          await saveSettingsSnapshot();
        }} />}
      <Modals
        onUpdateAvailable={setAvailableUpdate}
        activeModal={activeModal}
        evalTab={evalTab}
        setEvalTab={setEvalTab}
        settingsMode={settingsMode}
        setSettingsMode={setSettingsMode}
        settingsTab={settingsTab}
        setSettingsTab={setSettingsTab}
        subTab={modalSubTab}
        setSubTab={setModalSubTab}
        closeModal={() => {
          if (activeModal === 'settings' && !onboardingDoneRef.current) {
            completeOnboarding(true);
            return;
          }
          setActiveModal(null);
        }}
        onFinishOnboarding={() => completeOnboarding(false)}
        curCase={curCase}
        policy={policy}
        onChangePolicy={(p) => { void handleChangePolicy(p); }}
        onApplyEvaluationConfig={(draft) => { void handleApplyEvaluationConfig(draft); }}
        onExtractRulesFromLongText={handleExtractRulesFromLongText}
        reportConfig={reportConfig}
        setReportConfig={updateReportConfig}
        llmConfig={llmConfig}
        setLlmConfig={updateLlmConfig}
        providerStatuses={providerStatuses}
        onRefreshProviders={refreshProviders}
        customDict={customDict}
        setCustomDict={updateCustomDict}
        userRefs={userRefs}
        setUserRefs={updateUserRefs}
        pathBCases={pathBCases}
        setPathBCases={updatePathBCases}
        meddraStatus={meddraStatus}
        onRefreshMeddraStatus={refreshMeddraStatus}
        onImportMeddra={applyMeddraImportCount}
        onApplyMeddraTerm={(term, code) => {
          updateCurCase((p) => {
            const hasMeddra = p.meddra.some((m) => m.code === code);
            const nextMeddra = hasMeddra ? p.meddra : [{ ko: term, en: term, code }, ...p.meddra];
            const nextAdrRows =
              p.adrRows.length > 0
                ? p.adrRows.map((row, idx) => (idx === 0 ? { ...row, term, meddra: code } : row))
                : [{ term, meddra: code, startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '', action: '' }];
            return { ...p, meddra: nextMeddra, adrRows: nextAdrRows };
          }, true);
          showToast(`MedDRA "${term}(${code})"을(를) 이상반응 표에 적용했습니다.`);
        }}
        onCopyText={(txt, msg) => {
          navigator.clipboard?.writeText(txt).catch(() => {});
          showToast(msg);
        }}
        onUpdateEvalSummary={(patch, silent) => {
          updateCurCase((p) => ({
            ...p,
            evalSummary: { ...p.evalSummary, ...patch },
          }), !silent);
          if (!silent) showToast('인과성 · 중증도 판정을 반영했습니다.');
        }}
        onToast={showToast}
        onOpenPhiPreview={() => setPhiPreviewOpen(true)}
        uiSettings={uiSettings}
        onUpdateUiSettings={updateUiSettings}
        theme={theme}
        onUpdateTheme={setTheme}
      />

      {pendingPhiConfirm && (
        <PhiConfirmModal
          key={pendingPhiConfirm.requestId ?? 'confirm'}
          mode="confirm"
          actionLabel={pendingPhiConfirm.actionLabel}
          providerLabel={pendingPhiConfirm.providerLabel}
          text={pendingPhiConfirm.text}
          patientNames={pendingPhiConfirm.patientNames}
          structuredMaskTerms={pendingPhiConfirm.structuredMaskTerms}
          initialExtraTerms={pendingPhiConfirm.initialExtraTerms}
          imagesBase64={pendingPhiConfirm.imagesBase64}
          onCancel={() => resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] })}
          onConfirm={(extraMaskTerms, confirmedImages) =>
            resolvePhiConfirmation({
              proceed: true,
              extraMaskTerms,
              imagesBase64: confirmedImages,
              allowCloudImages: Boolean(pendingPhiConfirm.imagesBase64?.length),
            })
          }
        />
      )}

      {!pendingPhiConfirm && phiPreviewOpen && (
        <PhiConfirmModal
          mode="preview"
          text={buildCasePhiPreviewText(curCase)}
          patientNames={collectPatientNames(curCase, '')}
          structuredMaskTerms={collectStructuredPhiTerms(curCase)}
          onCancel={() => setPhiPreviewOpen(false)}
        />
      )}

      {saveFailures.length > 0 && (
        <div role="alert" className="toast show" style={{ bottom: '5rem' }}>
          <span>문서 {saveFailures.length}건을 저장하지 못했습니다. 현재 내용은 열려 있는 동안 유지됩니다.</span>
          <button type="button" className="toast-undo-btn" onClick={() => { void retryFailedSaves(); }}>다시 저장</button>
          {closeBlocked && !confirmDiscardOnClose && <button type="button" className="toast-undo-btn" onClick={() => setConfirmDiscardOnClose(true)}>저장하지 않고 종료</button>}
          {closeBlocked && confirmDiscardOnClose && <>
            <span>저장되지 않은 변경 사항이 사라집니다.</span>
            <button type="button" className="toast-undo-btn" onClick={() => setConfirmDiscardOnClose(false)}>취소</button>
            <button type="button" className="toast-undo-btn" onClick={() => { void discardAndClose(); }}>변경 사항 버리고 종료</button>
          </>}
        </div>
      )}
      {deleteUndo ? (
        <div className="toast show" role="status">
          <span>"{deleteUndo.item.title || deleteUndo.item.shortLabel || '문서'}" 삭제됨</span>
          <button type="button" className="toast-undo-btn" onClick={() => { void handleUndoDelete(); }}>
            실행 취소
          </button>
        </div>
      ) : (
        toastMsg && <div className="toast show" role="status" aria-live="polite">{toastMsg}</div>
      )}
    </>
  );
};
