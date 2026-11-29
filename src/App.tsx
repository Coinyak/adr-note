import React, { useEffect, useMemo, useRef, useState } from 'react';
import { A4Workspace } from './components/A4Workspace';
import { ChatPane } from './components/ChatPane';
import { HomeLibrary } from './components/HomeLibrary';
import { Modals, type SettingsMode, type SettingsTab } from './components/Modals';
import { RightPanel } from './components/RightPanel';
import { TopHeader } from './components/TopHeader';
import {
  createBlankCase,
  DEFAULT_DOC_STYLE,
  DEFAULT_REPORT_CONFIG,
  SAMPLE_CASES,
} from './data/seedCases';
import {
  deleteCaseSafe,
  detectProvidersSafe,
  evaluateCausalitySafe,
  fetchLiteratureSafe,
  getWorkspacePathSafe,
  loadCasesSafe,
  readDictionarySafe,
  readPathBCasesSafe,
  readSettingsSafe,
  readStyleRulesSafe,
  readWikiRefsSafe,
  saveCaseSafe,
  saveDictionarySafe,
  savePathBCasesSafe,
  saveSettingsSafe,
  saveStyleRulesSafe,
  saveWikiRefsSafe,
  sendLlmChatSafe,
  type ClinicalFactsPayload,
  type PersistedSettings,
} from './services/tauriBridge';
import './styles/app.css';
import type {
  AdrCase,
  ChatMessage,
  ChatScope,
  ChatThread,
  CustomRule,
  DeskTheme,
  DocStyle,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  ReasoningEffort,
  ReportConfig,
  UserRefItem,
  WorkflowStep,
} from './types/adr';
import {
  buildCasualSystemPrompt,
  buildQuestionSystemPrompt,
  buildReportSystemPrompt,
  classifyChatIntent,
  reasoningEffortNote,
} from './utils/chatPrompt';
import {
  applySafeAbbrText,
  parsePatientMetaFromText,
  rebuildCaseTexts,
} from './utils/ruleEngine';

function parseStyleRulesMd(md: string): CustomRule[] {
  const rules: CustomRule[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s*\[( |x|X)\]\s+(.+?)\s*$/);
    if (m) {
      rules.push({
        id: `cr_disk_${rules.length}`,
        enabled: m[1].toLowerCase() === 'x',
        text: m[2],
      });
    }
  }
  return rules;
}

function collectPatientNames(c: AdrCase, extraText: string): string[] {
  const names = new Set<string>();
  if (c.patientName.trim()) names.add(c.patientName.trim());
  for (const m of c.meta) {
    if ((m.k.includes('성명') || m.k.includes('환자')) && m.v.trim()) {
      names.add(m.v.trim());
    }
  }
  const combined = `${c.rawEmr}\n${c.detail}\n${extraText}`;
  const reLabel = /(?:성명|환자(?:명)?)\s*[:：]\s*([가-힣A-Za-z*○]{2,12})/g;
  let match: RegExpExecArray | null;
  while ((match = reLabel.exec(combined)) !== null) {
    names.add(match[1].trim());
  }
  const reMask = /([가-힣][OO○*]{2})/g;
  while ((match = reMask.exec(combined)) !== null) {
    names.add(match[1].trim());
  }
  return Array.from(names);
}

function deriveClinicalFacts(c: AdrCase): ClinicalFactsPayload | null {
  if (c.isBlank && c.suspectRows.length === 0 && c.adrRows.length === 0) {
    return null;
  }
  const firstSuspect = c.suspectRows[0];
  const hasStopped =
    firstSuspect?.action === '투여중지' ||
    firstSuspect?.action === '용량감소' ||
    /중단|중지|감량/.test(c.detail);
  const rechallengeRecurred =
    firstSuspect?.rechallenge === '재투여함 - 이상사례 재발'
      ? true
      : firstSuspect?.rechallenge === '재투여함 - 재발 안됨'
        ? false
        : null;
  const saeText = c.adrRows.map((a) => a.sae).join(' ');
  const saeHosp = /입원/.test(saeText);
  const saeMedImp = /중대/.test(saeText) && !/비중대/.test(saeText);
  return {
    temporalOk: c.suspectRows.length > 0 && c.adrRows.length > 0 ? true : null,
    dechallengeImproved: hasStopped ? true : null,
    priorExposureAdr: null,
    concomCanExplain: c.concomRows.length > 0 ? null : false,
    nonDrugExplain: false,
    labelStatus: c.evidence.length > 0 ? 'labeled' : 'unknown',
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: c.detail.length > 30,
    delayedAfterStop: /퇴원|지연|수일/.test(c.detail),
    firstDoseIrr: /주입관련반응|\bIRR\b|infusion[- ]related/i.test(`${c.title} ${c.detail}`),
    ctcaeGrade: c.severityRank || 2,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
}

function evaluateFactsLocalFallback(facts: ClinicalFactsPayload, p: PolicyMode): { who: string; kor: string; naranjo: string } {
  const strictDowngrade = p === 'strict' && (facts.delayedAfterStop || facts.concomCanExplain === null);
  const who =
    facts.temporalOk === false
      ? 'Unlikely (가능성 적음)'
      : facts.temporalOk && facts.dechallengeImproved && facts.concomCanExplain === false && facts.nonDrugExplain === false && facts.rechallengeRecurred
        ? 'Certain (확실함)'
        : facts.temporalOk && facts.dechallengeImproved && !strictDowngrade && facts.concomCanExplain !== true && facts.nonDrugExplain !== true
          ? 'Probable (상당히 확실함)'
          : facts.temporalOk
            ? 'Possible (가능함)'
            : 'Unassessable (평가불가)';
  const korScore =
    (facts.temporalOk ? 3 : 0) +
    (facts.dechallengeImproved ? 3 : 0) +
    (facts.concomCanExplain === false ? 2 : 0) +
    (facts.nonDrugExplain === false ? 1 : 0) +
    (facts.labelStatus === 'labeled' ? 3 : 0) +
    (facts.rechallengeRecurred === true ? 3 : facts.rechallengeRecurred === false ? -2 : 0);
  const korBand = korScore >= 12 ? 'Certain' : korScore >= 6 ? 'Probable' : korScore >= 2 ? 'Possible' : 'Unlikely';
  const narScore =
    (facts.labelStatus === 'labeled' ? 1 : 0) +
    (facts.temporalOk ? 2 : 0) +
    (facts.dechallengeImproved ? 1 : 0) +
    (facts.rechallengeRecurred === true ? 2 : facts.rechallengeRecurred === false ? -1 : 0) +
    (facts.concomCanExplain === false && facts.nonDrugExplain === false ? 2 : 0) +
    (facts.objectiveEvidence ? 1 : 0);
  const narBand = narScore >= 9 ? 'Definite' : narScore >= 5 ? 'Probable' : narScore >= 1 ? 'Possible' : 'Doubtful';
  return {
    who,
    kor: `${korScore}점 (${korBand})`,
    naranjo: `${narScore}점 (${narBand})`,
  };
}

export const App: React.FC = () => {
  const [view, setView] = useState<'home' | 'editor'>('home');
  const [theme, setTheme] = useState<DeskTheme>('clean');
  const [autosaveOn, setAutosaveOn] = useState(true);
  const [chatOpen, setChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 820 : true));
  const [rightOpen, setRightOpen] = useState(true);
  const [curStep, setCurStep] = useState<WorkflowStep>(1);
  const [showRuby, setShowRuby] = useState(true);
  const [policy, setPolicy] = useState<PolicyMode>('clinical');
  const [chatScope, setChatScope] = useState<ChatScope>('write');
  const [reportConfig, setReportConfig] = useState<ReportConfig>(DEFAULT_REPORT_CONFIG);
  const [docStyle, setDocStyle] = useState<DocStyle>(DEFAULT_DOC_STYLE);
  const [cases, setCases] = useState<AdrCase[]>([]);
  const [curCaseId, setCurCaseId] = useState<string>('');
  const [undoByCase, setUndoByCase] = useState<Record<string, AdrCase[]>>({});
  const [redoByCase, setRedoByCase] = useState<Record<string, AdrCase[]>>({});
  const [customDict, setCustomDict] = useState<string[]>([]);
  const [userRefs, setUserRefs] = useState<UserRefItem[]>([]);
  const [pathBCases, setPathBCases] = useState<PathBCase[]>([]);
  const [meddraCount, setMeddraCount] = useState(0);
  const [workspacePath, setWorkspacePath] = useState('~/Documents/ADR_Workspace');
  const [llmConfig, setLlmConfig] = useState<LlmConfig>({
    provider: 'auto',
    model: '',
    ollamaLocalUrl: 'http://127.0.0.1:11434',
    ollamaCloudUrl: 'https://ollama.com',
    customBaseUrl: '',
    maskPhiForCloud: true,
    enabledProviders: [],
    visibleModels: {},
    reasoningEffort: 'auto',
  });
  const [providerStatuses, setProviderStatuses] = useState<ProviderStatus[]>([]);
  const [chatThreads, setChatThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>(() => `thread_${Date.now()}`);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [settingsMode, setSettingsMode] = useState<SettingsMode>('card');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('ai');
  const [modalSubTab, setModalSubTab] = useState<string>('wiki');
  const [toastMsg, setToastMsg] = useState<string>('');
  const [selectionQuote, setSelectionQuote] = useState<{ text: string; left: number; top: number } | null>(null);

  const composerRef = useRef<HTMLDivElement | null>(null);
  const pendingSaveIdsRef = useRef<Set<string>>(new Set());
  const onboardingDoneRef = useRef(false);
  const casesRef = useRef<AdrCase[]>(cases);
  casesRef.current = cases;
  const activeThreadIdRef = useRef<string>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const chatThreadsRef = useRef<ChatThread[]>(chatThreads);
  chatThreadsRef.current = chatThreads;
  const latestSettingsRef = useRef<PersistedSettings>({
    onboardingDone: false,
    policy,
    llmConfig,
    reportConfig,
    docStyle,
    chatThreads,
  });
  const providerProbeSeqRef = useRef(0);
  const urlProbeTimerRef = useRef<number | null>(null);
  const fallbackBlankCase = useMemo(() => createBlankCase(), []);
  const curCase = cases.find((c) => c.id === curCaseId) || cases[0] || fallbackBlankCase;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!autosaveOn || pendingSaveIdsRef.current.size === 0) return;
    const ids = Array.from(pendingSaveIdsRef.current);
    pendingSaveIdsRef.current.clear();
    for (const id of ids) {
      const target = cases.find((c) => c.id === id);
      if (target) {
        saveCaseSafe(target.id, target.title, target.dateSort, JSON.stringify(target)).catch(() => {});
      }
    }
  }, [cases, autosaveOn]);

  useEffect(() => {
    let cancelled = false;
    getWorkspacePathSafe().then((p) => { if (!cancelled) setWorkspacePath(p); }).catch(() => {});
    const initProbeSeq = ++providerProbeSeqRef.current;
    detectProvidersSafe(llmConfig)
      .then((list) => {
        if (!cancelled && initProbeSeq === providerProbeSeqRef.current) setProviderStatuses(list);
      })
      .catch(() => {});
    Promise.all([
      loadCasesSafe(),
      readStyleRulesSafe(),
      readDictionarySafe(),
      readPathBCasesSafe(),
      readWikiRefsSafe(),
      readSettingsSafe(),
    ])
      .then(([savedJsons, savedRulesMd, savedDict, savedPathB, savedRefs, savedSettings]) => {
        if (cancelled) return;
        if (savedDict && savedDict.length > 0) setCustomDict(savedDict);
        if (savedPathB && savedPathB.length > 0) setPathBCases(savedPathB);
        if (savedRefs && savedRefs.length > 0) setUserRefs(savedRefs);

        let loadedCfg = reportConfig;
        if (savedSettings?.reportConfig) {
          loadedCfg = { ...reportConfig, ...savedSettings.reportConfig };
          setReportConfig(loadedCfg);
        }
        let loadedLlm = llmConfig;
        if (savedSettings?.llmConfig) {
          loadedLlm = { ...llmConfig, ...savedSettings.llmConfig };
          setLlmConfig(loadedLlm);
          const seq = ++providerProbeSeqRef.current;
          detectProvidersSafe(loadedLlm)
            .then((list) => {
              if (!cancelled && seq === providerProbeSeqRef.current) setProviderStatuses(list);
            })
            .catch(() => {});
        }
        const loadedPolicy = savedSettings?.policy ?? policy;
        if (savedSettings?.policy) {
          setPolicy(savedSettings.policy);
        }
        const loadedDocStyle = savedSettings?.docStyle ? { ...DEFAULT_DOC_STYLE, ...savedSettings.docStyle } : docStyle;
        if (savedSettings?.docStyle) {
          setDocStyle(loadedDocStyle);
        }
        const loadedThreads =
          savedSettings?.chatThreads && Array.isArray(savedSettings.chatThreads)
            ? savedSettings.chatThreads
            : chatThreads;
        if (savedSettings?.chatThreads && Array.isArray(savedSettings.chatThreads)) {
          chatThreadsRef.current = savedSettings.chatThreads;
          setChatThreads(savedSettings.chatThreads);
        }
        if (savedSettings?.onboardingDone) {
          onboardingDoneRef.current = true;
        } else {
          setSettingsMode('card');
          setActiveModal((prev) => prev ?? 'settings');
        }
        latestSettingsRef.current = {
          onboardingDone: onboardingDoneRef.current,
          policy: loadedPolicy,
          llmConfig: loadedLlm,
          reportConfig: loadedCfg,
          docStyle: loadedDocStyle,
          chatThreads: loadedThreads,
        };

        if (savedRulesMd) {
          const parsedRules = parseStyleRulesMd(savedRulesMd);
          if (parsedRules.length > 0) {
            loadedCfg = { ...loadedCfg, customRules: parsedRules };
            latestSettingsRef.current = { ...latestSettingsRef.current, reportConfig: loadedCfg };
            setReportConfig(loadedCfg);
          }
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
            setCases(parsedCases);
            setCurCaseId(parsedCases[0].id);
            setCurStep(parsedCases[0].isBlank ? 1 : 3);
          }
        } else if (loadedCfg !== reportConfig) {
          setCases((prev) => prev.map((c) => rebuildCaseTexts(c, loadedCfg, false)));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (urlProbeTimerRef.current) {
        window.clearTimeout(urlProbeTimerRef.current);
        urlProbeTimerRef.current = null;
      }
    };
    // Startup initialization only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 820) setChatOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onMouseUp = () => {
      const sel = window.getSelection();
      const txt = sel ? sel.toString().trim() : '';
      if (txt.length >= 2 && sel && sel.rangeCount > 0) {
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        setSelectionQuote({
          text: txt.slice(0, 120),
          left: Math.max(16, Math.min(window.innerWidth - 130, rect.left + rect.width / 2 - 55)),
          top: Math.max(54, rect.top - 36),
        });
      } else {
        setSelectionQuote(null);
      }
    };
    document.addEventListener('mouseup', onMouseUp);
    return () => document.removeEventListener('mouseup', onMouseUp);
  }, []);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 2600);
  };

  const updateCaseById = (
    targetId: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo = false
  ) => {
    if (pushUndo) {
      const currentTarget = casesRef.current.find((c) => c.id === targetId);
      if (currentTarget) {
        setUndoByCase((u) => ({
          ...u,
          [targetId]: [...(u[targetId] || []).slice(-29), currentTarget],
        }));
        setRedoByCase((r) => ({ ...r, [targetId]: [] }));
      }
    }
    pendingSaveIdsRef.current.add(targetId);
    setCases((prev) => prev.map((c) => (c.id === targetId ? updater(c) : c)));
  };

  const updateCurCase = (updater: (prev: AdrCase) => AdrCase, pushUndo = false) => {
    updateCaseById(curCase.id, updater, pushUndo);
  };

  const updateCustomDict = (next: string[]) => {
    setCustomDict(next);
    saveDictionarySafe(next).catch(() => {});
  };

  const updateUserRefs = (next: UserRefItem[]) => {
    setUserRefs(next);
    saveWikiRefsSafe(next).catch(() => {});
  };

  const updatePathBCases = (next: PathBCase[]) => {
    setPathBCases(next);
    savePathBCasesSafe(next).catch(() => {});
  };

  const saveCurrentCase = async () => {
    if (view !== 'editor' || casesRef.current.length === 0) return;
    try {
      await saveCaseSafe(curCase.id, curCase.title, curCase.dateSort, JSON.stringify(curCase));
      showToast('저장했습니다.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`저장 실패: ${msg}`);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (view !== 'editor' || casesRef.current.length === 0) return;
        saveCaseSafe(curCase.id, curCase.title, curCase.dateSort, JSON.stringify(curCase))
          .then(() => showToast('저장했습니다.'))
          .catch((err) => showToast(`저장 실패: ${err instanceof Error ? err.message : String(err)}`));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [curCase, view]);

  const persistSettings = (patch: Partial<PersistedSettings> = {}) => {
    const next: PersistedSettings = {
      ...latestSettingsRef.current,
      onboardingDone: onboardingDoneRef.current,
      ...patch,
    };
    latestSettingsRef.current = next;
    saveSettingsSafe(next).catch(() => {});
  };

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

  const commitMessagesToThread = (threadId: string, nextMessages: ChatMessage[]) => {
    if (activeThreadIdRef.current === threadId) {
      setMessages(nextMessages);
    }
    if (nextMessages.length === 0) return;
    const firstUser = nextMessages.find((m) => m.sender === 'user');
    const title = (firstUser?.text || '대화').replace(/^\[[^\]]+\]\s*/, '').slice(0, 34) || '대화';
    const updatedAt = new Date().toISOString().slice(0, 10);
    const rest = chatThreadsRef.current.filter((t) => t.id !== threadId);
    const next = [{ id: threadId, title, updatedAt, messages: nextMessages }, ...rest].slice(0, 20);
    chatThreadsRef.current = next;
    setChatThreads(next);
    persistSettings({ chatThreads: next });
  };

  const handleNewThread = () => {
    const nextId = `thread_${Date.now()}`;
    activeThreadIdRef.current = nextId;
    setActiveThreadId(nextId);
    setMessages([]);
  };

  const handleSelectThread = (id: string) => {
    const found = chatThreadsRef.current.find((t) => t.id === id);
    if (!found) return;
    activeThreadIdRef.current = found.id;
    setActiveThreadId(found.id);
    setMessages(found.messages);
  };

  const handleDeleteThread = (id: string) => {
    const next = chatThreadsRef.current.filter((t) => t.id !== id);
    chatThreadsRef.current = next;
    setChatThreads(next);
    persistSettings({ chatThreads: next });
    if (activeThreadIdRef.current === id) {
      handleNewThread();
    }
  };

  const updateReportConfig = (nextCfg: ReportConfig) => {
    setReportConfig(nextCfg);
    setCases((prev) => prev.map((c) => rebuildCaseTexts(c, nextCfg, false)));
    const md = nextCfg.customRules.map((r) => `- [${r.enabled ? 'x' : ' '}] ${r.text}`).join('\n');
    saveStyleRulesSafe(`# ADR Note 자유 작성 규칙\n${md}`).catch(() => {});
    persistSettings({ reportConfig: nextCfg });
  };

  const refreshProviders = async (overrideCfg?: LlmConfig) => {
    const target = overrideCfg ?? llmConfig;
    const seq = ++providerProbeSeqRef.current;
    const next = await detectProvidersSafe(target).catch(() => providerStatuses);
    if (seq === providerProbeSeqRef.current) {
      setProviderStatuses(next);
    }
  };

  const updateLlmConfig = (nextLlm: LlmConfig) => {
    const enabledChanged =
      JSON.stringify(nextLlm.enabledProviders || []) !== JSON.stringify(llmConfig.enabledProviders || []);
    const urlChanged =
      nextLlm.ollamaLocalUrl !== llmConfig.ollamaLocalUrl ||
      nextLlm.ollamaCloudUrl !== llmConfig.ollamaCloudUrl ||
      nextLlm.customBaseUrl !== llmConfig.customBaseUrl;
    setLlmConfig(nextLlm);
    persistSettings({ llmConfig: nextLlm });
    if (enabledChanged) {
      if (urlProbeTimerRef.current) {
        window.clearTimeout(urlProbeTimerRef.current);
        urlProbeTimerRef.current = null;
      }
      void refreshProviders(nextLlm);
    } else if (urlChanged) {
      if (urlProbeTimerRef.current) window.clearTimeout(urlProbeTimerRef.current);
      urlProbeTimerRef.current = window.setTimeout(() => {
        urlProbeTimerRef.current = null;
        void refreshProviders(nextLlm);
      }, 450);
    }
  };

  const updateDocStyle = (next: DocStyle) => {
    setDocStyle(next);
    persistSettings({ docStyle: next });
  };

  const handleCreateNewDoc = () => {
    const blank = createBlankCase();
    setCases((prev) => [blank, ...prev]);
    setCurCaseId(blank.id);
    setCurStep(1);
    setView('editor');
  };

  const handleOpenDoc = (id: string) => {
    const target = cases.find((c) => c.id === id);
    if (!target) return;
    setCurCaseId(target.id);
    setCurStep(target.isBlank ? 1 : 3);
    setView('editor');
  };

  const handleGoHome = () => {
    const isDiscardedBlank = (c: AdrCase) =>
      c.isBlank &&
      !c.title.trim() &&
      !c.detail.trim() &&
      c.adrRows.length === 0 &&
      c.suspectRows.length === 0;
    const discarded = casesRef.current.filter(isDiscardedBlank);
    for (const d of discarded) {
      deleteCaseSafe(d.id).catch(() => {});
    }
    setCases((prev) => prev.filter((c) => !isDiscardedBlank(c)));
    setView('home');
  };

  const handleDeleteDoc = async (id: string) => {
    try {
      await deleteCaseSafe(id);
      setCases((prev) => prev.filter((c) => c.id !== id));
      if (curCaseId === id) setCurCaseId('');
      showToast('문서를 삭제했습니다.');
    } catch (err) {
      showToast(`삭제 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const loadSampleCases = () => {
    const existing = new Set(cases.map((c) => c.id));
    const samples = SAMPLE_CASES.filter((s) => !existing.has(s.id)).map((s) => rebuildCaseTexts(s, reportConfig, true));
    const nextCases = [...samples, ...cases.filter((c) => !(c.isBlank && !c.detail.trim() && !c.title.trim()))];
    setCases(nextCases.length ? nextCases : cases);
    if (view === 'editor') {
      const first = samples[0] || SAMPLE_CASES.find((s) => existing.has(s.id));
      if (first) setCurCaseId(first.id);
      setCurStep(3);
    }
    showToast('예시 사례 3건을 불러왔습니다.');
  };

  const handleChangePolicy = async (p: PolicyMode) => {
    setPolicy(p);
    persistSettings({ policy: p });
    const targetId = curCase.id;
    const facts = deriveClinicalFacts(curCase);
    if (!facts) {
      updateCaseById(targetId, (prev) => ({
        ...prev,
        evalSummary: {
          ...prev.evalSummary,
          who: '미평가',
          kor: '미평가',
          naranjo: '미평가',
        },
      }));
      return;
    }
    const remoteEval = await evaluateCausalitySafe(facts, p).catch(() => null);
    const computed = remoteEval
      ? {
          who: remoteEval.whoGrade,
          kor: `${remoteEval.korScore}점 (${remoteEval.korGrade})`,
          naranjo: `${remoteEval.naranjoScore}점 (${remoteEval.naranjoGrade})`,
        }
      : evaluateFactsLocalFallback(facts, p);
    updateCaseById(targetId, (prev) =>
      rebuildCaseTexts(
        {
          ...prev,
          evalSummary: {
            ...prev.evalSummary,
            ...computed,
          },
        },
        reportConfig,
        false
      )
    );
  };

  const completeOnboarding = (skipped: boolean) => {
    onboardingDoneRef.current = true;
    setActiveModal(null);
    persistSettings({ onboardingDone: true });
    showToast(skipped ? '설정은 상단 [설정]에서 언제든 바꿀 수 있습니다.' : '설정을 저장했습니다.');
  };

  const handleSendChat = async (
    text: string,
    attachments: string[],
    imagesBase64: string[] = [],
    attachedTexts: string[] = [],
    scopeOverride?: ChatScope
  ) => {
    const effectiveScope = scopeOverride ?? chatScope;
    const targetCaseId = curCase.id;
    const targetCaseSnap = curCase;
    const threadId = activeThreadIdRef.current;
    const userMsg: ChatMessage = {
      id: `m_${Date.now()}`,
      sender: 'user',
      text: attachments.length ? `[${attachments.join(', ')}] ${text}` : text,
      meta: '나 · 방금',
    };
    const afterUser = [...messages, userMsg];
    commitMessagesToThread(threadId, afterUser);

    if (/(규칙|앞으로|언급하지|존댓말|하지\s*마|하지마|빼고\s*작성|생략해)/.test(text)) {
      const nextCfg: ReportConfig = {
        ...reportConfig,
        customRules: [{ id: `cr_${Date.now()}`, text, enabled: true }, ...reportConfig.customRules],
      };
      updateReportConfig(nextCfg);
      commitMessagesToThread(threadId, [
        ...afterUser,
        { id: `a_${Date.now()}`, sender: 'ai', text: `작성 규칙에 추가했습니다.\n> ${text}`, meta: '규칙' },
      ]);
      return;
    }

    const historyBlock = messages
      .slice(-6)
      .map((m) => `${m.sender === 'user' ? '사용자' : 'AI'}: ${m.text.slice(0, 600)}`)
      .join('\n');
    const attachedBlock = attachedTexts.length ? `\n\n${attachedTexts.join('\n\n')}` : '';
    const intent = classifyChatIntent(text, attachments);
    const clinicalRequest = intent === 'report';
    const activeRules = reportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');

    const basePrompt =
      intent === 'casual'
        ? buildCasualSystemPrompt(historyBlock)
        : intent === 'question'
          ? buildQuestionSystemPrompt(historyBlock, activeRules)
          : buildReportSystemPrompt({
              history: historyBlock,
              scope: effectiveScope,
              reportConfig,
              userRefs,
              pathBCases,
              curCase: targetCaseSnap,
            });
    const effortNote = reasoningEffortNote(llmConfig.reasoningEffort);
    const systemPrompt = effortNote ? `${basePrompt}\n\n${effortNote}` : basePrompt;

    const live = await sendLlmChatSafe({
      config: llmConfig,
      systemPrompt,
      userPrompt: `${text}${attachedBlock}`,
      patientNames: collectPatientNames(targetCaseSnap, `${text}${attachedBlock}`),
      imagesBase64,
    });

    const latestThreadMsgs =
      chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;

    if (live.ok) {
      let cleanReply = live.data.reply;
      let appliedFields: string[] = [];
      if (clinicalRequest) {
        const updateMatch = live.data.reply.match(/```adr-update\s*([\s\S]*?)```/);
        if (updateMatch) {
          try {
            const parsed = JSON.parse(updateMatch[1]) as Partial<Pick<AdrCase, 'title' | 'detail' | 'opinion'>>;
            updateCaseById(
              targetCaseId,
              (prev) => ({
                ...prev,
                title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : prev.title,
                detail: typeof parsed.detail === 'string' ? parsed.detail : prev.detail,
                opinion: typeof parsed.opinion === 'string' ? parsed.opinion : prev.opinion,
                customDetailEdited: typeof parsed.detail === 'string' ? true : prev.customDetailEdited,
                customOpinionEdited: typeof parsed.opinion === 'string' ? true : prev.customOpinionEdited,
              }),
              true
            );
            if (typeof parsed.title === 'string' && parsed.title.trim()) appliedFields.push('제목');
            if (typeof parsed.detail === 'string') appliedFields.push('상세내용');
            if (typeof parsed.opinion === 'string') appliedFields.push('검토의견');
            cleanReply = live.data.reply.replace(/```adr-update[\s\S]*?```/, '').trim();
          } catch {
            // keep plain text reply if JSON fence is malformed
          }
        }
        setCurStep(effectiveScope === 'write' ? 1 : effectiveScope === 'edit' ? 2 : 3);
        if (appliedFields.length > 0) {
          showToast(`AI 결과를 A4 보고서(${appliedFields.join(', ')})에 반영했습니다.`);
        }
      }
      commitMessagesToThread(threadId, [
        ...latestThreadMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: cleanReply || `A4 보고서(${appliedFields.join(', ')})에 반영 완료했습니다.`,
          meta: `${live.data.providerUsed}${llmConfig.model ? ` (${llmConfig.model})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`,
        },
      ]);
      return;
    }

    if (!live.offlinePreview) {
      commitMessagesToThread(threadId, [
        ...latestThreadMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: `AI 호출에 실패했습니다: ${live.error}\n하단 모델 선택 → [모델 관리…]에서 AI 연결을 확인하세요.`,
          meta: 'AI 연결 오류',
        },
      ]);
      showToast(`AI 호출 실패: ${live.error}`);
      return;
    }

    if (intent === 'casual') {
      commitMessagesToThread(threadId, [
        ...latestThreadMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: '안녕하세요. 무엇을 도와드릴까요?',
          meta: 'AI 도우미',
        },
      ]);
      return;
    }

    if (intent === 'question') {
      commitMessagesToThread(threadId, [
        ...latestThreadMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: '웹 미리보기 모드입니다. 데스크톱 앱에서 AI를 연결하면 답변합니다.',
          meta: 'AI 도우미',
        },
      ]);
      return;
    }

    let reply = '';
    if (effectiveScope === 'write') {
      setCurStep(1);
      reply = '초안 단계로 전환했습니다.';
    } else if (effectiveScope === 'edit') {
      setCurStep(2);
      reply = '첨삭 단계로 전환했습니다.';
    } else {
      setCurStep(3);
      reply = '리뷰 단계로 전환했습니다.';
    }

    commitMessagesToThread(threadId, [
      ...latestThreadMsgs,
      {
        id: `a_${Date.now()}`,
        sender: 'ai',
        text: reply,
        meta: 'AI 도우미',
      },
    ]);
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
            onOpenModal={openUnifiedModal}
        onUndo={() => {
          const targetId = curCase.id;
          const stack = undoByCase[targetId] || [];
          if (!stack.length) { showToast('되돌릴 기록이 없습니다.'); return; }
          const last = stack[stack.length - 1];
          setRedoByCase((prev) => ({
            ...prev,
            [targetId]: [...(prev[targetId] || []), curCase],
          }));
          setUndoByCase((prev) => ({
            ...prev,
            [targetId]: stack.slice(0, -1),
          }));
          pendingSaveIdsRef.current.add(targetId);
          setCases((prev) => prev.map((c) => (c.id === targetId ? last : c)));
        }}
        onRedo={() => {
          const targetId = curCase.id;
          const stack = redoByCase[targetId] || [];
          if (!stack.length) { showToast('다시 실행할 항목이 없습니다.'); return; }
          const next = stack[stack.length - 1];
          setUndoByCase((prev) => ({
            ...prev,
            [targetId]: [...(prev[targetId] || []), curCase],
          }));
          setRedoByCase((prev) => ({
            ...prev,
            [targetId]: stack.slice(0, -1),
          }));
          pendingSaveIdsRef.current.add(targetId);
          setCases((prev) => prev.map((c) => (c.id === targetId ? next : c)));
        }}
        onRestore={() => {
          updateCurCase((prev) => rebuildCaseTexts({ ...prev, customDetailEdited: false, customOpinionEdited: false }, reportConfig, true), true);
          showToast('문서를 복원했습니다.');
        }}
        onSaveToast={() => { void saveCurrentCase(); }}
        meddraCount={meddraCount}
      />

      <main className={wsClass} id="workspaceGrid">
        <ChatPane
          messages={messages}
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
          onNewThread={handleNewThread}
          onSelectThread={handleSelectThread}
          onDeleteThread={handleDeleteThread}
          onClose={() => setChatOpen(false)}
          onOpenWiki={() => { setModalSubTab('wiki'); setActiveModal('ref'); }}
          onOpenLlmSettings={() => openUnifiedModal('llm')}
        />

        <A4Workspace
          curCase={curCase}
          curStep={curStep}
          setStep={setCurStep}
          showRuby={showRuby}
          setShowRuby={setShowRuby}
          reportConfig={reportConfig}
          docStyle={docStyle}
          onChangeDocStyle={updateDocStyle}
          onUpdateCase={updateCurCase}
          onOpenReportConfig={() => setActiveModal('reportConfig')}
          onOpenEvidence={() => setActiveModal('evidence')}
          onOpenKaers={() => setActiveModal('kaers')}
          onParsePatientInfo={() => {
            updateCurCase((p) => ({
              ...p,
              showMeta: true,
              meta: parsePatientMetaFromText(p.detail, p.meta),
            }));
            showToast('본문에서 환자 정보를 정리했습니다.');
          }}
          onFetchLiveLiterature={async () => {
            const targetId = curCase.id;
            const firstDrug = curCase.suspectRows[0]?.drug || curCase.suspectedDrug;
            const singleGeneric = curCase.suspectedDrug.split(/[+(,]/)[0].trim();
            const live = await fetchLiteratureSafe(firstDrug, singleGeneric);
            if (live?.length) {
              updateCaseById(targetId, (p) => ({ ...p, evidence: live }));
              showToast('약학정보원 · FDA 실시간 문헌 근거를 갱신했습니다.');
            } else {
              showToast('문헌 링크와 인용 근거를 확인했습니다.');
            }
          }}
          onCopyText={(txt, msg) => {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showToast(msg);
          }}
        />

        <RightPanel
          curCase={curCase}
          curStep={curStep}
          reportConfig={reportConfig}
          customDict={customDict}
          setStep={setCurStep}
          onClose={() => setRightOpen(false)}
          onOpenReportConfig={() => setActiveModal('reportConfig')}
          onOpenEvalModal={() => setActiveModal('eval')}
          onOpenRefModal={(t) => { setModalSubTab(t); setActiveModal('ref'); }}
          onApplyFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx) return p;
              return {
                ...p,
                detail: p.detail.replace(fx.orig, fx.sugg),
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: true, appliedTo: fx.sugg } : x)),
              };
            }, true)
          }
          onUndoFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx) return p;
              return {
                ...p,
                detail: fx.applied && fx.appliedTo ? p.detail.replace(fx.appliedTo, fx.orig) : p.detail,
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: false, dictAdded: false, appliedTo: null } : x)),
              };
            }, true)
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
          onApplyMeddraTerm={(term, code) => {
            updateCurCase((p) => {
              const hasMeddra = p.meddra.some((m) => m.code === code);
              const nextMeddra = hasMeddra ? p.meddra : [{ ko: term, en: term, code }, ...p.meddra];
              const nextAdrRows =
                p.adrRows.length > 0
                  ? p.adrRows.map((row, idx) => (idx === 0 ? { ...row, term, meddra: code } : row))
                  : [{ term, meddra: code, startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }];
              return { ...p, meddra: nextMeddra, adrRows: nextAdrRows };
            }, true);
            showToast(`MedDRA "${term}(${code})"을(를) 이상반응 표에 적용했습니다.`);
          }}
          onCopyText={(txt, msg) => {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showToast(msg);
          }}
        />
      </main>

      {selectionQuote && (
        <button
          type="button"
          className="float-quote-btn show"
          style={{ left: selectionQuote.left, top: selectionQuote.top }}
          onMouseDown={(e) => {
            e.preventDefault();
            setChatOpen(true);
            if (composerRef.current) {
              const span = document.createElement('span');
              span.className = 'chat-inline-quote';
              span.setAttribute('contenteditable', 'false');
              span.textContent = `"${selectionQuote.text}"`;
              composerRef.current.appendChild(span);
              composerRef.current.appendChild(document.createTextNode(' '));
              composerRef.current.focus();
            }
            setSelectionQuote(null);
          }}
        >
          채팅에 추가
        </button>
      )}

        </>
      )}

      <Modals
        activeModal={activeModal}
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
        onSkipOnboarding={() => completeOnboarding(true)}
        curCase={curCase}
        policy={policy}
        onChangePolicy={(p) => { void handleChangePolicy(p); }}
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
        onImportMeddra={setMeddraCount}
        onApplyMeddraTerm={(term, code) => {
          updateCurCase((p) => {
            const hasMeddra = p.meddra.some((m) => m.code === code);
            const nextMeddra = hasMeddra ? p.meddra : [{ ko: term, en: term, code }, ...p.meddra];
            const nextAdrRows =
              p.adrRows.length > 0
                ? p.adrRows.map((row, idx) => (idx === 0 ? { ...row, term, meddra: code } : row))
                : [{ term, meddra: code, startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }];
            return { ...p, meddra: nextMeddra, adrRows: nextAdrRows };
          }, true);
          showToast(`MedDRA "${term}(${code})"을(를) 이상반응 표에 적용했습니다.`);
        }}
        onCopyText={(txt, msg) => {
          navigator.clipboard?.writeText(txt).catch(() => {});
          showToast(msg);
        }}
        onToast={showToast}
      />

      {toastMsg && <div className="toast show">{toastMsg}</div>}
    </>
  );
};
