import React, { useEffect, useMemo, useRef, useState } from 'react';
import { UpdatePrompt } from './components/AppUpdate';
import { A4Workspace } from './components/A4Workspace';
import { ChatPane } from './components/ChatPane';
import { HomeLibrary } from './components/HomeLibrary';
import type { MascotActivity } from './components/Mascot';
import { Modals, type EvaluationProfileDraft, type SettingsMode, type SettingsTab } from './components/Modals';
import { PatientInfoSets } from './components/PatientInfoSets';
import { PhiConfirmModal } from './components/PhiConfirmModal';
import { RightPanel } from './components/RightPanel';
import { TopHeader } from './components/TopHeader';
import {
  createBlankCase,
  DEFAULT_DOC_STYLE,
  DEFAULT_REPORT_CONFIG,
  SAMPLE_CASES,
} from './data/seedCases';
import {
  auditCitationsSafe,
  checkAppUpdateSafe,
  type AppUpdateInfo,
  deleteCaseSafe,
  detectProvidersSafe,
  evaluateCausalitySafe,
  fetchLiteratureSafe,
  getUnsavedCaseIds,
  getWorkspacePathSafe,
  loadCasesSafe,
  listenCodexRuntimeUpdated,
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
  type PersistedSettings,
} from './services/tauriBridge';
import {
  applyA4WritingDraft,
  buildA4WritingSystemPrompt,
  DEFAULT_WRITING_SETTINGS,
  normalizeWritingSettings,
  type WritingDraftResult,
} from './utils/a4Writing';
import { captureWritingAnchor } from './utils/writingNotes';
import './styles/app.css';
import type {
  AdrCase,
  AdrRow,
  ChatChoiceId,
  ChatFieldJump,
  ChatLiteratureRetry,
  ChatMessage,
  ChatProposalCardItem,
  ChatScope,
  ChatSendOptions,
  ChatThread,
  CustomRule,
  DeskTheme,
  DocStyle,
  EditQuestionItem,
  EditQuestionOption,
  EvalTab,
  FailedLiteratureTarget,
  FixSuggestion,
  LiteratureItem,
  LlmConfig,
  PairEval,
  PatientInfoSet,
  PathBCase,
  PolicyMode,
  StructuredProposal,
  ProviderStatus,
  ReasoningEffort,
  ReportConfig,
  StyleRuleScope,
  UserRefItem,
  WorkflowStep,
  WritingNoteAnchor,
} from './types/adr';
import {
  applyDeterministicOpinionStyle,
  buildOpinionStyleSystemPrompt,
  validateStyleOnlyRewrite,
  type OpinionStylePreviewResult,
  type StyleInvarianceCheck,
} from './utils/opinionStyle';
import {
  buildRuleSuggestionPrompt,
  parseRuleSuggestionsResponse,
  type RuleSuggestionCandidate,
  type SuggestedRuleKind,
} from './utils/ruleSuggestion';
import {
  buildCasualSystemPrompt,
  buildQuestionSystemPrompt,
  buildReportSystemPrompt,
  classifyChatIntent,
  getPromptTruncationNotice,
  reasoningEffortNote,
} from './utils/chatPrompt';
import {
  buildAmbiguousChatChoice,
  isChatOnlyRequest,
  messagesBeforeEditedRequest,
  parseChatRuleCommand,
  parseInProgressScopeNarrow,
  parseProposalFollowup,
  resolveLocalChatAction,
} from './utils/chatActions';
import {
  applyAllStructuredProposals,
  applyFixAtOffset,
  applyStructuredProposal,
  buildFixSuggestionsFromDiff,
  buildStructuredProposals,
  buildTimelineFromCase,
  collectCaseDateAndFieldWarnings,
  computeReviewHash,
  detectDrugVariantMismatchQuestions,
  detectLocalStyleAndTypoFixes,
  getDerivedDrug,
  getDerivedSeverityRank,
  isConfirmOnlyProposal,
  isPlaceholderText,
  parseAdrUpdateResponse,
  undoFixAtOffset,
} from './utils/adrUpdate';
import { applyPatientInfoSet } from './utils/patientInfo';
import {
  buildLiteratureTargetKey,
  collectCaseLiteratureTargets,
  collectCitationExpectedTerms,
  extractEnglishGeneric,
  hasCitationIdentifier,
} from './utils/drugQuery';
import { normalizeStoredEvaluationSettings } from './utils/reportConfig';
import { PROVIDER_GROUP_META } from './utils/llmModels';
import {
  buildCasePhiPreviewText,
  collectPatientNames,
  isCloudPhiConfirmNeeded,
} from './utils/phiMask';
import {
  applySafeAbbrText,
  buildLocalProseOpinion,
  parsePatientMetaFromText,
  rebuildCaseTexts,
} from './utils/ruleEngine';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  buildDynamicConditions,
  deriveClinicalFacts,
  deriveClinicalFactsForPair,
  enrichChecklistItems,
  evaluateFactsLocalFallback,
  shortNaranjoScore,
  shortWhoLabel,
} from './utils/evalChecklist';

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

/**
 * 이상반응 각 행을 대응 의심약과 짝지어 쌍별 등급을 계산한다.
 * AI가 준 등급이 있으면 그 값으로 덮되, 중대성·결과는 항상 adrRows의 값을 써서
 * 표·타임라인·채팅·검토의견이 한 값으로 일치하게 한다.
 */
function drugNameMatches(name: string, query: string): boolean {
  const value = name.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  let index = value.indexOf(needle);
  while (index >= 0) {
    const before = value[index - 1] || '';
    const after = value[index + needle.length] || '';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    index = value.indexOf(needle, index + 1);
  }
  return false;
}

export function preserveProposedSymptoms(proposal: StructuredProposal, proposals: StructuredProposal[], current: AdrCase): StructuredProposal {
  if (proposal.kind !== 'adr' || !Array.isArray(proposal.payload.adrRows)) return proposal;
  const groups = proposals.filter((item) => item.kind === 'symptomGroup');
  const symptoms = new Set(groups.flatMap((group) => Array.isArray(group.payload.symptoms) ? group.payload.symptoms.map((s) => String(s).trim()) : []));
  const diagnoses = new Set(groups.map((group) => String(group.payload.diagnosis || '').trim()).filter(Boolean));
  const proposed = proposal.payload.adrRows as AdrRow[];
  const terms = new Set(proposed.map((row) => row.term.trim()));
  const replaces = proposed.some((row) => diagnoses.has(row.term.trim())) || current.adrRows.some((row) => symptoms.has(row.term.trim()) && !terms.has(row.term.trim()));
  if (!replaces) return proposal;
  const kept = proposed.filter((row) => !diagnoses.has(row.term.trim()) && !symptoms.has(row.term.trim()));
  const rows = current.adrRows.filter((row) => !isPlaceholderText(row.term)).map((row) => symptoms.has(row.term.trim()) ? row : kept.find((candidate) => candidate.term.trim() === row.term.trim()) || row);
  for (const row of proposed.filter((item) => symptoms.has(item.term.trim()))) if (!rows.some((existing) => existing.term.trim() === row.term.trim())) rows.push(row);
  for (const row of kept) if (!rows.some((existing) => existing.term.trim() === row.term.trim())) rows.push(row);
  return { ...proposal, payload: { ...proposal.payload, adrRows: rows } };
}

export async function buildPairEvalsForCase(
  c: AdrCase,
  policy: PolicyMode,
  prevPairs?: PairEval[]
): Promise<PairEval[]> {
  const rows = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  if (rows.length === 0) return [];
  const suspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const prevList = prevPairs || [];
  const out: PairEval[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const adr = rows[i];
    const termPairs = prevList.filter((p) => p.term.trim() === adr.term.trim());
    for (const candidate of termPairs.length ? termPairs : [undefined]) {
      const pairDrug = candidate?.drug.trim().toLowerCase();
      const drugs = [...suspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
      const exact = pairDrug ? drugs.filter((s) => s.drug.trim().toLowerCase() === pairDrug) : [];
      const matches = pairDrug && exact.length === 0 ? drugs.filter((s) => drugNameMatches(s.drug, pairDrug)) : exact;
      const matchedSuspect = matches.length === 1 ? matches[0] : undefined;
      const aiPair = pairDrug && !matchedSuspect ? undefined : candidate;
      const suspect = matchedSuspect ?? (!pairDrug && suspects.length === 1 ? suspects[0] : null);
      const facts = deriveClinicalFactsForPair(c, adr, suspect);
      const sliceCase: AdrCase = {
        ...c,
        suspectRows: suspect ? [suspect] : [],
        adrRows: [adr],
      };
      const remoteEval = await evaluateCausalitySafe(facts, policy).catch(() => null);
      const computed = remoteEval
        ? {
            who: remoteEval.whoGrade,
            kor: `${remoteEval.korScore}점 (${remoteEval.korGrade})`,
            naranjo: `${remoteEval.naranjoScore}점 (${remoteEval.naranjoGrade})`,
            ctcae: remoteEval.ctcaeSummary,
            korItems: remoteEval.korItems?.length
              ? enrichChecklistItems(remoteEval.korItems, 'kor')
              : buildDefaultKorItems(facts, sliceCase),
            naranjoItems: remoteEval.naranjoItems?.length
              ? enrichChecklistItems(remoteEval.naranjoItems, 'naranjo')
              : buildDefaultNaranjoItems(facts, sliceCase),
          }
        : evaluateFactsLocalFallback(facts, policy, sliceCase);
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (aiPair?.who || computed.who) : '미평가',
        kor: suspect ? (aiPair?.kor || computed.kor) : '미평가',
        naranjo: suspect ? (aiPair?.naranjo || computed.naranjo) : '미평가',
        ctcae: aiPair?.ctcae || computed.ctcae,
        sae: adr.sae,
        outcome: adr.outcome,
        source: aiPair && Boolean(aiPair.who || aiPair.kor || aiPair.naranjo || aiPair.ctcae) ? 'ai' : 'rule',
        korItems: aiPair?.korItems?.length ? aiPair.korItems : aiPair?.kor || !suspect ? undefined : computed.korItems,
        naranjoItems: aiPair?.naranjoItems?.length ? aiPair.naranjoItems : aiPair?.naranjo || !suspect ? undefined : computed.naranjoItems,
      });
    }
  }
  return out;
}

type MascotWork = { activity: MascotActivity; controller: AbortController; lines?: string[] } &
  ({ threadId: string } | { caseId: string });
type PendingMascotWork = MascotWork & { startedAt: number };

type ChatProposalUndo = {
  caseId: string;
  label: string;
  targetId?: string;
  before: Partial<AdrCase>;
  expected: Partial<AdrCase>;
};

type EvidenceFetchResult = {
  items: LiteratureItem[];
  caseId: string;
  requestId: number;
  queriedKeys: string[];
  failedTargets: FailedLiteratureTarget[];
};

type ChatThreadCommitMeta = {
  parentThreadId?: string;
  sourceMessageId?: string;
  title?: string;
};

const CHAT_FIX_UNDO_FIELDS: readonly (keyof AdrCase)[] = ['detail', 'fixes', 'originalDetail'];
const CHAT_STRUCTURED_UNDO_FIELDS: Record<StructuredProposal['kind'], readonly (keyof AdrCase)[]> = {
  title: ['title', 'isBlank', 'pendingProposals'],
  detail: ['detail', 'originalDetail', 'customDetailEdited', 'fixes', 'isBlank', 'pendingProposals'],
  patient: ['showMeta', 'meta', 'patientName', 'regNo', 'sexAge', 'dept', 'dx', 'isBlank', 'pendingProposals'],
  adr: ['adrRows', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
  suspect: ['suspectRows', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
  concom: ['concomRows', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
  causality: ['evalSummary', 'pendingProposals'],
  opinion: ['opinion', 'showOpinion', 'customOpinionEdited', 'isBlank', 'pendingProposals'],
  split: [],
  symptomGroup: ['adrRows', 'evalSummary', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
};

function snapshotCaseFields(target: AdrCase, fields: readonly (keyof AdrCase)[]): Partial<AdrCase> {
  return Object.fromEntries(fields.map((field) => [field, target[field]])) as Partial<AdrCase>;
}

function getSavedWorkflowStep(c: AdrCase): WorkflowStep {
  return c.lastStep ?? (c.isBlank || (c.id.startsWith('blank_') && !c.reviewedAt) ? 1 : 3);
}

export const App: React.FC = () => {
  const [view, setView] = useState<'home' | 'editor'>('home');
  const [theme, setTheme] = useState<DeskTheme>('clean');
  const [autosaveOn, setAutosaveOn] = useState(true);
  const [chatOpen, setChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 820 : true));
  const [chatWidth, setChatWidth] = useState<number>();
  const [rightOpen, setRightOpen] = useState(true);
  const [curStep, setCurStep] = useState<WorkflowStep>(1);
  const [showRuby, setShowRuby] = useState(true);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [policy, setPolicy] = useState<PolicyMode>('clinical');
  const policyRequestSeq = useRef(0);
  const reviewRequestSeq = useRef(0);
  const evaluationWorkSeq = useRef(0);
  const evidenceRequestSeq = useRef(0);
  const latestEvidenceRequestByCase = useRef(new Map<string, number>());
  const curCaseIdRef = useRef('');
  const [chatScope, setChatScope] = useState<ChatScope>('write');
  const [reportConfig, setReportConfig] = useState<ReportConfig>(DEFAULT_REPORT_CONFIG);
  const [reportScopedRulesByCase, setReportScopedRulesByCase] = useState<Record<string, string[]>>({});
  const reportScopedRulesRef = useRef<Record<string, string[]>>({});
  reportScopedRulesRef.current = reportScopedRulesByCase;
  const [opinionStyleBusy, setOpinionStyleBusy] = useState(false);
  const [ruleSuggestBusy, setRuleSuggestBusy] = useState(false);
  const [styleRuleUndo, setStyleRuleUndo] = useState<{
    caseId: string;
    prevOpinion: string;
    prevCustomOpinionEdited?: boolean;
    scope: StyleRuleScope;
    ruleKind?: SuggestedRuleKind;
    savedRuleText?: string;
    addedToScope: boolean;
    profileId?: string;
    prevProfileCriteria?: string;
    prevActiveCriteria?: string;
  } | null>(null);
  const [patientInfoSets, setPatientInfoSets] = useState<PatientInfoSet[]>([]);
  const [patientSetTrigger, setPatientSetTrigger] = useState<HTMLButtonElement | null>(null);
  const [docStyle, setDocStyle] = useState<DocStyle>(DEFAULT_DOC_STYLE);
  const [writingSettings, setWritingSettings] = useState(DEFAULT_WRITING_SETTINGS);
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
    confirmPhiBeforeSend: false,
    enabledProviders: [],
    visibleModels: {},
    reasoningEffort: 'auto',
  });
  const [providerStatuses, setProviderStatuses] = useState<ProviderStatus[]>([]);
  const [chatThreads, setChatThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>(() => `thread_${Date.now()}`);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pendingMascotWork, setPendingMascotWork] = useState<PendingMascotWork[]>([]);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [backgroundWork, setBackgroundWork] = useState(0);
  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [evalTab, setEvalTab] = useState<EvalTab>('who');
  const [settingsMode, setSettingsMode] = useState<SettingsMode>('card');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('ai');
  const [modalSubTab, setModalSubTab] = useState<string>('wiki');
  const [toastMsg, setToastMsg] = useState<string>('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); }, []);
  const [editBusy, setEditBusy] = useState(false);
  const [editStatusMsg, setEditStatusMsg] = useState<string>('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [litBusy, setLitBusy] = useState(false);
  const litBusyTokenRef = useRef(0);
  const [citationAuditBusy, setCitationAuditBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string>('');
  const [deleteUndo, setDeleteUndo] = useState<{ item: AdrCase; timerId: number } | null>(null);
  const [pendingStepConfirm, setPendingStepConfirm] = useState<{ targetStep: WorkflowStep; label: string } | null>(null);
  const [pendingPhiConfirm, setPendingPhiConfirm] = useState<{
    actionLabel: string;
    providerLabel: string;
    text: string;
    patientNames: string[];
  } | null>(null);
  const [phiPreviewOpen, setPhiPreviewOpen] = useState(false);
  const [selectionQuote, setSelectionQuote] = useState<{
    text: string;
    left: number;
    top: number;
    caseId: string;
    noteAnchor: WritingNoteAnchor | null;
  } | null>(null);

  const pendingPhiResolveRef = useRef<((decision: { proceed: boolean; extraMaskTerms: string[] }) => void) | null>(null);

  const composerRef = useRef<HTMLDivElement | null>(null);
  const patientTableRef = useRef<HTMLTableElement>(null);
  const patientSetPanelRef = useRef<HTMLElement>(null);
  const pendingSaveIdsRef = useRef<Set<string>>(new Set());
  const onboardingDoneRef = useRef(false);
  const casesRef = useRef<AdrCase[]>(cases);
  casesRef.current = cases;
  const activeThreadIdRef = useRef<string>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const chatThreadsRef = useRef<ChatThread[]>(chatThreads);
  chatThreadsRef.current = chatThreads;
  const pendingMascotWorkRef = useRef<PendingMascotWork[]>(pendingMascotWork);
  pendingMascotWorkRef.current = pendingMascotWork;
  const pendingChoicePayloadsRef = useRef(new Map<string, {
    attachmentLabels: string[];
    imagesBase64: string[];
    attachedTexts: string[];
  }>());
  const lastChatProposalUndoRef = useRef<ChatProposalUndo | null>(null);
  const activeReviewScopeControlRef = useRef<{
    caseId: string;
    threadId: string;
    skipLiterature: boolean;
    abortLiterature: () => void;
  } | null>(null);
  const latestSettingsRef = useRef<PersistedSettings>({
    onboardingDone: false,
    policy,
    llmConfig,
    reportConfig,
    docStyle,
    writingSettings,
    chatThreads,
  });
  const providerProbeSeqRef = useRef(0);
  const citationAuditSeqRef = useRef(0);
  const urlProbeTimerRef = useRef<number | null>(null);
  const fallbackBlankCase = useMemo(() => createBlankCase(), []);
  const curCase = cases.find((c) => c.id === curCaseId) || cases[0] || fallbackBlankCase;
  curCaseIdRef.current = curCase.id;
  const visibleMascotWork = pendingMascotWork.reduce<PendingMascotWork | undefined>((current, work) => {
    const visible = 'threadId' in work ? work.threadId === activeThreadId : work.caseId === curCase.id;
    return visible ? work : current;
  }, undefined);

  useEffect(() => {
    let cancelled = false;
    void checkAppUpdateSafe().then((status) => { if (!cancelled && status.available) setAvailableUpdate(status.available); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setPatientSetTrigger(null);
  }, [curCase.id, reportConfig.sections.patient, view]);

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

        const normalizedEvaluation = normalizeStoredEvaluationSettings(
          savedSettings?.policy,
          savedSettings?.reportConfig,
          reportConfig,
        );
        let loadedCfg = normalizedEvaluation.reportConfig;
        setReportConfig(loadedCfg);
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
        const loadedPolicy = normalizedEvaluation.policy;
        setPolicy(loadedPolicy);
        const loadedDocStyle = savedSettings?.docStyle ? { ...DEFAULT_DOC_STYLE, ...savedSettings.docStyle } : docStyle;
        if (savedSettings?.docStyle) {
          setDocStyle(loadedDocStyle);
        }
        const loadedWritingSettings = normalizeWritingSettings(savedSettings?.writingSettings);
        setWritingSettings(loadedWritingSettings);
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
        const loadedPatientInfoSets = Array.isArray(savedSettings?.patientInfoSets) ? savedSettings.patientInfoSets : [];
        setPatientInfoSets(loadedPatientInfoSets);
        latestSettingsRef.current = {
          patientInfoSets: loadedPatientInfoSets,
          onboardingDone: onboardingDoneRef.current,
          policy: loadedPolicy,
          llmConfig: loadedLlm,
          reportConfig: loadedCfg,
          docStyle: loadedDocStyle,
          writingSettings: loadedWritingSettings,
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
        if (normalizedEvaluation.migratedLegacyAcademic) {
          const normalizedSettings: PersistedSettings = {
            ...latestSettingsRef.current,
            policy: loadedPolicy,
            reportConfig: loadedCfg,
          };
          latestSettingsRef.current = normalizedSettings;
          saveSettingsSafe(normalizedSettings).catch(() => {});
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
            setCurStep(getSavedWorkflowStep(parsedCases[0]));
          }
        } else if (loadedCfg !== reportConfig) {
          setCases((prev) => prev.map((c) => rebuildCaseTexts(c, loadedCfg, false)));
        }
        setWorkspaceLoaded(true);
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

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 2600);
  };

  const invalidateEvidenceRequests = () => {
    evidenceRequestSeq.current += 1;
    latestEvidenceRequestByCase.current.clear();
    litBusyTokenRef.current += 1;
    setLitBusy(false);
    citationAuditSeqRef.current += 1;
    setCitationAuditBusy(false);
  };

  const isLatestEvidenceRequest = (result: EvidenceFetchResult) => (
    result.requestId === evidenceRequestSeq.current &&
    latestEvidenceRequestByCase.current.get(result.caseId) === result.requestId &&
    curCaseIdRef.current === result.caseId
  );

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
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== targetId) return c;
        const next = updater(c);
        const hasRealContent = Boolean(
          next.title.trim() ||
            next.detail.trim() ||
            next.opinion.trim() ||
            next.writingNotes?.length ||
            next.adrRows.some((a) => !isPlaceholderText(a.term)) ||
            next.suspectRows.some((s) => !isPlaceholderText(s.drug))
        );
        const derivedDrug = getDerivedDrug(next);
        const derivedRank = getDerivedSeverityRank(next);
        return {
          ...next,
          isBlank: hasRealContent ? false : next.isBlank,
          suspectedDrug: derivedDrug || next.suspectedDrug,
          severityRank: derivedRank || next.severityRank,
        };
      })
    );
  };

  const updateCurCase = (updater: (prev: AdrCase) => AdrCase, pushUndo = false) => {
    updateCaseById(curCase.id, updater, pushUndo);
  };

  const addWritingNote = (anchor?: WritingNoteAnchor) => {
    const note = { id: crypto.randomUUID(), text: '', ...(anchor ? { anchor } : {}) };
    updateCurCase((current) => ({ ...current, writingNotes: [...(current.writingNotes ?? []), note] }), true);
  };

  const startMascotWork = (work: MascotWork) => {
    const startedWork: PendingMascotWork = { ...work, startedAt: Date.now() };
    setPendingMascotWork((pending) => [...pending, startedWork]);
    return () => setPendingMascotWork((pending) => pending.filter((item) => item.controller !== work.controller));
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

  const showReviewProgress = (controller: AbortController, message: string) => {
    if (controller.signal.aborted) return;
    setPendingMascotWork((pending) => pending.map((work) => {
      if (work.controller !== controller) return work;
      const lines = work.lines || [];
      if (lines[lines.length - 1] === message) return work;
      return { ...work, lines: [...lines.slice(-5), message] };
    }));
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

  const commitMessagesToThread = (
    threadId: string,
    nextMessages: ChatMessage[],
    meta: ChatThreadCommitMeta = {},
  ) => {
    if (activeThreadIdRef.current === threadId) {
      setMessages(nextMessages);
    }
    if (nextMessages.length === 0) return;
    const firstUser = nextMessages.find((m) => m.sender === 'user');
    const previous = chatThreadsRef.current.find((t) => t.id === threadId);
    const derivedTitle = (firstUser?.text || '대화').replace(/^\[[^\]]+\]\s*/, '').slice(0, 34) || '대화';
    const title = meta.title || (previous?.parentThreadId ? previous.title : derivedTitle);
    const updatedAt = new Date().toISOString().slice(0, 10);
    const rest = chatThreadsRef.current.filter((t) => t.id !== threadId);
    const nextThread: ChatThread = {
      id: threadId,
      caseId: previous ? previous.caseId : curCase.id,
      ...(previous?.parentThreadId ? { parentThreadId: previous.parentThreadId } : {}),
      ...(previous?.sourceMessageId ? { sourceMessageId: previous.sourceMessageId } : {}),
      ...(meta.parentThreadId ? { parentThreadId: meta.parentThreadId } : {}),
      ...(meta.sourceMessageId ? { sourceMessageId: meta.sourceMessageId } : {}),
      title,
      updatedAt,
      messages: nextMessages,
    };
    const next = [nextThread, ...rest].slice(0, 20);
    chatThreadsRef.current = next;
    setChatThreads(next);
    persistSettings({ chatThreads: next });
  };

  const handleNewThread = () => {
    const nextId = `thread_${crypto.randomUUID()}`;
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
    const deletedThread = chatThreadsRef.current.find((thread) => thread.id === id);
    deletedThread?.messages.forEach((message) => pendingChoicePayloadsRef.current.delete(message.id));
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

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenCodexRuntimeUpdated(() => { void refreshProviders(llmConfig); }).then((cleanup) => {
      if (disposed) cleanup(); else unlisten = cleanup;
    }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [llmConfig]);

  useEffect(() => {
    const timer = window.setInterval(() => { void refreshProviders(llmConfig); }, 24 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [llmConfig]);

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

  const changeStep = (nextStep: WorkflowStep) => {
    setCurStep(nextStep);
    setChatScope(nextStep === 1 ? 'write' : nextStep === 2 ? 'edit' : 'review');
    setPendingStepConfirm(null);
    if (casesRef.current.some((c) => c.id === curCase.id)) {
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
    invalidateEvidenceRequests();
    const blank = createBlankCase();
    handleNewThread();
    setCases((prev) => [blank, ...prev]);
    setCurCaseId(blank.id);
    setCurStep(1);
    setChatScope('write');
    setEditStatusMsg('');
    setReviewError('');
    setView('editor');
  };

  const handleOpenDoc = (id: string) => {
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
    const target = casesRef.current.find((c) => c.id === curCase.id) || curCase;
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

    setCases((prev) => [...newCases, ...prev]);
    for (const c of newCases) pendingSaveIdsRef.current.add(c.id);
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
    const discarded = casesRef.current.filter(isDiscardedBlank);
    for (const d of discarded) {
      deleteCaseSafe(d.id).catch(() => {});
    }
    setCases((prev) => prev.filter((c) => !isDiscardedBlank(c)));
    setView('home');
  };

  const handleDeleteDoc = async (id: string) => {
    const target = casesRef.current.find((c) => c.id === id);
    if (!target) return;
    try {
      await deleteCaseSafe(id);
      if (deleteUndo?.timerId) window.clearTimeout(deleteUndo.timerId);
      const timerId = window.setTimeout(() => {
        setDeleteUndo((cur) => (cur?.item.id === id ? null : cur));
      }, 8000);
      setDeleteUndo({ item: target, timerId });
      setCases((prev) => prev.filter((c) => c.id !== id));
      if (curCaseId === id) setCurCaseId('');
    } catch (err) {
      showToast(`삭제 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleUndoDelete = async () => {
    if (!deleteUndo) return;
    window.clearTimeout(deleteUndo.timerId);
    const restored = deleteUndo.item;
    setDeleteUndo(null);
    setCases((prev) => (prev.some((c) => c.id === restored.id) ? prev : [restored, ...prev]));
    await saveCaseSafe(restored.id, restored.title, restored.dateSort, JSON.stringify(restored)).catch(() => {});
    showToast('삭제된 문서를 복원했습니다.');
  };

  const loadSampleCases = () => {
    const existing = new Set(cases.map((c) => c.id));
    const samples = SAMPLE_CASES.filter((s) => !existing.has(s.id)).map((s) => rebuildCaseTexts(s, reportConfig, true));
    const nextCases = [
      ...samples,
      ...cases.filter((c) => !(c.isBlank && !c.detail.trim() && !c.title.trim() && !c.writingNotes?.length)),
    ];
    setCases(nextCases.length ? nextCases : cases);
    if (view === 'editor') {
      const first = samples[0] || SAMPLE_CASES.find((s) => existing.has(s.id));
      if (first) setCurCaseId(first.id);
      setCurStep(3);
    }
    showToast('예시 사례 3건을 불러왔습니다.');
  };

  const requestPhiConfirmationIfNeeded = (opts: {
    actionLabel: string;
    previewText: string;
    patientNames: string[];
    signal?: AbortSignal;
  }): Promise<{ proceed: boolean; extraMaskTerms: string[] }> => {
    if (!isCloudPhiConfirmNeeded(llmConfig, providerStatuses)) {
      return Promise.resolve({ proceed: true, extraMaskTerms: [] });
    }
    if (opts.signal?.aborted) {
      return Promise.resolve({ proceed: false, extraMaskTerms: [] });
    }
    if (pendingPhiResolveRef.current) {
      pendingPhiResolveRef.current({ proceed: false, extraMaskTerms: [] });
      pendingPhiResolveRef.current = null;
    }
    const providerLabel =
      llmConfig.provider === 'auto'
        ? '자동 선택 AI'
        : PROVIDER_GROUP_META[llmConfig.provider]?.company ?? llmConfig.provider;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (decision: { proceed: boolean; extraMaskTerms: string[] }) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener('abort', onAbort);
        if (pendingPhiResolveRef.current === finish) pendingPhiResolveRef.current = null;
        setPendingPhiConfirm(null);
        resolve(decision);
      };
      const onAbort = () => finish({ proceed: false, extraMaskTerms: [] });
      pendingPhiResolveRef.current = finish;
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      setPendingPhiConfirm({
        actionLabel: opts.actionLabel,
        providerLabel,
        text: opts.previewText,
        patientNames: opts.patientNames,
      });
    });
  };

  const callAiWithAdrJsonRetry = async (opts: {
    actionLabel?: string;
    systemPrompt: string;
    userPrompt: string;
    patientNames: string[];
    imagesBase64?: string[];
    proofread?: boolean;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  }) => {
    let extraMaskTerms: string[] = [];
    if (isCloudPhiConfirmNeeded(llmConfig, providerStatuses)) {
      const phiDecision = await requestPhiConfirmationIfNeeded({
        actionLabel: opts.actionLabel || '보고서 AI 요청',
        previewText: `${opts.userPrompt}\n\n${opts.systemPrompt}`,
        patientNames: opts.patientNames,
        signal: opts.signal,
      });
      if (!phiDecision.proceed || opts.signal?.aborted) {
        return {
          live: { ok: false as const, offlinePreview: false as const, error: '사용자가 외부 전송을 취소했습니다.' },
          parsed: null,
        };
      }
      extraMaskTerms = phiDecision.extraMaskTerms;
    }
    const first = await sendLlmChatSafe({
      config: llmConfig,
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
      patientNames: opts.patientNames,
      extraMaskTerms,
      imagesBase64: opts.imagesBase64 || [],
      proofread: opts.proofread,
      signal: opts.signal,
      onProgress: opts.onProgress,
    });
    if (!first.ok || opts.signal?.aborted) return { live: first, parsed: null };
    const p1 = parseAdrUpdateResponse(first.data.reply);
    if (p1.ok) return { live: first, parsed: p1 };

    opts.onProgress?.('보고서 응답 형식을 다시 요청하는 중');
    const retry = await sendLlmChatSafe({
      config: llmConfig,
      systemPrompt: `${opts.systemPrompt}\n\n[형식 재요청]\n직전 응답에 올바른 \`\`\`adr-update JSON 블록이 누락되었거나 파싱에 실패했습니다. 반드시 유효한 JSON만 \`\`\`adr-update 코드블록으로 포함하세요.`,
      userPrompt: opts.userPrompt,
      patientNames: opts.patientNames,
      extraMaskTerms,
      imagesBase64: [],
      proofread: opts.proofread,
      signal: opts.signal,
      onProgress: opts.onProgress,
    });
    if (opts.signal?.aborted) return { live: retry, parsed: null };
    if (retry.ok) {
      const p2 = parseAdrUpdateResponse(retry.data.reply);
      return { live: retry, parsed: p2 };
    }
    return { live: first, parsed: p1 };
  };

  const generateA4WritingDraft = (body: string, memo: string, signal: AbortSignal): Promise<WritingDraftResult> => {
    const userPrompt = [
      body.trim() ? `[현재 A4 본문]\n${body.trim()}` : '',
      memo.trim() ? `[추가 메모]\n${memo.trim()}` : '',
    ].filter(Boolean).join('\n\n');
    const currentSettings = latestSettingsRef.current.writingSettings ?? writingSettings;

    return trackBackgroundWork(async () => {
      const { live, parsed } = await callAiWithAdrJsonRetry({
        actionLabel: 'A4 AI 작성',
        systemPrompt: buildA4WritingSystemPrompt(currentSettings),
        userPrompt,
        patientNames: collectPatientNames(curCase, `${userPrompt}\n${currentSettings.instructions}`),
        signal,
      });
      if (!live.ok) {
        return {
          ok: false,
          message: live.offlinePreview
            ? '웹 미리보기 모드입니다. 데스크톱 앱에서 AI를 연결하면 초안을 만들 수 있습니다.'
            : live.error,
        };
      }
      const text = parsed?.ok ? parsed.data.detail?.trim() : '';
      return text
        ? { ok: true, text }
        : { ok: false, message: 'AI 응답에서 본문 초안을 읽지 못했습니다. 다시 만들어 주세요.' };
    });
  };

  const applyCaseCausalityFromFacts = async (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void }
  ): Promise<AdrCase> => {
    const merged: AdrCase = { ...targetCase, ...extraPatch };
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
    const remoteEval = await evaluateCausalitySafe(facts, targetPolicy).catch(() => null);
    const computed = remoteEval
      ? {
          who: remoteEval.whoGrade,
          kor: `${remoteEval.korScore}점 (${remoteEval.korGrade})`,
          naranjo: `${remoteEval.naranjoScore}점 (${remoteEval.naranjoGrade})`,
          ctcae: remoteEval.ctcaeSummary || merged.evalSummary.ctcae,
          emrBox: remoteEval.emrLabelAdvice || merged.evalSummary.emrBox,
          korItems: remoteEval.korItems?.length
            ? enrichChecklistItems(remoteEval.korItems, 'kor')
            : buildDefaultKorItems(facts, merged),
          naranjoItems: remoteEval.naranjoItems?.length
            ? enrichChecklistItems(remoteEval.naranjoItems, 'naranjo')
            : buildDefaultNaranjoItems(facts, merged),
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
            ...pair, who: '', kor: '', naranjo: '', ctcae: '', korItems: undefined, naranjoItems: undefined,
          }))
        : merged.evalSummary.pairEvals
    );
    return rebuildCaseTexts(
      {
        ...merged,
        evalSummary: {
          ...merged.evalSummary,
          ...computed,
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

  const handleApplyEvaluationConfig = async (draft: EvaluationProfileDraft) => {
    const targetId = curCase.id;
    const targetCase = casesRef.current.find((item) => item.id === targetId) || curCase;
    const nextStyleRules = draft.profileId ? (draft.styleRules ?? []) : [];
    const nextConfig: ReportConfig = {
      ...(latestSettingsRef.current.reportConfig ?? reportConfig),
      ...(draft.evaluationProfiles ? { evaluationProfiles: draft.evaluationProfiles } : {}),
      evalTools: { ...draft.evalTools },
      opinionParts: { ...draft.opinionParts },
      ending: draft.ending,
      activeEvaluationProfileId: draft.profileId ?? null,
      activeEvaluationCriteria: draft.profileId ? draft.criteria.trim() : '',
      activeEvaluationProfileName: draft.profileId ? (draft.profileName || '') : '',
      activeEvaluationStyleRules: nextStyleRules.length > 0 ? [...nextStyleRules] : undefined,
    };
    const rewrittenTarget = rebuildCaseTexts(targetCase, nextConfig, false);

    setPolicy(draft.policy);
    setReportConfig(nextConfig);
    setCases((prev) => prev.map((item) => rebuildCaseTexts(item, nextConfig, false)));
    persistSettings({ policy: draft.policy, reportConfig: nextConfig });

    const requestSeq = ++policyRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const snapshotHash = computeReviewHash(rewrittenTarget);
    const snapshotEval = JSON.stringify(rewrittenTarget.evalSummary);
    const snapshotEvidence = JSON.stringify(rewrittenTarget.evidence);
    const nextCase = await trackBackgroundWork(() => applyCaseCausalityFromFacts(
      rewrittenTarget,
      draft.policy,
      undefined,
      { recomputePairs: true },
    ));
    if (requestSeq !== policyRequestSeq.current || evaluationWorkId !== evaluationWorkSeq.current) return;

    const latestCase = casesRef.current.find((item) => item.id === targetId);
    if (!latestCase) return;
    if (
      computeReviewHash(latestCase) !== snapshotHash ||
      JSON.stringify(latestCase.evalSummary) !== snapshotEval ||
      JSON.stringify(latestCase.evidence) !== snapshotEvidence
    ) {
      showToast('평가 중 문서가 변경되어 결과를 반영하지 않았습니다. 다시 리뷰해 주세요.');
      return;
    }
    updateCaseById(targetId, (current) => {
      if (
        evaluationWorkId !== evaluationWorkSeq.current ||
        computeReviewHash(current) !== snapshotHash ||
        JSON.stringify(current.evalSummary) !== snapshotEval ||
        JSON.stringify(current.evidence) !== snapshotEvidence
      ) return current;
      return rebuildCaseTexts({ ...current, evalSummary: nextCase.evalSummary, aiCausalityNote: undefined }, nextConfig, false);
    });
  };

  const handleSelectEvaluationProfile = async (profileId: string) => {
    const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
    const profile = (latestConfig.evaluationProfiles || []).find((item) => item.id === profileId);
    if (!profile) return;
    await handleApplyEvaluationConfig({
      policy: profile.policy,
      criteria: profile.criteria || '',
      styleRules: profile.styleRules ? [...profile.styleRules] : [],
      evalTools: { ...profile.evalTools },
      opinionParts: { ...profile.opinionParts },
      ending: profile.ending,
      profileId: profile.id,
      profileName: profile.name,
    });
    showToast(`평가 방식 '${profile.name}'을 적용했습니다.`);
  };

  const handleChangePolicy = async (p: PolicyMode) => {
    const currentConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
    const nextConfig: ReportConfig = currentConfig.activeEvaluationProfileId
      ? {
          ...currentConfig,
          activeEvaluationProfileId: null,
          activeEvaluationCriteria: '',
          activeEvaluationProfileName: '',
          activeEvaluationStyleRules: undefined,
        }
      : currentConfig;
    setPolicy(p);
    if (nextConfig !== currentConfig) {
      setReportConfig(nextConfig);
      persistSettings({ policy: p, reportConfig: nextConfig });
    } else {
      persistSettings({ policy: p });
    }
    const targetId = curCase.id;
    const requestSeq = ++policyRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const snapshotHash = computeReviewHash(curCase);
    const snapshotEval = JSON.stringify(curCase.evalSummary);
    const snapshotEvidence = JSON.stringify(curCase.evidence);
    const nextCase = await trackBackgroundWork(() => applyCaseCausalityFromFacts(curCase, p, undefined, { recomputePairs: true }));
    if (requestSeq !== policyRequestSeq.current || evaluationWorkId !== evaluationWorkSeq.current) return;
    const latestCase = casesRef.current.find((item) => item.id === targetId);
    if (!latestCase) return;
    if (
      computeReviewHash(latestCase) !== snapshotHash ||
      JSON.stringify(latestCase.evalSummary) !== snapshotEval ||
      JSON.stringify(latestCase.evidence) !== snapshotEvidence
    ) {
      showToast('평가 중 문서가 변경되어 결과를 반영하지 않았습니다. 다시 리뷰해 주세요.');
      return;
    }
    updateCaseById(targetId, (current) => {
      if (
        evaluationWorkId !== evaluationWorkSeq.current ||
        computeReviewHash(current) !== snapshotHash ||
        JSON.stringify(current.evalSummary) !== snapshotEval ||
        JSON.stringify(current.evidence) !== snapshotEvidence
      ) return current;
      return rebuildCaseTexts({ ...current, evalSummary: nextCase.evalSummary, aiCausalityNote: undefined }, latestSettingsRef.current.reportConfig ?? nextConfig, false);
    });
  };

  /** 표·약물별 등급·근거를 다시 계산하지 않고 검토의견 표현만 미리보기 한다. */
  const handlePreviewOpinionStyle = async (
    ruleText: string,
    baseOpinion: string,
  ): Promise<OpinionStylePreviewResult> => {
    const snap = casesRef.current.find((item) => item.id === curCase.id) || curCase;
    const cleanBase = baseOpinion.trim();
    const local = applyDeterministicOpinionStyle(cleanBase, ruleText);
    if (!local.needsAi || !cleanBase) {
      return {
        ok: true,
        beforeOpinion: cleanBase,
        afterOpinion: local.text,
        source: 'local',
        check: validateStyleOnlyRewrite({
          beforeCase: snap,
          beforeOpinion: cleanBase,
          afterOpinion: local.text,
          ruleText,
        }),
      };
    }

    setOpinionStyleBusy(true);
    try {
      const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
      const sys = buildOpinionStyleSystemPrompt({
        curCase: snap,
        baseOpinion: cleanBase,
        ruleText,
        reportConfig: latestConfig,
        reportRules: reportScopedRulesRef.current[snap.id] ?? [],
      });
      const userPrompt = `원본 검토의견의 사실·약물별 등급·미상 표현을 유지한 채 다음 표현 규칙만 적용해 주세요.\n- ${ruleText.trim()}`;
      const { live, parsed } = await callAiWithAdrJsonRetry({
        actionLabel: '표현 다듬기',
        systemPrompt: sys,
        userPrompt,
        patientNames: collectPatientNames(snap, `${cleanBase}\n${ruleText}`),
      });
      if (live.ok && parsed?.ok && parsed.data.opinion?.trim()) {
        const after = parsed.data.opinion.trim();
        return {
          ok: true,
          beforeOpinion: cleanBase,
          afterOpinion: after,
          source: 'ai',
          check: validateStyleOnlyRewrite({
            beforeCase: snap,
            beforeOpinion: cleanBase,
            afterOpinion: after,
            ruleText,
          }),
        };
      }
      const fallbackText = local.text || cleanBase;
      return {
        ok: true,
        beforeOpinion: cleanBase,
        afterOpinion: fallbackText,
        source: 'local',
        check: validateStyleOnlyRewrite({
          beforeCase: snap,
          beforeOpinion: cleanBase,
          afterOpinion: fallbackText,
          ruleText,
        }),
        error: live.ok
          ? 'AI 응답 형식을 읽지 못해 로컬 표현 검사 결과를 표시합니다.'
          : live.offlinePreview
            ? '오프라인 미리보기 모드에서는 로컬 표현 검사 결과를 표시합니다.'
            : live.error,
      };
    } finally {
      setOpinionStyleBusy(false);
    }
  };

  /** 검토의견 수정 차이에서 일반화 가능한 표현/평가 확인 질문 규칙 후보를 추출한다(특정 등급 고정·개인정보 제외). */
  const handleSuggestRulesFromDiff = async (
    beforeOpinion: string,
    afterOpinion: string,
  ): Promise<{ candidates: RuleSuggestionCandidate[]; error?: string }> => {
    const snap = casesRef.current.find((item) => item.id === curCase.id) || curCase;
    const patientNames = collectPatientNames(snap, `${beforeOpinion}\n${afterOpinion}`);
    setRuleSuggestBusy(true);
    try {
      let extraMaskTerms: string[] = [];
      if (isCloudPhiConfirmNeeded(llmConfig, providerStatuses)) {
        const phiDecision = await requestPhiConfirmationIfNeeded({
          actionLabel: '규칙 후보 AI 제안',
          previewText: `${beforeOpinion}\n${afterOpinion}`,
          patientNames,
        });
        if (!phiDecision.proceed) {
          return { candidates: [], error: '사용자가 외부 전송을 취소했습니다.' };
        }
        extraMaskTerms = phiDecision.extraMaskTerms;
      }
      const prompt = buildRuleSuggestionPrompt({
        beforeOpinion,
        afterOpinion,
        drugNames: snap.suspectRows.map((r) => r.drug).filter(Boolean),
      });
      const live = await sendLlmChatSafe({
        config: llmConfig,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
        patientNames,
        extraMaskTerms,
        imagesBase64: [],
      });
      if (!live.ok) {
        return {
          candidates: [],
          error: live.offlinePreview
            ? '오프라인 미리보기 모드에서는 AI 규칙 제안을 호출할 수 없습니다.'
            : live.error,
        };
      }
      const candidates = parseRuleSuggestionsResponse(live.data.reply, patientNames);
      if (candidates.length === 0) {
        return {
          candidates: [],
          error: '안전하게 재사용할 수 있는 규칙 후보를 찾지 못했습니다(특정 등급 고정·개인정보 제외).',
        };
      }
      return { candidates };
    } finally {
      setRuleSuggestBusy(false);
    }
  };

  /** 검증을 통과한 검토의견 표현만 적용하고, 선택한 범위에 규칙을 저장한다(표·등급 불변). */
  const handleApplyOpinionStyle = (params: {
    nextOpinion: string;
    prevOpinion: string;
    ruleText: string;
    scope: StyleRuleScope;
    ruleKind?: SuggestedRuleKind;
    check: StyleInvarianceCheck;
  }) => {
    if (!params.check.ok) {
      showToast(params.check.violations[0] || '사실 또는 인과성 등급이 달라져 적용할 수 없습니다.');
      return;
    }
    const snap = casesRef.current.find((item) => item.id === curCase.id) || curCase;
    const cleanRule = params.ruleText.trim();
    const ruleKind: SuggestedRuleKind = params.ruleKind ?? 'style';
    const nextOpinion = params.nextOpinion.trim();
    const prevOpinion = params.prevOpinion;

    if (nextOpinion && nextOpinion !== snap.opinion) {
      updateCaseById(snap.id, (current) => ({
        ...current,
        opinion: nextOpinion,
        showOpinion: true,
        customOpinionEdited: true,
      }));
    }

    let addedToScope = false;
    let savedProfileId: string | undefined;
    let prevProfileCriteria: string | undefined;
    let prevActiveCriteria: string | undefined;
    let savedRuleTextForUndo = cleanRule || undefined;
    const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;

    if (cleanRule) {
      if (ruleKind === 'criteria' && params.scope === 'profile') {
        const activeId = latestConfig.activeEvaluationProfileId;
        const targetProfile = activeId
          ? (latestConfig.evaluationProfiles || []).find((p) => p.id === activeId)
          : undefined;
        if (targetProfile) {
          savedProfileId = targetProfile.id;
          prevProfileCriteria = targetProfile.criteria ?? '';
          prevActiveCriteria = latestConfig.activeEvaluationCriteria;
          const line = cleanRule.startsWith('- ') ? cleanRule : `- ${cleanRule}`;
          const alreadyInProfile = prevProfileCriteria.includes(cleanRule);
          const nextProfileCriteria = alreadyInProfile
            ? prevProfileCriteria
            : prevProfileCriteria.trim()
              ? `${prevProfileCriteria.trim()}\n${line}`
              : line;
          const baseActive = (latestConfig.activeEvaluationCriteria ?? prevProfileCriteria).trim();
          const alreadyInActive = baseActive.includes(cleanRule);
          const nextActiveCriteria = alreadyInActive
            ? baseActive
            : baseActive
              ? `${baseActive}\n${line}`
              : line;
          addedToScope = !alreadyInProfile || !alreadyInActive;
          const nextConfig: ReportConfig = {
            ...latestConfig,
            evaluationProfiles: latestConfig.evaluationProfiles.map((p) =>
              p.id === targetProfile.id ? { ...p, criteria: nextProfileCriteria } : p,
            ),
            activeEvaluationCriteria: nextActiveCriteria,
          };
          setReportConfig(nextConfig);
          persistSettings({ reportConfig: nextConfig });
        } else {
          showToast('현재 적용 중인 사용자 정의 평가 방식이 없어 평가 질문을 저장할 수 없습니다.');
        }
      } else if (params.scope === 'case' && ruleKind === 'style') {
        const existing = reportScopedRulesRef.current[snap.id] ?? [];
        if (!existing.includes(cleanRule)) {
          const nextScoped = [...existing, cleanRule];
          const nextMap = { ...reportScopedRulesRef.current, [snap.id]: nextScoped };
          reportScopedRulesRef.current = nextMap;
          setReportScopedRulesByCase(nextMap);
          addedToScope = true;
        }
      } else if (params.scope === 'profile') {
        const activeId = latestConfig.activeEvaluationProfileId;
        const targetProfile = activeId
          ? (latestConfig.evaluationProfiles || []).find((p) => p.id === activeId)
          : undefined;
        if (targetProfile) {
          savedProfileId = targetProfile.id;
          const prevRules = targetProfile.styleRules ?? [];
          const nextProfileRules = prevRules.includes(cleanRule) ? prevRules : [...prevRules, cleanRule];
          const prevAppliedRules = latestConfig.activeEvaluationStyleRules ?? prevRules;
          const nextAppliedRules = prevAppliedRules.includes(cleanRule)
            ? prevAppliedRules
            : [...prevAppliedRules, cleanRule];
          addedToScope = !prevRules.includes(cleanRule) || !prevAppliedRules.includes(cleanRule);
          const nextConfig: ReportConfig = {
            ...latestConfig,
            evaluationProfiles: latestConfig.evaluationProfiles.map((p) =>
              p.id === targetProfile.id ? { ...p, styleRules: nextProfileRules } : p,
            ),
            activeEvaluationStyleRules: nextAppliedRules,
          };
          setReportConfig(nextConfig);
          persistSettings({ reportConfig: nextConfig });
        } else {
          showToast('현재 적용 중인 사용자 정의 평가 방식이 없어 규칙을 평가 방식에 저장할 수 없습니다.');
        }
      } else if (params.scope === 'global' || ruleKind === 'criteria') {
        const storedText = ruleKind === 'criteria' ? `[평가 확인] ${cleanRule}` : cleanRule;
        savedRuleTextForUndo = storedText;
        const already = latestConfig.customRules.some((r) => r.text.trim() === storedText && r.enabled);
        if (!already) {
          const nextConfig: ReportConfig = {
            ...latestConfig,
            customRules: [
              ...latestConfig.customRules,
              { id: `cr_${Date.now()}`, text: storedText, enabled: true },
            ],
          };
          setReportConfig(nextConfig);
          persistSettings({ reportConfig: nextConfig });
          addedToScope = true;
        }
      }
    }

    setStyleRuleUndo({
      caseId: snap.id,
      prevOpinion,
      prevCustomOpinionEdited: snap.customOpinionEdited,
      scope: params.scope,
      ruleKind,
      savedRuleText: savedRuleTextForUndo,
      addedToScope,
      profileId: savedProfileId,
      prevProfileCriteria,
      prevActiveCriteria,
    });
    showToast(
      ruleKind === 'criteria'
        ? '평가 확인 질문 규칙과 검토의견을 적용했습니다.'
        : '검토의견 표현과 규칙을 적용했습니다.',
    );
  };

  /** 방금 적용한 표현 수정과 해당 범위에 저장된 규칙을 함께 되돌린다. */
  const handleUndoOpinionStyle = () => {
    if (!styleRuleUndo) return;
    const undo = styleRuleUndo;
    updateCaseById(undo.caseId, (current) => ({
      ...current,
      opinion: undo.prevOpinion,
      customOpinionEdited: undo.prevCustomOpinionEdited,
    }));

    if (undo.addedToScope && undo.savedRuleText) {
      const ruleText = undo.savedRuleText;
      const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
      if (undo.ruleKind === 'criteria' && undo.scope === 'profile' && undo.profileId) {
        const nextProfiles = latestConfig.evaluationProfiles.map((p) =>
          p.id === undo.profileId ? { ...p, criteria: undo.prevProfileCriteria ?? '' } : p,
        );
        const nextConfig: ReportConfig = {
          ...latestConfig,
          evaluationProfiles: nextProfiles,
          activeEvaluationCriteria: undo.prevActiveCriteria,
        };
        setReportConfig(nextConfig);
        persistSettings({ reportConfig: nextConfig });
      } else if (undo.scope === 'case') {
        const existing = reportScopedRulesRef.current[undo.caseId] ?? [];
        const nextScoped = existing.filter((item) => item !== ruleText);
        const nextMap = { ...reportScopedRulesRef.current, [undo.caseId]: nextScoped };
        reportScopedRulesRef.current = nextMap;
        setReportScopedRulesByCase(nextMap);
      } else if (undo.scope === 'profile' && undo.profileId) {
        const nextProfiles = latestConfig.evaluationProfiles.map((p) => {
          if (p.id !== undo.profileId) return p;
          const filtered = (p.styleRules ?? []).filter((item) => item !== ruleText);
          return { ...p, ...(filtered.length > 0 ? { styleRules: filtered } : { styleRules: undefined }) };
        });
        const nextApplied =
          latestConfig.activeEvaluationProfileId === undo.profileId
            ? (latestConfig.activeEvaluationStyleRules ?? []).filter((item) => item !== ruleText)
            : latestConfig.activeEvaluationStyleRules;
        const nextConfig: ReportConfig = {
          ...latestConfig,
          evaluationProfiles: nextProfiles,
          activeEvaluationStyleRules: nextApplied && nextApplied.length > 0 ? nextApplied : undefined,
        };
        setReportConfig(nextConfig);
        persistSettings({ reportConfig: nextConfig });
      } else if (undo.scope === 'global' || undo.ruleKind === 'criteria') {
        const nextConfig: ReportConfig = {
          ...latestConfig,
          customRules: latestConfig.customRules.filter((r) => r.text.trim() !== ruleText),
        };
        setReportConfig(nextConfig);
        persistSettings({ reportConfig: nextConfig });
      }
    }

    setStyleRuleUndo(null);
    showToast('적용한 표현과 규칙을 되돌렸습니다.');
  };

  /** 의심약 각각(최대 4종)에 대해 문헌을 조회하고, 대응 이상반응을 반응 힌트로 넘긴다. */
  const fetchEvidenceForCase = async (
    target: AdrCase,
    signal?: AbortSignal,
    onProgress?: (message: string) => void,
    excludeKeys?: Set<string>,
    explicitTargets?: FailedLiteratureTarget[]
  ): Promise<EvidenceFetchResult> => {
    const allTargets = collectCaseLiteratureTargets(target, getDerivedDrug(target));
    const list: FailedLiteratureTarget[] = explicitTargets
      ? explicitTargets
      : (excludeKeys
          ? allTargets.filter((item) => !excludeKeys.has(buildLiteratureTargetKey(item)))
          : allTargets
        ).map((item, idx) => {
          const origIdx = allTargets.indexOf(item);
          const reactionHint = target.adrRows[origIdx >= 0 ? origIdx : idx]?.term || target.adrRows[0]?.term || '';
          const partnerRow =
            idx === 0 && !excludeKeys?.size
              ? target.concomRows.find((r) => /상호작용|interact/i.test(r.note))
              : undefined;
          const partner = partnerRow
            ? extractEnglishGeneric(partnerRow.drug, partnerRow.kpicQuery) || partnerRow.drug
            : undefined;
          return {
            key: buildLiteratureTargetKey(item),
            drugQuery: item.drugQuery,
            genericEn: item.genericEn,
            displayDrug: item.displayDrug,
            reactionHint,
            partner,
          };
        });
    if (list.length === 0) {
      return { items: [], caseId: target.id, requestId: -1, queriedKeys: [], failedTargets: [] };
    }
    const requestId = ++evidenceRequestSeq.current;
    latestEvidenceRequestByCase.current.set(target.id, requestId);
    const tauriRuntime = typeof window !== 'undefined' &&
      Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    const collected: LiteratureItem[] = [];
    const queriedKeys: string[] = [];
    const nullTargets: FailedLiteratureTarget[] = [];
    let sawRejection = false;
    let sawNonNull = false;

    for (let idx = 0; idx < list.length; idx += 1) {
      if (signal?.aborted) break;
      const item = list[idx];
      onProgress?.(`문헌 조회 (${idx + 1}/${list.length}) · ${[item.displayDrug, item.reactionHint].filter(Boolean).join(' · ')}`);
      let rejected = false;
      const lit = await fetchLiteratureSafe(
        item.drugQuery,
        item.genericEn,
        item.partner,
        item.reactionHint,
        onProgress
      ).catch(() => {
        rejected = true;
        return null;
      });
      if (signal?.aborted || requestId !== evidenceRequestSeq.current) break;
      queriedKeys.push(item.key);
      if (rejected) {
        sawRejection = true;
        nullTargets.push(item);
        onProgress?.(`문헌 조회 실패 · ${item.displayDrug}`);
        continue;
      }
      if (lit === null) {
        nullTargets.push(item);
        onProgress?.(`문헌 응답 없음 · ${item.displayDrug}`);
        continue;
      }
      sawNonNull = true;
      onProgress?.(`조회 완료 · ${item.displayDrug} · 결과 ${lit.length}건`);
      if (lit.length) collected.push(...lit);
    }

    const failedTargets = signal?.aborted
      ? []
      : (sawRejection || tauriRuntime || sawNonNull)
        ? nullTargets
        : [];
    return { items: collected, caseId: target.id, requestId, queriedKeys, failedTargets };
  };

  const handleAuditCitations = async (target: AdrCase) => {
    if (citationAuditBusy) return;
    const auditText = [target.opinion, target.detail].filter(Boolean).join('\n');
    const targetId = target.id;
    const seq = ++citationAuditSeqRef.current;
    if (!hasCitationIdentifier(auditText)) {
      if (target.citationAudits?.length) {
        updateCaseById(targetId, (p) => ({ ...p, citationAudits: undefined }));
      }
      showToast('검토의견과 본문에 확인할 PMID·DOI 인용이 없습니다.');
      return;
    }
    setCitationAuditBusy(true);
    try {
      const audits = await trackBackgroundWork(() =>
        auditCitationsSafe(auditText, collectCitationExpectedTerms(target))
      ).catch(() => null);
      if (seq !== citationAuditSeqRef.current || curCaseIdRef.current !== targetId) return;
      if (!audits) {
        showToast('인용 감사는 데스크톱 앱에서 외부 서지 DB와 대조해 실행됩니다.');
        return;
      }
      updateCaseById(targetId, (p) => ({ ...p, citationAudits: audits }));
      showToast('인용 감사를 완료했습니다.');
    } finally {
      if (seq === citationAuditSeqRef.current) setCitationAuditBusy(false);
    }
  };

  const handleFetchLiveLiterature = async (targetCase: AdrCase) => {
    if (litBusy) return;
    const targetId = targetCase.id;
    const token = ++litBusyTokenRef.current;
    setLitBusy(true);
    try {
      const result = await trackBackgroundWork(() => fetchEvidenceForCase(targetCase));
      if (!isLatestEvidenceRequest(result)) return;
      if (result.items.length > 0) {
        updateCaseById(targetId, (p) => ({ ...p, evidence: result.items }));
        const failedNote =
          result.failedTargets.length > 0
            ? ` (${result.failedTargets.map((t) => t.displayDrug).join(', ')} 일부 조회 실패)`
            : '';
        showToast(`의심약별 문헌 근거 ${result.items.length}건을 갱신했습니다.${failedNote}`);
      } else if (result.failedTargets.length > 0) {
        showToast(`문헌 조회에 실패했습니다(${result.failedTargets.map((t) => t.displayDrug).join(', ')}).`);
      } else {
        showToast('조회할 약물이 없거나 공식 문헌 링크를 확인했습니다.');
      }
    } finally {
      if (token === litBusyTokenRef.current) setLitBusy(false);
    }
  };

  const buildProposalCardItems = (
    fixes: FixSuggestion[],
    proposals: StructuredProposal[]
  ): ChatProposalCardItem[] => {
    const items: ChatProposalCardItem[] = [];
    fixes
      .filter((fix) => !fix.applied && !fix.dictAdded)
      .forEach((fix) => {
        items.push({
          targetId: fix.id,
          targetKind: 'fix',
          order: items.length + 1,
          title: `${fix.orig} → ${fix.sugg}`,
          detail: fix.desc || fix.typeLabel || '문장 수정 제안',
        });
      });
    proposals
      .filter((proposal) => !proposal.applied && !proposal.rejected && !isConfirmOnlyProposal(proposal.kind))
      .forEach((proposal) => {
        items.push({
          targetId: proposal.id,
          targetKind: 'structured',
          order: items.length + 1,
          title: proposal.label,
          detail: proposal.summary || '구조화 반영 제안',
        });
      });
    return items;
  };

  const runEditProofread = async (userPrompt?: string, parentSignal?: AbortSignal): Promise<{
    ok: boolean;
    fixCount: number;
    proposalCount: number;
    cleanReply: string;
    meta: string;
    proposalCards?: ChatProposalCardItem[];
    formatError?: boolean;
    error?: string;
    offlinePreview?: boolean;
  }> => {
    if (!parentSignal && editBusy) {
      const msg = '맞춤법·임상 표현 첨삭을 이미 진행하고 있습니다.';
      return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '첨삭 진행 중', error: msg };
    }
    const snap = casesRef.current.find((c) => c.id === curCase.id) || curCase;
    const sourceText = snap.detail.trim() || snap.rawEmr.trim();
    if (!sourceText) {
      const msg = '첨삭할 본문이나 EMR 내용이 없습니다.';
      setEditStatusMsg(msg);
      return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '첨삭 안내', error: msg };
    }

    const controller = new AbortController();
    const signal = parentSignal || controller.signal;
    const stopMascotWork = !parentSignal
      ? startMascotWork({ caseId: snap.id, activity: 'edit', controller })
      : undefined;
    setEditBusy(true);
    setEditStatusMsg('맞춤법·임상 표현 첨삭 제안을 생성하는 중입니다…');
    try {
      const promptText =
        userPrompt ||
        `다음 내용 전체(처방·투약·간호기록 포함)를 끝까지 대조해 ① 오타·정확한 제품명/제형·임상 표현 첨삭(edits), ② 날것의 EMR이라면 보고서용 상세내용 정리본(revisedDetail), ③ 애매하거나 확인이 필요한 선택지 질문(questions), ④ 표 구조화 제안(제목·환자·이상반응·의심약·병용약)을 만들어 주세요.\n\n${sourceText}`;
      const sys = buildReportSystemPrompt({
        history: '',
        scope: 'edit',
        reportConfig,
        userRefs,
        pathBCases,
        curCase: snap,
        reportRules: reportScopedRulesRef.current[snap.id] ?? [],
      });
      const effortNote = reasoningEffortNote(llmConfig.reasoningEffort);
      const { live, parsed } = await callAiWithAdrJsonRetry({
        actionLabel: '첨삭 요청',
        systemPrompt: effortNote ? `${sys}\n\n${effortNote}` : sys,
        userPrompt: promptText,
        patientNames: collectPatientNames(snap, promptText),
        proofread: true,
        signal,
      });
      if (signal.aborted) {
        const msg = '작업을 중단했습니다.';
        setEditStatusMsg(msg);
        return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '중단됨', error: msg };
      }

      // Local fallback stays spelling-only; clinical changes require an explicit
      // AI proposal against the exact source and remain subject to user review.
      const localFixes = detectLocalStyleAndTypoFixes(sourceText, customDict).filter((f) => f.type === 'spell' && f.orig !== f.sugg);
      const localVariantQuestions = detectDrugVariantMismatchQuestions(sourceText, snap.rawEmr, []);
      if (!live.ok) {
        updateCaseById(snap.id, (prev) => ({
          ...prev,
          originalDetail: prev.originalDetail ?? prev.detail,
          fixes: localFixes,
          editQuestions: localVariantQuestions.map((q) => q.question),
          editQuestionItems: localVariantQuestions,
          pendingProposals: [],
          lastStep: 2,
        }));
        if (live.offlinePreview) {
          const notice =
            localFixes.length > 0
              ? `제안 ${localFixes.length}건을 생성했습니다. (원문은 적용 전까지 유지)`
              : 'AI가 수정할 부분을 찾지 못했습니다. (오타·구어체 규칙 검사 완료)';
          setEditStatusMsg(notice);
          return {
            ok: true,
            fixCount: localFixes.length,
            proposalCount: 0,
            cleanReply: notice,
            meta: '규칙 첨삭',
            proposalCards: buildProposalCardItems(localFixes, []),
            offlinePreview: true,
          };
        }
        const errNotice =
          localFixes.length > 0
            ? `규칙 제안 ${localFixes.length}건 생성 (AI 연결 오류: ${live.error})`
            : `AI 첨삭 실패: ${live.error}`;
        setEditStatusMsg(errNotice);
        return {
          ok: localFixes.length > 0,
          fixCount: localFixes.length,
          proposalCount: 0,
          cleanReply: errNotice,
          meta: 'AI 연결 오류',
          proposalCards: localFixes.length > 0 ? buildProposalCardItems(localFixes, []) : undefined,
          error: live.error,
        };
      }

      if (!parsed || !parsed.ok) {
        updateCaseById(snap.id, (prev) => ({
          ...prev,
          originalDetail: prev.originalDetail ?? prev.detail,
          fixes: localFixes,
          editQuestions: localVariantQuestions.map((q) => q.question),
          editQuestionItems: localVariantQuestions,
          pendingProposals: [],
          lastStep: 2,
        }));
        const msg =
          localFixes.length > 0
            ? `AI 응답 형식 오류로 규칙 제안 ${localFixes.length}건만 표시했습니다.`
            : 'AI가 문서에 반영할 변경을 만들지 못했습니다(형식 오류). 다시 시도해 주세요.';
        setEditStatusMsg(msg);
        return {
          ok: false,
          fixCount: localFixes.length,
          proposalCount: 0,
          cleanReply: msg,
          meta: `${live.data.providerUsed} · 형식 오류`,
          formatError: true,
        };
      }

      const aiFixes = buildFixSuggestionsFromDiff(
        sourceText,
        undefined,
        parsed.data.edits || [],
        customDict
      ).filter((f) => f.orig !== f.sugg && (f.type === 'spell' || f.id.startsWith('fx_ai_')))
        .map((f) => f.type === 'clinical'
          ? { ...f, typeLabel: '임상 맥락 · 근거 확인', desc: `${f.desc} 원문과 표의 근거를 확인한 후 적용해 주세요.` }
          : f);
      const proposals = buildStructuredProposals(
        { ...parsed.data, opinion: undefined },
        snap,
        parsed.warnings,
        { includeDetailProposal: true }
      );
      const mergedQuestionItems = [
        ...(parsed.data.questionItems || []),
        ...detectDrugVariantMismatchQuestions(sourceText, snap.rawEmr, parsed.data.questionItems || []),
      ];
      updateCaseById(snap.id, (prev) => ({
        ...prev,
        originalDetail: prev.originalDetail ?? prev.detail,
        fixes: aiFixes,
        editQuestions: mergedQuestionItems.map((q) => q.question),
        editQuestionItems: mergedQuestionItems,
        pendingProposals: proposals,
        lastStep: 2,
      }));
      const total = aiFixes.length + proposals.length;
      const hasDetailProposal = proposals.some((proposal) => proposal.kind === 'detail');
      const tableProposalCount = proposals.filter((proposal) => ['adr', 'suspect', 'concom'].includes(proposal.kind)).length;
      const summary =
        total > 0
          ? `첨삭 제안 ${aiFixes.length}건${proposals.length > 0 ? ` 및 정리·구조화 제안 ${proposals.length}건` : ''}을 준비했습니다.${hasDetailProposal ? ' 본문 정리본은 [정리본 적용]을 눌러야 반영되며,' : ''}${tableProposalCount > 0 ? ` 표 제안 ${tableProposalCount}건은 오른쪽에서 확인한 뒤 [모두 적용]을 눌러 주세요.` : ''} 적용 전까지 본문은 변경되지 않습니다.`
          : 'AI가 수정할 부분을 찾지 못했습니다.';
      setEditStatusMsg(summary);
      return {
        ok: true,
        fixCount: aiFixes.length,
        proposalCount: proposals.length,
        cleanReply: summary,
        meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`,
        proposalCards: buildProposalCardItems(aiFixes, proposals),
      };
    } finally {
      stopMascotWork?.();
      setEditBusy(false);
    }
  };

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
    option?: EditQuestionOption
  ) => {
    const answerValue = rawAnswer.trim();
    if (!answerValue) return;
    updateCurCase((p) => {
      const baseItems: EditQuestionItem[] = p.editQuestionItems?.length
        ? p.editQuestionItems
        : (p.editQuestions || []).map((q, idx) => ({ id: `eq_${idx}`, question: q, options: [] }));
      const targetItem = baseItems.find((item) => item.id === questionId);
      const effectiveReplaceOrig =
        option?.replaceOrig?.trim() ||
        targetItem?.options.find((o) => o.replaceOrig?.trim())?.replaceOrig?.trim();
      const effectiveTarget =
        option?.target ||
        targetItem?.options.find((o) => o.target)?.target;

      let nextDetail = p.detail;
      let nextOriginalDetail = p.originalDetail;
      let customDetailEdited = p.customDetailEdited;
      let nextFixes = p.fixes;

      const replaceTextIfMatched = (text: string) => {
        if (!effectiveReplaceOrig || !text.includes(effectiveReplaceOrig) || effectiveReplaceOrig === answerValue) {
          return text;
        }
        if (answerValue.includes(effectiveReplaceOrig)) {
          const escapedRepl = answerValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const escapedOrig = effectiveReplaceOrig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const sentinel = '\uE000EDITQ_REPL\uE001';
          return text
            .replace(new RegExp(escapedRepl, 'g'), sentinel)
            .replace(new RegExp(escapedOrig, 'g'), answerValue)
            .split(sentinel)
            .join(answerValue);
        }
        return text.split(effectiveReplaceOrig).join(answerValue);
      };

      if (effectiveReplaceOrig && nextDetail.includes(effectiveReplaceOrig)) {
        const replaced = replaceTextIfMatched(nextDetail);
        if (replaced !== nextDetail) {
          nextOriginalDetail = p.originalDetail ?? p.detail;
          nextDetail = replaced;
          customDetailEdited = true;
        }
        nextFixes = p.fixes.map((fx) =>
          !fx.applied && fx.orig === effectiveReplaceOrig
            ? { ...fx, applied: true, appliedTo: answerValue }
            : fx
        );
      }

      const nextSuspectRows =
        effectiveTarget === 'suspect' && effectiveReplaceOrig
          ? p.suspectRows.map((r) => ({ ...r, drug: replaceTextIfMatched(r.drug) }))
          : p.suspectRows;
      const nextConcomRows =
        effectiveTarget === 'concom' && effectiveReplaceOrig
          ? p.concomRows.map((r) => ({ ...r, drug: replaceTextIfMatched(r.drug) }))
          : p.concomRows;
      const nextAdrRows =
        effectiveTarget === 'adr' && effectiveReplaceOrig
          ? p.adrRows.map((r) => ({ ...r, term: replaceTextIfMatched(r.term) }))
          : p.adrRows;

      const nextPendingProposals = (p.pendingProposals || []).map((sp) => {
        if (effectiveReplaceOrig && sp.kind === 'suspect' && Array.isArray(sp.payload.suspectRows)) {
          const rows = (sp.payload.suspectRows as AdrCase['suspectRows']).map((r) => ({
            ...r,
            drug: replaceTextIfMatched(r.drug),
          }));
          return {
            ...sp,
            summary: rows.map((r) => `${r.drug} [${r.action}]`).join(', '),
            payload: { ...sp.payload, suspectRows: rows },
          };
        }
        if (effectiveReplaceOrig && sp.kind === 'concom' && Array.isArray(sp.payload.concomRows)) {
          const rows = (sp.payload.concomRows as AdrCase['concomRows']).map((r) => ({
            ...r,
            drug: replaceTextIfMatched(r.drug),
          }));
          return {
            ...sp,
            summary: rows.map((r) => r.drug).join(', '),
            payload: { ...sp.payload, concomRows: rows },
          };
        }
        if (effectiveReplaceOrig && sp.kind === 'adr' && Array.isArray(sp.payload.adrRows)) {
          const rows = (sp.payload.adrRows as AdrCase['adrRows']).map((r) => ({
            ...r,
            term: replaceTextIfMatched(r.term),
          }));
          return {
            ...sp,
            summary: rows.map((r) => `${r.term}${r.startDate ? ` (${r.startDate})` : ''}`).join(', '),
            payload: { ...sp.payload, adrRows: rows },
          };
        }
        if (effectiveReplaceOrig && sp.kind === 'detail' && typeof sp.payload.revisedDetail === 'string') {
          const revised = replaceTextIfMatched(sp.payload.revisedDetail);
          return {
            ...sp,
            summary: revised.slice(0, 140) + (revised.length > 140 ? '…' : ''),
            payload: { ...sp.payload, revisedDetail: revised },
          };
        }
        return sp;
      });

      const nextItems = baseItems.map((item) =>
        item.id === questionId
          ? { ...item, selectedOption: answerValue, resolved: true }
          : item
      );
      return {
        ...p,
        originalDetail: nextOriginalDetail,
        detail: nextDetail,
        customDetailEdited,
        fixes: nextFixes,
        suspectRows: nextSuspectRows,
        concomRows: nextConcomRows,
        adrRows: nextAdrRows,
        pendingProposals: nextPendingProposals,
        editQuestionItems: nextItems,
      };
    }, true);
    showToast(`확인 내용("${answerValue}")을 반영했습니다.`);
  };

  const handleRerunEditWithAnswers = () => {
    const snap = casesRef.current.find((c) => c.id === curCase.id) || curCase;
    const sourceText = snap.detail.trim() || snap.rawEmr.trim();
    if (!sourceText) return;
    const resolved = (snap.editQuestionItems || []).filter((q) => q.resolved && q.selectedOption?.trim());
    const confirmedBlock = resolved.map((q) => `- ${q.question}: ${q.selectedOption}`).join('\n');
    const promptText = [
      '다음 내용 전체와 사용자가 확정한 확인 사항을 바탕으로 구절 첨삭(edits), 본문 정리 제안(revisedDetail), 표 구조화 제안을 일관되게 다시 작성해 주세요.',
      confirmedBlock ? `[사용자 확인 완료]\n${confirmedBlock}` : '',
      `[현재 상세내용]\n${sourceText}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    void runEditProofread(promptText);
  };

  const runReview = async (opts?: { userPrompt?: string; skipAi?: boolean; controller?: AbortController }): Promise<{
    ok: boolean;
    summary: string;
    meta: string;
    failedTargets?: FailedLiteratureTarget[];
    formatError?: boolean;
    error?: string;
    offlinePreview?: boolean;
    superseded?: boolean;
  }> => {
    const snap = casesRef.current.find((c) => c.id === curCase.id) || curCase;
    const reviewRequestId = ++reviewRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const reviewSnapshotHash = computeReviewHash(snap);
    const reviewSnapshotEval = JSON.stringify(snap.evalSummary);
    const reviewSnapshotPendingProposals = JSON.stringify(snap.pendingProposals || []);
    const reviewSnapshotEvidence = JSON.stringify(snap.evidence);
    const hasReviewSnapshotChanged = (target: AdrCase) => (
      computeReviewHash(target) !== reviewSnapshotHash ||
      JSON.stringify(target.evalSummary) !== reviewSnapshotEval ||
      JSON.stringify(target.pendingProposals || []) !== reviewSnapshotPendingProposals ||
      JSON.stringify(target.evidence) !== reviewSnapshotEvidence
    );
    const isLatestReviewRequest = () => (
      reviewRequestId === reviewRequestSeq.current &&
      evaluationWorkId === evaluationWorkSeq.current
    );
    const supersededResult = () => ({
      ok: false,
      summary: '새 평가·리뷰 요청으로 이전 결과를 반영하지 않았습니다.',
      meta: '이전 요청 무시',
      superseded: true,
    });
    const reviewThread = activeThreadIdRef.current;
    const controller = opts?.controller ?? new AbortController();
    const signal = controller.signal;
    const litAbortController = new AbortController();
    const scopeControl = {
      caseId: snap.id,
      threadId: reviewThread,
      skipLiterature: false,
      abortLiterature: () => litAbortController.abort(),
    };
    activeReviewScopeControlRef.current = scopeControl;
    const stopMascotWork = opts?.controller
      ? undefined
      : startMascotWork({ caseId: snap.id, activity: 'review', controller });
    const reportProgress = (message: string) => showReviewProgress(controller, message);
    const timings: string[] = [];
    const recordTime = (stage: string, start: number) => {
      const elapsed = (performance.now() - start) / 1000;
      timings.push(`${stage} ${elapsed < 0.01 ? '<0.01' : elapsed.toFixed(2)}초`);
    };
    setReviewBusy(true);
    setReviewError('');
    try {
      let working = snap;
      let aiMeta = '규칙 엔진';
      let aiFormatError = false;
      let aiOfflinePreview = false;
      let aiConnError = '';
      let changedCount = 0;
      let hasNewAiPairs = false;
      // 분리·증상 묶기 제안은 사용자가 카드에서 수락할 때까지 반영하지 않는다.
      let confirmProposals: StructuredProposal[] = [];
      const failedMap = new Map<string, FailedLiteratureTarget>();

      const runLiteratureFetch = (targetCase: AdrCase, excludeKeys?: Set<string>) =>
        new Promise<EvidenceFetchResult>((resolve) => {
          const empty = (): EvidenceFetchResult => ({
            items: [],
            caseId: targetCase.id,
            requestId: -1,
            queriedKeys: [],
            failedTargets: [],
          });
          const litFetchController = new AbortController();
          const abort = () => {
            litFetchController.abort();
            done(empty());
          };
          const done = (result: EvidenceFetchResult) => {
            signal.removeEventListener('abort', abort);
            litAbortController.signal.removeEventListener('abort', abort);
            resolve(result);
          };
          signal.addEventListener('abort', abort, { once: true });
          litAbortController.signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted || litAbortController.signal.aborted) {
            abort();
            return;
          }
          void fetchEvidenceForCase(targetCase, litFetchController.signal, reportProgress, excludeKeys)
            .then(done, () => done(empty()));
        });

      const initialTargets = collectCaseLiteratureTargets(working, getDerivedDrug(working));
      const queriedTargetKeys = new Set<string>();
      let preFetchedItems: LiteratureItem[] = [];
      let preFetchAttempted = false;

      if (initialTargets.length > 0 && !scopeControl.skipLiterature) {
        preFetchAttempted = true;
        const literatureStarted = performance.now();
        const preEvidence = await runLiteratureFetch(working);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime('문헌 조회', literatureStarted);
          for (const key of preEvidence.queriedKeys) queriedTargetKeys.add(key);
          for (const failed of preEvidence.failedTargets) failedMap.set(failed.key, failed);
          if (isLatestEvidenceRequest(preEvidence) && preEvidence.items.length > 0) {
            preFetchedItems = preEvidence.items;
            working = { ...working, evidence: preEvidence.items };
            changedCount += 1;
          }
        }
      }

      const truncationNotice = !opts?.skipAi ? getPromptTruncationNotice(working, 'review') : null;
      if (!opts?.skipAi) {
        const aiStarted = performance.now();
        reportProgress('보고서를 준비하고 AI에 검토 요청 중');
        if (truncationNotice) reportProgress(truncationNotice);
        const promptText =
          opts?.userPrompt ||
          '현재 보고서 내용을 바탕으로 의심약/이상반응 표, 인과성(WHO-UMC), 검토의견을 최종 리뷰해 주세요.';
        const sys = buildReportSystemPrompt({
          history: '',
          scope: 'review',
          reportConfig,
          userRefs,
          pathBCases,
          curCase: working,
          reportRules: reportScopedRulesRef.current[snap.id] ?? [],
          evidence: preFetchedItems,
        });
        const effortNote = reasoningEffortNote(llmConfig.reasoningEffort);
        const { live, parsed } = await callAiWithAdrJsonRetry({
          actionLabel: 'AI 리뷰',
          systemPrompt: effortNote ? `${sys}\n\n${effortNote}` : sys,
          userPrompt: promptText,
          patientNames: collectPatientNames(snap, `${promptText}\n${snap.detail || snap.rawEmr}`),
          signal,
          onProgress: reportProgress,
        });
        if (live.ok || !live.offlinePreview) recordTime('AI', aiStarted);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();

        if (live.ok) {
          aiMeta = `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`;
          if (parsed && parsed.ok) {
            const opinionLine = parsed.data.opinion?.trim().split(/\r?\n/, 1)[0];
            if (opinionLine) reportProgress(`AI 검토의견 수신 · ${opinionLine}`);
            const proposals = buildStructuredProposals(parsed.data, working, parsed.warnings);
            for (const item of proposals.filter((p) => !isConfirmOnlyProposal(p.kind))) {
              const prop = preserveProposedSymptoms(item, proposals, working);
              working = applyStructuredProposal(working, prop);
              changedCount += 1;
            }
            confirmProposals = proposals.filter((p) => isConfirmOnlyProposal(p.kind));
            if (!parsed.data.patient && parsed.data.detail) {
              const extracted = parsePatientMetaFromText(parsed.data.detail, working.meta);
              const filledTemplateField = extracted.some((field, index) => {
                const previous = working.meta[index];
                return previous?.manual && !previous.v.trim() && field.v.trim() !== '';
              });
              if (extracted.length > working.meta.length || filledTemplateField) {
                working = { ...working, showMeta: true, meta: extracted };
              }
            }
            if (parsed.data.causality?.who) {
              working = {
                ...working,
                evalSummary: {
                  ...working.evalSummary,
                  kaersBox: parsed.data.causality.kaersBox || working.evalSummary.kaersBox,
                  emrBox: parsed.data.causality.emrBox || working.evalSummary.emrBox,
                },
              };
            }
            if (parsed.data.causality?.pairs?.length) {
              hasNewAiPairs = true;
              working = {
                ...working,
                evalSummary: {
                  ...working.evalSummary,
                  pairEvals: parsed.data.causality.pairs.map((p, idx) => ({
                    ...p,
                    id: `ai_pair_${idx}_${p.term}`,
                  })),
                },
              };
            }
          } else {
            aiFormatError = true;
            reportProgress('AI 응답 형식 오류 · 규칙 평가로 계속');
            setReviewError('AI 응답에 올바른 보고서 JSON 형식이 없어 규칙 엔진으로만 판정했습니다.');
          }
        } else if (live.offlinePreview) {
          aiOfflinePreview = true;
        } else {
          aiConnError = live.error;
          reportProgress(`AI 리뷰 실패 · ${live.error}`);
          const limitHint = /\b429\b/.test(live.error)
            ? ' 제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요.'
            : '';
          setReviewError(
            `AI 리뷰에 실패했습니다(${live.error}). 규칙 평가와 문헌 조회만 반영했습니다.${limitHint}`
          );
        }
      }

      // Path B (빈 표에서 AI가 의심약을 추출한 경우) 또는 Path A에서 새 의심약이 추가된 경우 차집합 조회
      const postTargets = collectCaseLiteratureTargets(working, getDerivedDrug(working));
      const remainingTargets = postTargets.filter((t) => !queriedTargetKeys.has(buildLiteratureTargetKey(t)));
      if (!scopeControl.skipLiterature && remainingTargets.length > 0) {
        const postLitStarted = performance.now();
        const postEvidence = await runLiteratureFetch(working, preFetchAttempted ? queriedTargetKeys : undefined);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('추가 문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime(preFetchAttempted ? '추가 문헌 조회' : '문헌 조회', postLitStarted);
          for (const failed of postEvidence.failedTargets) failedMap.set(failed.key, failed);
          if (isLatestEvidenceRequest(postEvidence) && postEvidence.items.length > 0) {
            const mergedEvidence =
              preFetchAttempted && preFetchedItems.length > 0
                ? [...preFetchedItems, ...postEvidence.items]
                : postEvidence.items;
            working = { ...working, evidence: mergedEvidence };
            changedCount += 1;
          }
        }
      }

      reportProgress('규칙으로 인과성 평가 중');
      // Quantitative causality via Rust engine (or local fallback)
      const prevWho = working.evalSummary.who;
      const ruleStarted = performance.now();
      working = await applyCaseCausalityFromFacts(working, policy, undefined, {
        recomputePairs: !hasNewAiPairs,
        onProgress: reportProgress,
      });
      recordTime('규칙 판정', ruleStarted);
      if (working.evalSummary.who !== prevWho && working.evalSummary.who !== '미평가') {
        changedCount += 1;
      }

      if (!working.opinion.trim() && !working.customOpinionEdited && working.evalSummary.who !== '미평가') {
        const localOpinion = buildLocalProseOpinion(working, reportConfig);
        if (localOpinion) {
          working = { ...working, opinion: localOpinion, showOpinion: true };
          changedCount += 1;
        }
      }

      const auditText = [working.opinion, working.detail].filter(Boolean).join('\n');
      if (hasCitationIdentifier(auditText)) {
        const audits = await auditCitationsSafe(auditText, collectCitationExpectedTerms(working)).catch(() => null);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        if (audits) {
          working = { ...working, citationAudits: audits };
        }
      } else if (working.citationAudits?.length) {
        working = { ...working, citationAudits: undefined };
      }

      // Timeline generation from rows
      const nextTimeline = buildTimelineFromCase(working);
      if (nextTimeline.length !== working.timeline.length) changedCount += 1;

      // Date / outcome validation doubts
      const fieldWarns = collectCaseDateAndFieldWarnings(working);
      const preservedDoubts = working.evalSummary.doubts.filter((d) => !d.id.startsWith('val_'));
      const valDoubts = fieldWarns.map((w, idx) => ({ id: `val_${idx}`, text: w, resolved: false }));

      // 같은 제안이 중복해서 쌓이지 않게, 이미 대기 중이거나 거부된 확인 카드와 요약이 같은 것은 제외한다.
      const existingPending = working.pendingProposals || [];
      const newConfirmProposals = confirmProposals.filter(
        (np) => !existingPending.some((ep) => ep.kind === np.kind && ep.summary === np.summary)
      );

      if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
      const finalCase: AdrCase = {
        ...working,
        originalDetail: working.originalDetail ?? working.detail,
        showOpinion: true,
        lastStep: 3,
        timeline: nextTimeline,
        aiCausalityNote: undefined,
        reviewedAt: new Date().toISOString(),
        pendingProposals: [...existingPending, ...newConfirmProposals],
        evalSummary: {
          ...working.evalSummary,
          doubts: [...preservedDoubts, ...valDoubts],
        },
      };
      if (!isLatestReviewRequest()) return supersededResult();
      const latestCase = casesRef.current.find((item) => item.id === snap.id);
      if (!latestCase || hasReviewSnapshotChanged(latestCase)) {
        const message = '리뷰 중 문서·평가·문헌 또는 제안이 변경되어 결과를 반영하지 않았습니다. 최신 상태로 다시 리뷰해 주세요.';
        setReviewError(message);
        showToast(message);
        return { ok: false, summary: message, meta: '변경 감지로 반영 중단' };
      }
      finalCase.reviewedHash = computeReviewHash(finalCase);
      updateCaseById(snap.id, (current) => (
        isLatestReviewRequest() && !hasReviewSnapshotChanged(current)
          ? { ...finalCase, writingNotes: current.writingNotes }
          : current
      ));

      const pairEvals = finalCase.evalSummary.pairEvals || [];
      const pairLines = pairEvals.map((p, i) =>
        `(${i + 1}) ${[p.drug, p.term].filter(Boolean).join(' — ')}: WHO-UMC ${shortWhoLabel(p.who)}, 한국형 ${p.kor}, Naranjo ${shortNaranjoScore(p.naranjo)}, ${p.sae}${p.outcome ? ` · ${p.outcome}` : ''}${p.source === 'ai' ? ' · AI 추정, 확인 필요' : ''}`
      );
      const summary =
        changedCount > 0 || finalCase.evalSummary.who !== '미평가'
          ? pairEvals.length > 1
            ? `리뷰 완료: 이상반응 ${pairEvals.length}건 쌍별 등급 ${pairEvals.map((p) => shortWhoLabel(p.who)).join(' / ')} (총 ${Math.max(1, changedCount)}개 항목 반영)`
            : `리뷰 완료: WHO-UMC ${finalCase.evalSummary.who}, 한국형 ${finalCase.evalSummary.kor} (총 ${Math.max(1, changedCount)}개 항목 반영)`
          : '리뷰 완료 (변경 사항 없음 — 의심약 또는 이상반응 행을 입력하면 정량 인과성이 계산됩니다)';
      const failedTargets = scopeControl.skipLiterature ? [] : Array.from(failedMap.values());
      const partialFailureNote =
        failedTargets.length > 0
          ? `⚠ 문헌 일부 조회 실패 (${failedTargets.map((item) => item.displayDrug).join(', ')}). 아래 버튼으로 실패한 항목만 다시 조회할 수 있습니다.`
          : '';
      const scopeNarrowNote = scopeControl.skipLiterature
        ? '사용자 요청에 따라 남은 문헌 조회를 제외하고 AI·규칙 검토를 완료했습니다.'
        : '';
      const reviewSummary = [summary, ...pairLines, truncationNotice, partialFailureNote, scopeNarrowNote, finalCase.opinion]
        .filter(Boolean)
        .join('\n\n');
      const reviewMeta = [aiMeta, ...timings].join(' · ');
      const literatureRetry: ChatLiteratureRetry | undefined =
        failedTargets.length > 0 ? { caseId: finalCase.id, failedTargets } : undefined;
      if (!opts?.userPrompt) {
        const messages = chatThreadsRef.current.find(t => t.id === reviewThread)?.messages || [];
        commitMessagesToThread(reviewThread, [
          ...messages,
          {
            id: `review_${Date.now()}`,
            sender: 'ai',
            text: reviewSummary,
            meta: reviewMeta,
            ...(literatureRetry ? { literatureRetry } : {}),
          },
        ]);
      }
      showToast(summary);
      return {
        ok: !aiConnError && !aiFormatError,
        summary: reviewSummary,
        meta: reviewMeta,
        failedTargets: failedTargets.length > 0 ? failedTargets : undefined,
        formatError: aiFormatError,
        error: aiConnError || undefined,
        offlinePreview: aiOfflinePreview,
      };
    } finally {
      if (activeReviewScopeControlRef.current === scopeControl) {
        activeReviewScopeControlRef.current = null;
      }
      stopMascotWork?.();
      if (reviewRequestId === reviewRequestSeq.current) setReviewBusy(false);
    }
  };

  const completeOnboarding = (skipped: boolean) => {
    onboardingDoneRef.current = true;
    setActiveModal(null);
    persistSettings({ onboardingDone: true });
    showToast(skipped ? '설정은 상단 [설정]에서 언제든 바꿀 수 있습니다.' : '설정을 저장했습니다.');
  };

  const markProposalCardApplied = (
    msgs: ChatMessage[],
    targetId: string,
    applied: boolean
  ): ChatMessage[] =>
    msgs.map((msg) => {
      if (!msg.proposalCards?.some((card) => card.targetId === targetId)) return msg;
      return {
        ...msg,
        proposalCards: msg.proposalCards.map((card) =>
          card.targetId === targetId ? { ...card, applied } : card
        ),
      };
    });

  const applyProposalTarget = (
    targetCase: AdrCase,
    target: { kind: 'fix' | 'structured'; id: string; label?: string }
  ):
    | { ok: true; next: AdrCase; label: string; undo: ChatProposalUndo }
    | { ok: false; message: string; alreadyApplied?: boolean } => {
    if (target.kind === 'fix') {
      const fix = targetCase.fixes.find((item) => item.id === target.id);
      if (!fix) {
        return { ok: false, message: '현재 문서에서 해당 제안을 찾지 못했어요. 제안 목록을 확인해 주세요.' };
      }
      if (fix.applied || fix.dictAdded) {
        return {
          ok: false,
          alreadyApplied: true,
          message: `‘${fix.orig} → ${fix.sugg}’ 제안은 이미 적용되었거나 사전에 추가되어 있어요.`,
        };
      }
      const { nextDetail, applied } = applyFixAtOffset(targetCase.detail, fix);
      if (!applied) {
        return {
          ok: false,
          message: `원문에서 ‘${fix.orig}’를 찾지 못해 적용하지 않았어요. 본문을 확인해 주세요.`,
        };
      }
      const label = target.label || `${fix.orig} → ${fix.sugg}`;
      const next: AdrCase = {
        ...targetCase,
        originalDetail: targetCase.originalDetail ?? targetCase.detail,
        detail: nextDetail,
        customDetailEdited: true,
        fixes: targetCase.fixes.map((item) =>
          item.id === fix.id ? { ...item, applied: true, appliedTo: fix.sugg } : item
        ),
      };
      return {
        ok: true,
        next,
        label,
        undo: {
          caseId: targetCase.id,
          label,
          targetId: fix.id,
          before: snapshotCaseFields(targetCase, CHAT_FIX_UNDO_FIELDS),
          expected: snapshotCaseFields(next, CHAT_FIX_UNDO_FIELDS),
        },
      };
    }

    const proposal = (targetCase.pendingProposals || []).find((item) => item.id === target.id);
    if (!proposal) {
      return { ok: false, message: '현재 문서에서 해당 구조화 제안을 찾지 못했어요.' };
    }
    if (proposal.applied || proposal.rejected) {
      return {
        ok: false,
        alreadyApplied: true,
        message: `‘${proposal.label}’ 제안은 이미 처리되어 있어요.`,
      };
    }
    if (isConfirmOnlyProposal(proposal.kind)) {
      return {
        ok: false,
        message: `‘${proposal.label}’은 문서 구조를 바꾸는 확인 제안이라 오른쪽 카드에서 직접 적용해 주세요.`,
      };
    }
    const next = applyStructuredProposal(targetCase, proposal);
    const appliedProposal = (next.pendingProposals || []).find((item) => item.id === proposal.id);
    if (!appliedProposal?.applied) {
      return {
        ok: false,
        message: appliedProposal?.warning || `‘${proposal.label}’을 적용하지 못했어요. 현재 표를 확인해 주세요.`,
      };
    }
    const fields = CHAT_STRUCTURED_UNDO_FIELDS[proposal.kind];
    if (fields.length === 0) {
      return {
        ok: false,
        message: '이 제안은 표나 본문에 직접 반영할 수 없어 오른쪽 카드에서 확인해 주세요.',
      };
    }
    return {
      ok: true,
      next,
      label: proposal.label,
      undo: {
        caseId: targetCase.id,
        label: proposal.label,
        targetId: proposal.id,
        before: snapshotCaseFields(targetCase, fields),
        expected: snapshotCaseFields(next, fields),
      },
    };
  };

  const revertLastChatProposal = (
    threadId: string,
    targetCase: AdrCase,
    baseMessages: ChatMessage[],
    undoButtonMessageId?: string
  ) => {
    const reply = (message: string, meta = '제안 조작', msgs = baseMessages) => {
      commitMessagesToThread(threadId, [
        ...msgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: message, meta },
      ]);
    };
    const undo = lastChatProposalUndoRef.current;
    if (!undo || undo.caseId !== targetCase.id) {
      reply('되돌릴 대화형 제안 적용 기록이 없어요. 오른쪽 제안 카드의 되돌리기 버튼을 사용해 주세요.');
      return;
    }
    const changedAfterApply = Object.entries(undo.expected).some(([field, expected]) =>
      JSON.stringify(targetCase[field as keyof AdrCase]) !== JSON.stringify(expected)
    );
    if (changedAfterApply) {
      lastChatProposalUndoRef.current = null;
      reply('적용 뒤 해당 항목이 바뀌어 자동으로 되돌리지 않았어요. 현재 값을 확인하고 오른쪽 제안 카드에서 직접 되돌려 주세요.');
      return;
    }
    updateCaseById(targetCase.id, (prev) => ({ ...prev, ...undo.before }), true);
    lastChatProposalUndoRef.current = null;
    let updatedMsgs = undo.targetId
      ? markProposalCardApplied(baseMessages, undo.targetId, false)
      : baseMessages;
    updatedMsgs = updatedMsgs.map((msg) =>
      msg.undoAction && (undoButtonMessageId ? msg.id === undoButtonMessageId : true)
        ? { ...msg, undoAction: { ...msg.undoAction, reverted: true } }
        : msg
    );
    reply(`방금 적용한 ‘${undo.label}’ 한 건을 되돌렸어요.`, '제안 되돌리기', updatedMsgs);
    showToast('방금 적용한 제안 한 건을 되돌렸습니다.');
  };

  const handleApplyProposalCard = (messageId: string, card: ChatProposalCardItem) => {
    const threadId = activeThreadIdRef.current;
    const thread = chatThreadsRef.current.find((t) => t.id === threadId);
    const currentMsgs = thread?.messages ?? messages;
    if (!currentMsgs.some((msg) => msg.id === messageId)) return;
    const targetCase = casesRef.current.find((c) => c.id === curCaseIdRef.current) || curCase;
    if (thread?.caseId && thread.caseId !== targetCase.id) {
      showToast('다른 문서가 열려 있어 해당 문서로 전환한 뒤 적용해 주세요.');
      return;
    }
    const result = applyProposalTarget(targetCase, {
      kind: card.targetKind,
      id: card.targetId,
      label: card.title,
    });
    if (!result.ok) {
      const nextMsgs = result.alreadyApplied
        ? markProposalCardApplied(currentMsgs, card.targetId, true)
        : currentMsgs;
      commitMessagesToThread(threadId, [
        ...nextMsgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: result.message, meta: '제안 조작' },
      ]);
      return;
    }
    lastChatProposalUndoRef.current = result.undo;
    updateCaseById(targetCase.id, () => result.next, true);
    const updatedMsgs = markProposalCardApplied(currentMsgs, card.targetId, true);
    commitMessagesToThread(threadId, [
      ...updatedMsgs,
      {
        id: `a_${Date.now()}`,
        sender: 'ai',
        text: `‘${result.label}’ 한 건을 적용했어요. 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
        meta: '제안 적용',
        undoAction: { caseId: targetCase.id, label: result.label },
      },
    ]);
    showToast(`제안(${result.label})을 적용했습니다.`);
  };

  const handleUndoChatProposal = (messageId: string) => {
    const threadId = activeThreadIdRef.current;
    const currentMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? messages;
    const targetCase = casesRef.current.find((c) => c.id === curCaseIdRef.current) || curCase;
    revertLastChatProposal(threadId, targetCase, currentMsgs, messageId);
  };

  const handleRetryFailedLiterature = async (messageId: string) => {
    const threadId = activeThreadIdRef.current;
    const currentMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? messages;
    const targetMsg = currentMsgs.find((msg) => msg.id === messageId);
    const retry = targetMsg?.literatureRetry;
    if (!retry || retry.resolved || retry.failedTargets.length === 0) return;

    const targetCase = casesRef.current.find((c) => c.id === retry.caseId);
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
          const itemKey = (ev: LiteratureItem) => `${ev.drug}::${ev.sourceLabel}::${ev.url || ev.quote}`;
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

  const handleProposalFollowup = (
    targetCase: AdrCase,
    threadId: string,
    afterUser: ChatMessage[],
    text: string,
  ): boolean => {
    const action = parseProposalFollowup(text);
    if (!action) return false;

    const reply = (
      message: string,
      meta = '제안 조작',
      msgs = afterUser,
      undoAction?: ChatMessage['undoAction']
    ) => {
      commitMessagesToThread(threadId, [
        ...msgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: message, meta, ...(undoAction ? { undoAction } : {}) },
      ]);
    };

    if (action.kind === 'undo') {
      revertLastChatProposal(threadId, targetCase, afterUser);
      return true;
    }

    const latestPinnedMsg = [...afterUser]
      .reverse()
      .find((msg) => msg.sender === 'ai' && (msg.proposalCards?.length ?? 0) > 0);
    if (latestPinnedMsg?.proposalCards?.length) {
      const pinnedCard = latestPinnedMsg.proposalCards[action.index];
      if (!pinnedCard) {
        reply(`생성된 제안 카드는 ${latestPinnedMsg.proposalCards.length}건이에요. 번호를 다시 확인해 주세요.`);
        return true;
      }
      const result = applyProposalTarget(targetCase, {
        kind: pinnedCard.targetKind,
        id: pinnedCard.targetId,
        label: pinnedCard.title,
      });
      if (!result.ok) {
        const nextMsgs = result.alreadyApplied
          ? markProposalCardApplied(afterUser, pinnedCard.targetId, true)
          : afterUser;
        reply(result.message, '제안 조작', nextMsgs);
        return true;
      }
      lastChatProposalUndoRef.current = result.undo;
      updateCaseById(targetCase.id, () => result.next, true);
      const updatedMsgs = markProposalCardApplied(afterUser, pinnedCard.targetId, true);
      reply(
        `‘${result.label}’ 한 건을 적용했어요. 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
        '제안 적용',
        updatedMsgs,
        { caseId: targetCase.id, label: result.label }
      );
      showToast('대화에서 선택한 제안 한 건을 적용했습니다.');
      return true;
    }

    type Candidate =
      | { kind: 'fix'; id: string; label: string }
      | { kind: 'structured'; id: string; label: string };
    const fixes = targetCase.fixes.filter((fix) => !fix.applied && !fix.dictAdded);
    const proposals = (targetCase.pendingProposals || []).filter((proposal) => !proposal.applied && !proposal.rejected);
    const candidates: Candidate[] = [
      ...fixes.map((fix) => ({ kind: 'fix' as const, id: fix.id, label: `${fix.orig} → ${fix.sugg}` })),
      ...proposals.map((proposal) => ({ kind: 'structured' as const, id: proposal.id, label: proposal.label })),
    ];
    const candidate = candidates[action.index];
    if (!candidate) {
      reply(`현재 적용할 수 있는 제안은 ${candidates.length}건이에요. 번호를 다시 확인해 주세요.`);
      return true;
    }
    const result = applyProposalTarget(targetCase, candidate);
    if (!result.ok) {
      reply(result.message);
      return true;
    }
    lastChatProposalUndoRef.current = result.undo;
    updateCaseById(targetCase.id, () => result.next, true);
    reply(
      `‘${result.label}’ 한 건을 적용했어요. 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
      '제안 적용',
      afterUser,
      { caseId: targetCase.id, label: result.label }
    );
    showToast(
      candidate.kind === 'fix'
        ? '대화에서 선택한 제안 한 건을 적용했습니다.'
        : '대화에서 선택한 구조화 제안 한 건을 적용했습니다.'
    );
    return true;
  };

  const handleSendChat = async (
    text: string,
    attachments: string[],
    imagesBase64: string[] = [],
    attachedTexts: string[] = [],
    options?: ChatSendOptions,
  ) => {
    const effectiveScope: ChatScope = options?.choiceId === 'draft' ? 'write' : chatScope;
    const readOnlyRequest =
      options?.choiceId === 'summary' || options?.choiceId === 'draft' || isChatOnlyRequest(text);
    const targetCaseId = curCase.id;
    const targetCaseSnap = curCase;
    let threadId = activeThreadIdRef.current;
    const selectedThread = chatThreadsRef.current.find((thread) => thread.id === threadId);
    const editedPrefix = options?.editedMessageId && selectedThread
      ? messagesBeforeEditedRequest(selectedThread.messages, options.editedMessageId)
      : null;

    if (options?.editedMessageId) {
      const previousWork = pendingMascotWorkRef.current.filter((work) =>
        'threadId' in work ? work.threadId === selectedThread?.id : work.caseId === targetCaseId);
      if (previousWork.length > 0) {
        previousWork.forEach((work) => work.controller.abort());
        const remainingWork = pendingMascotWorkRef.current.filter((work) => !previousWork.includes(work));
        pendingMascotWorkRef.current = remainingWork;
        setPendingMascotWork(remainingWork);
        showToast('이전 작업을 중단하고 수정한 요청으로 새로 시작합니다.');
      }
      if (!selectedThread || selectedThread.caseId !== targetCaseId || editedPrefix === null) {
        showToast('편집할 원래 메시지를 찾지 못했습니다.');
        return;
      }
    }

    // Old conversations have no reliable document association. Keep them in history,
    // but never carry their contents into a request for another or unknown document.
    const canUseHistory = !selectedThread || selectedThread.caseId === targetCaseId;
    let currentMessages: ChatMessage[];
    let commitMeta: ChatThreadCommitMeta = {};
    if (options?.editedMessageId) {
      threadId = `thread_${crypto.randomUUID()}`;
      currentMessages = editedPrefix ?? [];
      commitMeta = {
        parentThreadId: selectedThread!.id,
        sourceMessageId: options.editedMessageId,
        title: `수정본 · ${text.slice(0, 34) || '첨부 요청'}`,
      };
      activeThreadIdRef.current = threadId;
      setActiveThreadId(threadId);
      setMessages(currentMessages);
    } else if (!canUseHistory) {
      threadId = `thread_${crypto.randomUUID()}`;
      currentMessages = [];
      activeThreadIdRef.current = threadId;
      setActiveThreadId(threadId);
      setMessages([]);
    } else {
      currentMessages = selectedThread?.messages ?? [];
    }

    const userMsg: ChatMessage = {
      id: `m_${crypto.randomUUID()}`,
      sender: 'user',
      text,
      meta: '나 · 방금',
      ...(attachments.length > 0 ? { attachmentLabels: [...attachments] } : {}),
    };
    const afterUser = [...currentMessages, userMsg];
    commitMessagesToThread(threadId, afterUser, commitMeta);

    const scopeNarrow =
      !options?.choiceMessageId && attachments.length === 0 && imagesBase64.length === 0
        ? parseInProgressScopeNarrow(text)
        : null;
    if (
      scopeNarrow?.action === 'skip_literature' &&
      activeReviewScopeControlRef.current &&
      (activeReviewScopeControlRef.current.caseId === targetCaseId ||
        activeReviewScopeControlRef.current.threadId === threadId)
    ) {
      activeReviewScopeControlRef.current.skipLiterature = true;
      activeReviewScopeControlRef.current.abortLiterature();
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: '진행 중인 리뷰에서 남은 문헌 조회를 제외하고 AI·규칙 검토를 계속합니다.',
          meta: '범위 조정',
        },
      ]);
      showToast('문헌 조회를 제외하고 리뷰를 이어갑니다.');
      return;
    }

    if (!options?.choiceMessageId) {
      const choicePrompt = buildAmbiguousChatChoice(text, attachments);
      if (choicePrompt) {
        const choiceMessageId = `choice_${crypto.randomUUID()}`;
        pendingChoicePayloadsRef.current.set(choiceMessageId, {
          attachmentLabels: [...attachments],
          imagesBase64: [...imagesBase64],
          attachedTexts: [...attachedTexts],
        });
        commitMessagesToThread(threadId, [
          ...afterUser,
          {
            id: choiceMessageId,
            sender: 'ai',
            text: choicePrompt.question,
            meta: '선택 필요',
            choicePrompt,
          },
        ], commitMeta);
        return;
      }
    }

    if (
      attachments.length === 0 &&
      imagesBase64.length === 0 &&
      handleProposalFollowup(targetCaseSnap, threadId, afterUser, text)
    ) {
      return;
    }

    // Questions about app-owned data are answered before rule-save or AI
    // routing. They must not change settings or send the report to a model.
    const caseReportRules = reportScopedRulesRef.current[targetCaseSnap.id] ?? [];
    const localAction =
      attachments.length === 0 && imagesBase64.length === 0
        ? resolveLocalChatAction(text, reportConfig.customRules, targetCaseSnap, caseReportRules)
        : null;
    if (localAction) {
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: 'read_' + Date.now(),
          sender: 'ai',
          text: localAction.reply,
          meta: localAction.meta,
          ...(localAction.fieldJumps?.length ? { fieldJumps: localAction.fieldJumps } : {}),
        },
      ]);
      return;
    }

    // EMR 원문 붙여넣기처럼 긴 문서는 규칙으로 오인하지 않는다.
    const ruleCommand =
      !options?.choiceMessageId && attachments.length === 0 && imagesBase64.length === 0
        ? parseChatRuleCommand(text, caseReportRules[caseReportRules.length - 1])
        : null;
    if (ruleCommand?.scope === 'report') {
      const nextCaseRules = caseReportRules.includes(ruleCommand.text)
        ? caseReportRules
        : [...caseReportRules, ruleCommand.text];
      const nextScopedMap = { ...reportScopedRulesRef.current, [targetCaseSnap.id]: nextCaseRules };
      reportScopedRulesRef.current = nextScopedMap;
      setReportScopedRulesByCase(nextScopedMap);
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: `이 보고서에 한해 다음 작성부터 적용할게요. 공통 작성 규칙은 그대로 두었어요.\n> ${ruleCommand.text}`,
          meta: '이번 보고서 규칙',
        },
      ]);
      showToast('이 보고서에만 임시 규칙을 적용했습니다.');
      return;
    }
    if (ruleCommand?.scope === 'global') {
      const existingRule = reportConfig.customRules.find((r) => r.text.trim() === ruleCommand.text);
      const nextCustomRules = existingRule
        ? reportConfig.customRules.map((r) => (r.id === existingRule.id ? { ...r, enabled: true } : r))
        : [{ id: `cr_${Date.now()}`, text: ruleCommand.text, enabled: true }, ...reportConfig.customRules];
      const nextCfg: ReportConfig = {
        ...reportConfig,
        customRules: nextCustomRules,
      };
      updateReportConfig(nextCfg);
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: `작성 규칙에 추가했습니다. 저장된 규칙은 총 ${nextCfg.customRules.filter((r) => r.enabled).length}건이고, 아래 [규칙] 버튼으로 확인·수정할 수 있습니다.\n> ${ruleCommand.text}`,
          meta: '규칙',
        },
      ]);
      showToast('작성 규칙에 추가했습니다.');
      return;
    }

    const attachedBlock = attachedTexts.length ? `\n\n${attachedTexts.join('\n\n')}` : '';
    const intent = readOnlyRequest ? 'report' : classifyChatIntent(text, attachments);
    const activity = intent !== 'report' ? 'answer' : effectiveScope === 'write' ? 'draft' : effectiveScope;
    const controller = new AbortController();
    const stopMascotWork = startMascotWork({ threadId, activity, controller });
    try {
      const fullUserPrompt = `${text}${attachedBlock}`;

      if (intent === 'report' && effectiveScope === 'edit' && !readOnlyRequest) {
        const res = await runEditProofread(fullUserPrompt, controller.signal);
        if (controller.signal.aborted) return;
        const latestMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;
        commitMessagesToThread(threadId, [
          ...latestMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: res.cleanReply,
            meta: res.meta,
            ...(res.proposalCards?.length ? { proposalCards: res.proposalCards } : {}),
          },
        ]);
        if (curStep !== 2) setPendingStepConfirm({ targetStep: 2, label: '첨삭' });
        return;
      }

      if (intent === 'report' && effectiveScope === 'review' && !readOnlyRequest) {
        const res = await runReview({ userPrompt: fullUserPrompt, controller });
        if (controller.signal.aborted || res.superseded) return;
        const latestMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;
        const replyText = res.offlinePreview
          ? '웹 미리보기 모드에서는 규칙 엔진으로 인과성을 판정했습니다. AI 검토의견은 데스크톱 앱에서 연결 후 생성됩니다.'
          : res.formatError
            ? 'AI가 보고서 형식(JSON)으로 응답하지 않아 규칙 엔진으로만 판정했습니다. 다시 시도를 눌러 재실행할 수 있습니다.'
            : res.error
              ? `AI 리뷰에 실패해(${res.error}) 규칙 엔진 평가와 문헌 조회만 반영했습니다.${/\b429\b/.test(res.error) ? ' 제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요.' : ' 원인을 확인한 후 [다시 리뷰]로 재시도해 주세요.'}`
              : res.summary;
        commitMessagesToThread(threadId, [
          ...latestMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: replyText,
            meta: res.meta,
            ...(res.failedTargets?.length
              ? { literatureRetry: { caseId: targetCaseId, failedTargets: res.failedTargets } }
              : {}),
          },
        ]);
        if (curStep !== 3) setPendingStepConfirm({ targetStep: 3, label: '리뷰' });
        return;
      }

      const historyBlock = currentMessages
        .slice(-6)
        .map((m) => `${m.sender === 'user' ? '사용자' : 'AI'}: ${m.text.slice(0, 600)}`)
        .join('\n');
      const clinicalRequest = intent === 'report' && !readOnlyRequest;
      const activeRules = reportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');
      const activeReportRules = caseReportRules.map((r) => `- ${r}`).join('\n');

      const basePrompt =
        intent === 'casual'
          ? buildCasualSystemPrompt(historyBlock)
          : intent === 'question'
            ? buildQuestionSystemPrompt(historyBlock, activeRules, activeReportRules)
            : buildReportSystemPrompt({
                history: historyBlock,
                scope: effectiveScope,
                reportConfig,
                userRefs,
                pathBCases,
                curCase: targetCaseSnap,
                readOnly: readOnlyRequest,
                reportRules: caseReportRules,
              });
      const effortNote = reasoningEffortNote(llmConfig.reasoningEffort);
      const systemPrompt = effortNote ? `${basePrompt}\n\n${effortNote}` : basePrompt;

      const chatPatientNames = collectPatientNames(targetCaseSnap, fullUserPrompt);
      let live: Awaited<ReturnType<typeof sendLlmChatSafe>>;
      let parsed: ReturnType<typeof parseAdrUpdateResponse> | null = null;
      if (clinicalRequest) {
        const res = await callAiWithAdrJsonRetry({
          actionLabel: '채팅 요청',
          systemPrompt,
          userPrompt: fullUserPrompt,
          patientNames: chatPatientNames,
          imagesBase64,
          signal: controller.signal,
        });
        live = res.live;
        parsed = res.parsed;
      } else {
        let extraMaskTerms: string[] = [];
        if (isCloudPhiConfirmNeeded(llmConfig, providerStatuses)) {
          const phiDecision = await requestPhiConfirmationIfNeeded({
            actionLabel: '채팅 요청',
            previewText: `${fullUserPrompt}\n\n${systemPrompt}`,
            patientNames: chatPatientNames,
            signal: controller.signal,
          });
          if (!phiDecision.proceed || controller.signal.aborted) {
            showToast(controller.signal.aborted ? '작업을 중단했습니다.' : '외부 AI 전송을 취소했습니다.');
            return;
          }
          extraMaskTerms = phiDecision.extraMaskTerms;
        }
        live = await sendLlmChatSafe({
          config: llmConfig,
          systemPrompt,
          userPrompt: fullUserPrompt,
          patientNames: chatPatientNames,
          extraMaskTerms,
          imagesBase64,
          signal: controller.signal,
        });
      }

      if (controller.signal.aborted) { showToast('작업을 중단했습니다.'); return; }
      const latestThreadMsgs =
        chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;

      if (live.ok) {
        if (readOnlyRequest) {
          const readOnlyReply = parseAdrUpdateResponse(live.data.reply).cleanReply || '응답을 확인했습니다.';
          commitMessagesToThread(threadId, [
            ...latestThreadMsgs,
            {
              id: `a_${crypto.randomUUID()}`,
              sender: 'ai',
              text: readOnlyReply,
              meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''} · 채팅에만 표시`,
            },
          ]);
          return;
        }
        let cleanReply = live.data.reply;
        const appliedFields: string[] = [];
        if (clinicalRequest) {
          if (!parsed || !parsed.ok) {
            commitMessagesToThread(threadId, [
              ...latestThreadMsgs,
              {
                id: `a_${Date.now()}`,
                sender: 'ai',
                text: 'AI가 문서에 반영할 변경을 만들지 못했습니다(형식 오류). 아래 내용을 확인하거나 다시 시도해 주세요.',
                meta: `${live.data.providerUsed} · 형식 오류`,
              },
            ]);
            showToast('AI 응답 형식 오류로 문서에 반영되지 않았습니다.');
            return;
          }
          cleanReply = parsed.cleanReply;
          let workingCase = casesRef.current.find((c) => c.id === targetCaseId) || targetCaseSnap;
          if (parsed.data.title) {
            workingCase = { ...workingCase, title: parsed.data.title, isBlank: false };
            appliedFields.push('제목');
          }
          if (parsed.data.detail) {
            workingCase = effectiveScope === 'write'
              ? applyA4WritingDraft(workingCase, parsed.data.detail)
              : { ...workingCase, detail: parsed.data.detail, customDetailEdited: true, isBlank: false };
            appliedFields.push('상세내용');
          }
          if (parsed.data.opinion && effectiveScope !== 'write') {
            workingCase = {
              ...workingCase,
              opinion: parsed.data.opinion,
              showOpinion: true,
              customOpinionEdited: true,
              isBlank: false,
            };
            appliedFields.push('검토의견');
          }
          const proposals = buildStructuredProposals(
            { ...parsed.data, title: undefined, opinion: undefined },
            workingCase,
            parsed.warnings
          );
          for (const item of proposals.filter((entry) => effectiveScope !== 'write' && !isConfirmOnlyProposal(entry.kind))) {
            const prop = preserveProposedSymptoms(item, proposals, workingCase);
            workingCase = applyStructuredProposal(workingCase, prop);
            appliedFields.push(prop.label);
          }
          const pendingConfirmations = proposals.filter((item) => effectiveScope !== 'write' && isConfirmOnlyProposal(item.kind));
          workingCase = { ...workingCase, pendingProposals: [...(workingCase.pendingProposals || []), ...pendingConfirmations] };
          if (effectiveScope !== 'write' && !parsed.data.patient && workingCase.detail) {
            workingCase = {
              ...workingCase,
              showMeta: true,
              meta: parsePatientMetaFromText(workingCase.detail, workingCase.meta),
            };
          }
          if (effectiveScope !== 'write' && parsed.data.causality?.pairs?.length) {
            workingCase = {
              ...workingCase,
              evalSummary: {
                ...workingCase.evalSummary,
                pairEvals: parsed.data.causality.pairs.map((p, idx) => ({
                  ...p,
                  id: `ai_pair_${idx}_${p.term}`,
                })),
              },
            };
          }
          if (effectiveScope !== 'write') {
            workingCase = await applyCaseCausalityFromFacts(workingCase, policy, undefined, { recomputePairs: !parsed.data.causality?.pairs?.length });
            workingCase.timeline = buildTimelineFromCase(workingCase);
          }
          updateCaseById(targetCaseId, (current) => ({ ...workingCase, writingNotes: current.writingNotes }), true);

          if (appliedFields.length > 0) {
            showToast(`A4 보고서(${appliedFields.join(', ')})에 반영했습니다.`);
          }
        }
        commitMessagesToThread(threadId, [
          ...latestThreadMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text:
              appliedFields.length > 0
                ? `${appliedFields.join(', ')} 항목을 보고서에 반영했습니다.${cleanReply ? `\n\n${cleanReply}` : ''}`
                : cleanReply || '응답을 확인했습니다.',
            meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`,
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

      const offlineReply =
        effectiveScope === 'write'
          ? '웹 미리보기 모드여서 AI 초안 생성은 실행되지 않습니다. 데스크톱 앱에서 AI를 연결해 사용해 주세요.'
          : '리뷰 단계로 전환하려면 아래 [리뷰로 이동]을 누르거나 데스크톱 앱에서 AI를 연결해 주세요.';
      if (curStep !== 1) setPendingStepConfirm({ targetStep: 1, label: '쓰기' });
      commitMessagesToThread(threadId, [
        ...latestThreadMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: offlineReply,
          meta: '웹 미리보기 안내',
        },
      ]);
    } finally {
      stopMascotWork();
    }
  };

  const handleResolveChatChoice = (messageId: string, optionId: ChatChoiceId, request: string) => {
    const owner = chatThreadsRef.current.find((thread) =>
      thread.messages.some((message) => message.id === messageId));
    const choiceMessage = owner?.messages.find((message) => message.id === messageId);
    if (!owner || !choiceMessage?.choicePrompt || choiceMessage.choicePrompt.resolvedOptionId) return;

    const nextMessages = owner.messages.map((message) =>
      message.id === messageId
        ? {
            ...message,
            choicePrompt: {
              ...choiceMessage.choicePrompt!,
              resolvedOptionId: optionId,
              resolvedRequest: request,
            },
          }
        : message);
    commitMessagesToThread(owner.id, nextMessages);

    const payload = pendingChoicePayloadsRef.current.get(messageId);
    pendingChoicePayloadsRef.current.delete(messageId);
    const attachmentLabels = payload?.attachmentLabels ?? choiceMessage.choicePrompt.attachmentLabels;
    void handleSendChat(
      request,
      attachmentLabels,
      payload?.imagesBase64 ?? [],
      payload?.attachedTexts ?? [],
      { choiceMessageId: messageId, choiceId: optionId },
    );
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
            visibleMascotWork?.controller.abort();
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
            requestAnimationFrame(() => patientSetPanelRef.current?.focus());
          }}
          docStyle={docStyle}
          onChangeDocStyle={updateDocStyle}
          writingSettings={writingSettings}
          onAddWritingNote={addWritingNote}
          onSaveWritingSettings={(draft) => {
            const next = normalizeWritingSettings(draft);
            setWritingSettings(next);
            persistSettings({ writingSettings: next });
          }}
          onGenerateWritingDraft={generateA4WritingDraft}
          onApplyWritingDraft={(body, draft) => {
            const current = casesRef.current.find((item) => item.id === curCase.id);
            if (!current || curCaseIdRef.current !== current.id || (current.originalDetail ?? current.detail) !== body) return false;
            updateCaseById(current.id, (item) => (
              (item.originalDetail ?? item.detail) === body ? applyA4WritingDraft(item, draft) : item
            ), true);
            return true;
          }}
          onUpdateCase={updateCurCase}
          onRunEdit={() => { void runEditProofread(); }}
          onRunReview={() => { void runReview(); }}
          editBusy={editBusy}
          reviewBusy={reviewBusy}
          onApplyFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx || fx.applied) return p;
              const { nextDetail, applied } = applyFixAtOffset(p.detail, fx);
              if (!applied) return p;
              return {
                ...p,
                originalDetail: p.originalDetail ?? p.detail,
                detail: nextDetail,
                customDetailEdited: true,
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: true, appliedTo: fx.sugg } : x)),
              };
            }, true)
          }
          onUndoFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx || !fx.applied) return p;
              return {
                ...p,
                detail: undoFixAtOffset(p.detail, fx),
                customDetailEdited: true,
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: false, dictAdded: false, appliedTo: null } : x)),
              };
            }, true)
          }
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
            const snap = casesRef.current.find((c) => c.id === curCase.id) || curCase;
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
              onChangeSets={(sets) => {
                setPatientInfoSets(sets);
                persistSettings({ patientInfoSets: sets });
              }}
              onApply={(fields) => {
                updateCurCase((current) => applyPatientInfoSet(current, fields), true);
                setPatientSetTrigger(null);
                requestAnimationFrame(() => patientTableRef.current?.querySelector('textarea')?.focus());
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
          onApplyFix={(id) => {
            const fx = curCase.fixes.find((x) => x.id === id);
            if (!fx || fx.applied) return;
            const check = applyFixAtOffset(curCase.detail, fx);
            if (!check.applied) {
              showToast(`원문에서 "${fx.orig}" 부분을 찾지 못해 반영할 수 없습니다.`);
              return;
            }
            updateCurCase((p) => {
              const target = p.fixes.find((x) => x.id === id);
              if (!target || target.applied) return p;
              const { nextDetail, applied } = applyFixAtOffset(p.detail, target);
              if (!applied) return p;
              return {
                ...p,
                originalDetail: p.originalDetail ?? p.detail,
                detail: nextDetail,
                customDetailEdited: true,
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: true, appliedTo: target.sugg } : x)),
              };
            }, true);
          }}
          onUndoFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx) return p;
              return {
                ...p,
                detail: fx.applied ? undoFixAtOffset(p.detail, fx) : p.detail,
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: false, dictAdded: false, appliedTo: null } : x)),
              };
            }, true)
          }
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
            }, true);
            showToast('첨삭·구조화 제안을 모두 적용했습니다.');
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
            }, true);
            if (targetProposal?.kind === 'detail') {
              showToast('정리된 상세내용을 보고서에 반영했습니다. (원문은 ① 쓰기에 보존)');
            }
          }}
          onUndoDetailProposal={handleUndoDetailProposal}
          onAnswerEditQuestion={handleAnswerEditQuestion}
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

      {availableUpdate && <UpdatePrompt update={availableUpdate} ready={workspaceLoaded} workInProgress={pendingMascotWork.length > 0 || backgroundWork > 0}
        onClose={() => setAvailableUpdate(null)} beforeInstall={async () => {
          // Saves can be enqueued while this loop awaits (background literature/policy work),
          // so re-read the unsaved set instead of snapshotting it once.
          for (let pass = 0; pass < 3; pass += 1) {
            const ids = new Set([...pendingSaveIdsRef.current, ...getUnsavedCaseIds()]);
            if (view === 'editor' && casesRef.current.some((item) => item.id === curCase.id)) ids.add(curCase.id);
            if (ids.size === 0) break;
            for (const id of ids) {
              const item = casesRef.current.find((candidate) => candidate.id === id);
              if (item) await saveCaseSafe(item.id, item.title, item.dateSort, JSON.stringify(item));
              pendingSaveIdsRef.current.delete(id);
            }
          }
          await saveSettingsSafe({ ...latestSettingsRef.current, onboardingDone: onboardingDoneRef.current });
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
        onSkipOnboarding={() => completeOnboarding(true)}
        curCase={curCase}
        policy={policy}
        onChangePolicy={(p) => { void handleChangePolicy(p); }}
        onApplyEvaluationConfig={(draft) => { void handleApplyEvaluationConfig(draft); }}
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
        onUpdateEvalSummary={(patch, silent) => {
          updateCurCase((p) => ({
            ...p,
            evalSummary: { ...p.evalSummary, ...patch },
          }), !silent);
          if (!silent) showToast('인과성 · 중증도 판정을 반영했습니다.');
        }}
        onToast={showToast}
        onOpenPhiPreview={() => setPhiPreviewOpen(true)}
      />

      {pendingPhiConfirm && (
        <PhiConfirmModal
          mode="confirm"
          actionLabel={pendingPhiConfirm.actionLabel}
          providerLabel={pendingPhiConfirm.providerLabel}
          text={pendingPhiConfirm.text}
          patientNames={pendingPhiConfirm.patientNames}
          onCancel={() => pendingPhiResolveRef.current?.({ proceed: false, extraMaskTerms: [] })}
          onConfirm={(extraMaskTerms) =>
            pendingPhiResolveRef.current?.({ proceed: true, extraMaskTerms })
          }
        />
      )}

      {!pendingPhiConfirm && phiPreviewOpen && (
        <PhiConfirmModal
          mode="preview"
          text={buildCasePhiPreviewText(curCase)}
          patientNames={collectPatientNames(curCase, '')}
          onCancel={() => setPhiPreviewOpen(false)}
        />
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
