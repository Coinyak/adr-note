import { reviewOpenQuestions } from '../workspace/reviewSnapshot';
import { useElapsedSeconds } from '../workspace/useElapsedSeconds';
import { EditQuestionsCard } from './EditQuestionsCard';
import type { EditQuestionOption } from '../types/adr';
import { clarificationQueue, normalizeClarificationQuestions, reconcileClarificationsForDocumentChange } from '../workspace/clarification';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AdrCase, DocFont, DocStyle, FixSuggestion, ReportConfig, StyleRuleScope, UiSettings, WorkflowStep, WritingNote, WritingSettings } from '../types/adr';
import { computeReviewHash, rebaseFixesForDetailEdit } from '../domain/adrUpdate';
import {
  suggestEndingRuleFromDiff,
  validateStyleOnlyRewrite,
  type OpinionStylePreviewResult,
  type StyleInvarianceCheck,
} from '../utils/opinionStyle';
import { getActiveEvaluationProfile } from '../utils/reportConfig';
import { extractDeterministicRuleSuggestions, type RuleSuggestionCandidate, type SuggestedRuleKind } from '../utils/ruleSuggestion';
import { updatePatientInfoValue } from '../utils/patientInfo';
import { calculateRubyLabelLayout, getRubyNaturalWidth, toRubyCssPixels } from '../utils/rubyLayout';
import type { WritingDraftResult } from '../utils/a4Writing';
import { DEFAULT_UI_SETTINGS, isDocumentAuraActivity } from '../utils/aiEffects';
import { A4AiAura } from './A4AiAura';
import { A4WritingNotes } from './A4WritingNotes';
import { A4WritingTools } from './A4WritingTools';
import { WrappedCellInput } from './a4/A4Inputs';
import { A4AdrTable } from './a4/A4AdrTable';
import { A4SuspectTable } from './a4/A4SuspectTable';
import { A4ConcomTable } from './a4/A4ConcomTable';

export const DOC_FONT_STACKS: Record<DocFont, { label: string; stack: string }> = {
  gothic: { label: '고딕', stack: "'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif" },
  nanum: { label: '나눔고딕', stack: "'NanumGothic', 'Nanum Gothic', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif" },
  myeongjo: { label: '명조', stack: "'AppleMyungjo', 'Nanum Myeongjo', 'NanumMyeongjo', 'Batang', serif" },
  mono: { label: '고정폭', stack: "'D2Coding', 'SF Mono', Menlo, Consolas, monospace" },
};

const EMPTY_WRITING_NOTES: WritingNote[] = [];

const OPINION_STYLE_SCOPE_DESCRIPTIONS: Record<StyleRuleScope, string> = {
  case: '앱을 열어 둔 동안 이 보고서에서만 규칙을 사용합니다.',
  profile: '이 평가 방식에 규칙을 저장하고, 이 방식을 사용할 때 적용합니다.',
  global: '평가 방식과 관계없이 사용합니다. 평가 방식 · 규칙에서 수정할 수 있습니다.',
};

interface A4WorkspaceProps {
  toolbarHost: HTMLElement | null;
  curCase: AdrCase;
  curStep: WorkflowStep;
  setStep: (s: WorkflowStep) => void;
  showRuby: boolean;
  setShowRuby: (v: boolean) => void;
  reportConfig: ReportConfig;
  patientTableRef: React.Ref<HTMLTableElement>;
  onOpenPatientInfoSets: (trigger: HTMLButtonElement) => void;
  docStyle: DocStyle;
  onChangeDocStyle: (next: DocStyle) => void;
  writingSettings: WritingSettings;
  onAddWritingNote: () => void;
  onSaveWritingSettings: (settings: WritingSettings) => void;
  onGenerateWritingDraft: (body: string, memo: string, signal: AbortSignal) => Promise<WritingDraftResult>;
  onApplyWritingDraft: (body: string, draft: string) => boolean;
  onUpdateCase: (updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  onRunEdit: () => void;
  onRunReview: () => void;
  onAnswerEditQuestion: (id: string, answer: string, option?: EditQuestionOption, source?: import('../types/adr').EditQuestionItem['answerSource'], quote?: string, selectedOptions?: string[]) => void;
  onRerunEditWithAnswers?: () => void;
  onApplyAnswer: (id: string) => boolean;
  reviewBusy?: boolean;
  editBusy?: boolean;
  litBusy?: boolean;
  onApplyFix?: (id: string) => void;
  onUndoFix?: (id: string) => void;
  onOpenReportConfig: () => void;
  reportScopedRules?: string[];
  opinionStyleBusy?: boolean;
  ruleSuggestBusy?: boolean;
  canUndoOpinionStyle?: boolean;
  onPreviewOpinionStyle?: (ruleText: string, baseOpinion: string) => Promise<OpinionStylePreviewResult>;
  onSuggestRulesFromDiff?: (
    beforeOpinion: string,
    afterOpinion: string,
  ) => Promise<{ candidates: RuleSuggestionCandidate[]; error?: string }>;
  onApplyOpinionStyle?: (params: {
    nextOpinion: string;
    prevOpinion: string;
    ruleText: string;
    scope: StyleRuleScope;
    ruleKind?: SuggestedRuleKind;
    check: StyleInvarianceCheck;
  }) => void;
  onUndoOpinionStyle?: () => void;
  onOpenKaers?: () => void;
  onOpenEvidence: () => void;
  onParsePatientInfo: () => void;
  onFetchLiveLiterature: () => void;
  onCopyText: (txt: string, msg: string) => void;
  /** 오른쪽 분석 패널에 같은 확인 질문이 보이면 본문 위 플로팅 카드를 낮게 줄인다. */
  /** 첨삭·리뷰·AI 작성이 진행 중일 때 A4 문서 위에 단계·시간·모델을 보여 준다. */
  workStatus?: {
    activity: 'answer' | 'draft' | 'edit' | 'review';
    startedAt?: number;
    message?: string;
    model?: string;
    effort?: string;
  };
  uiSettings?: UiSettings;
}

const WORK_STATUS_LABELS = {
  answer: 'AI 확인 질문 처리',
  draft: 'AI 초안 작성',
  edit: 'AI 첨삭',
  review: 'AI 리뷰',
} as const;

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}분 ${String(seconds).padStart(2, '0')}초` : `${seconds}초`;
}

function A4WorkStatus({
  status,
  auraActive,
}: {
  status: NonNullable<A4WorkspaceProps['workStatus']>;
  auraActive: boolean;
}) {
  const elapsed = useElapsedSeconds(status.startedAt);
  const effort = status.effort && status.effort !== 'auto' ? `추론 ${status.effort}` : '';
  return (
    <div className={`a4-work-status${auraActive ? ' is-aura-active' : ''}`} role="status" aria-live="polite">
      <span className="a4-work-dot" aria-hidden="true" />
      <strong>{WORK_STATUS_LABELS[status.activity]}</strong>
      <span className="a4-work-elapsed">{formatElapsed(elapsed)}</span>
      {(status.model || effort) && (
        <span className="a4-work-model">{[status.model?.trim(), effort].filter(Boolean).join(' · ')}</span>
      )}
      {status.message && <span className="a4-work-message">{status.message}</span>}
    </div>
  );
}

export const A4Workspace: React.FC<A4WorkspaceProps> = ({
  toolbarHost,
  curCase,
  curStep,
  setStep,
  showRuby,
  setShowRuby,
  reportConfig,
  patientTableRef,
  onOpenPatientInfoSets,
  docStyle,
  onChangeDocStyle,
  writingSettings,
  onAddWritingNote,
  onSaveWritingSettings,
  onGenerateWritingDraft,
  onApplyWritingDraft,
  onUpdateCase,
  onRunEdit,
  onRunReview,
  onAnswerEditQuestion,
  onRerunEditWithAnswers,
  onApplyAnswer,
  reviewBusy = false,
  editBusy = false,
  litBusy = false,
  onApplyFix,
  onUndoFix,
  onOpenReportConfig,
  reportScopedRules = [],
  opinionStyleBusy = false,
  ruleSuggestBusy = false,
  canUndoOpinionStyle = false,
  onPreviewOpinionStyle,
  onSuggestRulesFromDiff,
  onApplyOpinionStyle,
  onUndoOpinionStyle,
  onOpenKaers,
  onOpenEvidence,
  onParsePatientInfo,
  onFetchLiveLiterature,
  onCopyText,
  workStatus,
  uiSettings = DEFAULT_UI_SETTINGS,
}) => {
  const [addingPatientField, setAddingPatientField] = useState(false);
  const [patientFieldName, setPatientFieldName] = useState('');
  const [editingDetailRaw, setEditingDetailRaw] = useState(false);
  const [detailFocused, setDetailFocused] = useState(false);
  const opinionStyleId = useId();
  const [styleDrawerOpen, setStyleDrawerOpen] = useState(false);
  const [styleRuleText, setStyleRuleText] = useState('');
  const [styleScope, setStyleScope] = useState<StyleRuleScope>('case');
  const [ruleKind, setRuleKind] = useState<SuggestedRuleKind>('style');
  const [suggestedCandidates, setSuggestedCandidates] = useState<RuleSuggestionCandidate[]>([]);
  const [suggestNote, setSuggestNote] = useState('');
  const [stylePreview, setStylePreview] = useState<OpinionStylePreviewResult | null>(null);
  const [manualEditDiff, setManualEditDiff] = useState<{ before: string; after: string } | null>(null);
  const opinionFocusSnapshotRef = useRef<string>('');
  const [expandedAdrEval, setExpandedAdrEval] = useState<number | null>(null);
  const [zoom, setZoom] = useState(100);
  const paneRef = useRef<HTMLElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const composingRef = useRef(false);
  const titleRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const opinionRef = useRef<HTMLDivElement | null>(null);
  const rubyContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingCaretOffsetRef = useRef<number | null>(null);
  const editingDetailModeRef = useRef<'write' | 'proofread'>('write');

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      setZoom((current) => Math.max(70, Math.min(200, current + (event.deltaY > 0 ? -10 : 10))));
    };
    sheet.addEventListener('wheel', onWheel, { passive: false });
    return () => sheet.removeEventListener('wheel', onWheel);
  }, []);

  // 첨삭을 시작한 시점의 쓰기 본문은 originalDetail에 보존한다. 1단계로
  // 돌아오면 현재 첨삭본이 아니라 이 원문을 보여 주어 변경 전후를 비교한다.
  const displayedDetail = curStep === 1
    ? curCase.originalDetail ?? curCase.detail
    : curCase.detail;
  const writingNotes = curCase.writingNotes ?? EMPTY_WRITING_NOTES;
  const writingBodyVisible = curStep === 1 && reportConfig.sections.detail;

  const lastEmittedDetailRef = useRef<string | null>(null);

  useEffect(() => {
    if (titleRef.current && document.activeElement !== titleRef.current) {
      if (titleRef.current.textContent !== curCase.title) {
        titleRef.current.textContent = curCase.title;
      }
    }
  }, [curCase.id, curCase.title]);

  useEffect(() => {
    if (detailRef.current && !composingRef.current) {
      if (lastEmittedDetailRef.current === displayedDetail) {
        lastEmittedDetailRef.current = null;
        return;
      }
      const currentDomText = detailRef.current.innerText ?? detailRef.current.textContent ?? '';
      if (currentDomText !== displayedDetail) {
        detailRef.current.textContent = displayedDetail;
      }
    }
  }, [curCase.id, displayedDetail]);

  useEffect(() => {
    if (opinionRef.current && document.activeElement !== opinionRef.current) {
      if (opinionRef.current.textContent !== curCase.opinion) {
        opinionRef.current.textContent = curCase.opinion;
      }
    }
  }, [curCase.id, curCase.opinion]);

  const latestCaseTextRef = useRef({ title: curCase.title, detail: displayedDetail, opinion: curCase.opinion });
  useEffect(() => {
    latestCaseTextRef.current = { title: curCase.title, detail: displayedDetail, opinion: curCase.opinion };
  });
  useEffect(() => {
    const latest = latestCaseTextRef.current;
    composingRef.current = false;
    lastEmittedDetailRef.current = null;
    if (titleRef.current) titleRef.current.textContent = latest.title;
    if (detailRef.current) detailRef.current.textContent = latest.detail;
    if (opinionRef.current) opinionRef.current.textContent = latest.opinion;
    opinionFocusSnapshotRef.current = latest.opinion;
    setEditingDetailRaw(false);
    setAddingPatientField(false);
    setPatientFieldName('');
    setStyleDrawerOpen(false);
    setStyleRuleText('');
    setStylePreview(null);
    setManualEditDiff(null);
  }, [curCase.id]);

  // 등록번호는 값이 있으면 항목 설정과 무관하게 보여 준다. 제안값이 칸에 들어와야 하기 때문이다.
  const visibleMeta = curCase.meta
    .map((m, idx) => ({ ...m, idx }))
    .filter((m) => reportConfig.showRegNo || m.k !== '등록번호' || m.manual || m.v.trim() !== '');

  const pairEvals = curCase.evalSummary.pairEvals || [];
  const activeProfile = getActiveEvaluationProfile(
    reportConfig.evaluationProfiles,
    reportConfig.activeEvaluationProfileId,
  );
  const appliedProfileStyleRules = activeProfile
    ? (reportConfig.activeEvaluationStyleRules ?? activeProfile.styleRules ?? [])
    : [];
  const activeRuleCount =
    (reportConfig.customRules || []).filter((r) => r.enabled).length +
    reportScopedRules.length +
    appliedProfileStyleRules.length;
  const effectiveStyleScope: StyleRuleScope =
    ruleKind === 'criteria'
      ? styleScope === 'global' || !activeProfile
        ? 'global'
        : 'profile'
      : styleScope === 'profile' && !activeProfile
        ? 'case'
        : styleScope;
  // Keep a new document's writing layout even after text makes it non-empty.
  // Older documents created by the blank-document flow have the same ID prefix.
  const simpleWrite = curCase.simpleWrite ?? curCase.id.startsWith('blank_');
  const hasStructuredRows =
    curCase.adrRows.length > 0 || curCase.suspectRows.length > 0 || curCase.concomRows.length > 0;
  const compactDraft = !curCase.reviewedAt && !hasStructuredRows;
  const isPureWriteSheet = curStep === 1;
  const blankMode = isPureWriteSheet || (simpleWrite && curStep < 3 && compactDraft);
  const reviewStale = Boolean(
    curCase.reviewedHash && computeReviewHash(curCase) !== curCase.reviewedHash
  );
  const visibleFixes = curCase.fixes.filter((fx) => !fx.dictAdded);
  const fixEditOffset = (fx: FixSuggestion) => {
    const needle = fx.applied ? fx.appliedTo || fx.sugg : fx.orig;
    const currentOffset = needle ? displayedDetail.indexOf(needle) : -1;
    return currentOffset >= 0 ? currentOffset : fx.offset;
  };

  const focusDetailAtOffset = (offset: number) => {
    const editor = detailRef.current;
    if (!editor) return;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let remaining = Math.max(0, offset);
    let node = walker.nextNode();
    while (node) {
      const length = node.textContent?.length ?? 0;
      if (remaining <= length) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.collapse(true);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        return;
      }
      remaining -= length;
      node = walker.nextNode();
    }
  };

  useLayoutEffect(() => {
    if (!editingDetailRaw) return;
    const editor = detailRef.current;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    const caret = pendingCaretOffsetRef.current;
    pendingCaretOffsetRef.current = null;
    if (caret !== null) focusDetailAtOffset(caret);
  }, [editingDetailRaw]);

  const a4PointerStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const [priorityAnswerId, setPriorityAnswerId] = React.useState<string | null>(null);
  const [questionQueue, setQuestionQueue] = React.useState<{ caseId: string; ids: string[] }>({ caseId: '', ids: [] });
  const orderedQuestions = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
  const { ids: queueIds, active: activeQuestion, progress: questionProgress } = clarificationQueue(orderedQuestions, questionQueue.caseId === curCase.id ? questionQueue.ids : [], questionQueue.caseId === curCase.id ? priorityAnswerId : null);
  const hasNextQuestion = Boolean(activeQuestion && orderedQuestions.some(q => (q.status === 'open' || q.status === 'reopened') && q.id !== activeQuestion.id));
  const activeQuestionIndex = activeQuestion ? queueIds.indexOf(activeQuestion.id) : -1;
  const previousQuestion = activeQuestionIndex > 0 ? orderedQuestions.find(q => q.id === queueIds[activeQuestionIndex - 1]) : undefined;
  const canGoPrevious = Boolean(previousQuestion && (previousQuestion.status === 'answered' || previousQuestion.status === 'unknown' || previousQuestion.status === 'not_applicable'));
  const queueKey = JSON.stringify(queueIds);
  React.useEffect(() => {
    setQuestionQueue(previous => previous.caseId === curCase.id && JSON.stringify(previous.ids) === queueKey ? previous : { caseId: curCase.id, ids: JSON.parse(queueKey) as string[] });
  }, [curCase.id, queueKey]);
  const beginDetailEdit = (offset?: number) => {
    editingDetailModeRef.current = curStep === 1 ? 'write' : 'proofread';
    pendingCaretOffsetRef.current = typeof offset === 'number' ? offset : null;
    setEditingDetailRaw(true);
  };

  const commitDisplayedDetail = (text: string, pushUndo = false) => {
    const isWriteEdit = editingDetailModeRef.current === 'write';
    onUpdateCase((p) => {
      if (isWriteEdit && p.originalDetail !== undefined) {
        return {
          ...p,
          originalDetail: text,
          detail: text,
          customDetailEdited: true,
          fixes: [],
          editQuestionItems: reconcileClarificationsForDocumentChange(normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions), p.originalDetail ?? p.detail, text).questions,
          clarificationCoverage: undefined,
          clarificationEnding: undefined,
          pendingProposals: [],
                reviewedHash: undefined,
          aiCausalityNote: undefined,
        };
      }
      return {
        ...p,
        detail: text,
        customDetailEdited: true,
        fixes: rebaseFixesForDetailEdit(p.detail, text, p.fixes),
        editQuestionItems: reconcileClarificationsForDocumentChange(normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions), p.detail, text).questions,
        clarificationCoverage: undefined,
        clarificationEnding: undefined,
      };
    }, pushUndo);
  };
  const rubyMode = curStep >= 2 && showRuby && visibleFixes.length > 0 && !editingDetailRaw;

  useLayoutEffect(() => {
    if (!rubyMode) return;
    const container = rubyContainerRef.current;
    if (!container) return;

    const layoutRubyLabels = () => {
      const zoomScale = zoom / 100;
      const containerRect = container.getBoundingClientRect();
      if (containerRect.width <= 0) return;

      const issueEls = Array.from(container.querySelectorAll('.hl-issue')) as HTMLElement[];
      if (issueEls.length === 0) return;

      const items = issueEls
        .map((el) => {
          const baseEl = el.querySelector('.hl-base') as HTMLElement | null;
          const rtEl = el.querySelector('.hl-rt') as HTMLElement | null;
          if (!baseEl || !rtEl) return null;
          rtEl.style.left = '0px';
          rtEl.style.maxWidth = '';
          return { el, baseEl, rtEl };
        })
        .filter((x): x is { el: HTMLElement; baseEl: HTMLElement; rtEl: HTMLElement } => x !== null)
        .map((item) => ({
          ...item,
          baseRect: item.baseEl.getBoundingClientRect(),
          natWidth: getRubyNaturalWidth(
            item.rtEl.scrollWidth,
            item.rtEl.getBoundingClientRect().width,
            zoomScale,
          ),
        }));

      // Group labels by visual line, left to right
      const lines: Array<typeof items> = [];
      for (const item of items) {
        const itemTop = toRubyCssPixels(item.baseRect.top - containerRect.top, zoomScale);
        const line = lines.find((ln) => {
          const lineTop = toRubyCssPixels(ln[0].baseRect.top - containerRect.top, zoomScale);
          return Math.abs(lineTop - itemTop) < 12;
        });
        if (line) line.push(item);
        else lines.push([item]);
      }

      for (const line of lines) {
        line.sort((a, b) => a.baseRect.left - b.baseRect.left);
        let prevRightEdge = 4;

        for (let idx = 0; idx < line.length; idx += 1) {
          const cur = line[idx];
          const next = line[idx + 1];
          const layout = calculateRubyLabelLayout({
            containerRect,
            baseRect: cur.baseRect,
            nextBaseLeft: next?.baseRect.left,
            naturalWidth: cur.natWidth,
            zoom: zoomScale,
            previousRightEdge: prevRightEdge,
          });
          cur.rtEl.style.left = `${layout.left}px`;
          cur.rtEl.style.maxWidth = layout.maxWidth === null ? '' : `${layout.maxWidth}px`;
          prevRightEdge = layout.rightEdge;
        }
      }
    };

    layoutRubyLabels();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => layoutRubyLabels());
    ro.observe(container);
    return () => ro.disconnect();
  }, [rubyMode, curCase.detail, curCase.fixes, docStyle, zoom]);

  type RubySegment =
    | { kind: 'text'; text: string }
    | { kind: 'fix'; text: string; fix: FixSuggestion };

  const buildRubySegments = (detail: string, fixes: FixSuggestion[]): RubySegment[] => {
    const matched: Array<{ start: number; end: number; text: string; fix: FixSuggestion }> = [];
    const overlaps = (s: number, e: number) => matched.some((m) => s < m.end && e > m.start);
    const ordered = [...fixes].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    let cursor = 0;

    for (const fx of ordered) {
      const needle = fx.applied ? fx.appliedTo || fx.sugg : fx.orig;
      if (!needle) continue;
      let idx = -1;
      if (
        typeof fx.offset === 'number' &&
        fx.offset >= 0 &&
        detail.slice(fx.offset, fx.offset + needle.length) === needle &&
        !overlaps(fx.offset, fx.offset + needle.length)
      ) {
        idx = fx.offset;
      } else {
        let probe = detail.indexOf(needle, cursor);
        while (probe >= 0 && overlaps(probe, probe + needle.length)) {
          probe = detail.indexOf(needle, probe + 1);
        }
        if (probe < 0) {
          probe = detail.indexOf(needle);
          while (probe >= 0 && overlaps(probe, probe + needle.length)) {
            probe = detail.indexOf(needle, probe + 1);
          }
        }
        idx = probe;
      }
      if (idx >= 0) {
        matched.push({ start: idx, end: idx + needle.length, text: needle, fix: fx });
        cursor = Math.max(cursor, idx + needle.length);
      }
    }

    matched.sort((a, b) => a.start - b.start);
    const segments: RubySegment[] = [];
    let pos = 0;
    for (const m of matched) {
      if (m.start > pos) {
        segments.push({ kind: 'text', text: detail.slice(pos, m.start) });
      }
      segments.push({ kind: 'fix', text: m.text, fix: m.fix });
      pos = m.end;
    }
    if (pos < detail.length) {
      segments.push({ kind: 'text', text: detail.slice(pos) });
    }
    return segments;
  };

  const inlineFixCount = buildRubySegments(curCase.detail, visibleFixes)
    .filter((segment) => segment.kind === 'fix' && !segment.fix.applied).length;

  const auraActive = isDocumentAuraActivity(workStatus?.activity) && uiSettings.aiAuraStyle !== 'off';
  const sheetClasses = [
    'a4-sheet',
    auraActive ? 'is-ai-aura-active' : '',
    blankMode ? 'blank-mode' : '',
    isPureWriteSheet || (blankMode && !(curCase.writeShowMeta ?? (curCase.showMeta && curCase.meta.some((field) => field.manual)))) ? 'hide-meta' : '',
    isPureWriteSheet || (blankMode && !(curCase.writeShowOpinion ?? curCase.showOpinion)) ? 'hide-opinion' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const adjustZoom = (delta: number) => {
    setZoom((current) => Math.max(70, Math.min(200, current + delta)));
  };

  const addPatientField = () => {
    const name = patientFieldName.trim();
    if (!name) return;
    onUpdateCase((current) => ({
      ...current,
      meta: current.meta.some((field) => field.k === name)
        ? current.meta.map((field) => field.k === name ? { ...field, manual: true } : field)
        : [...current.meta, { k: name, v: '', manual: true }],
    }), true);
    setAddingPatientField(false);
    setPatientFieldName('');
  };

  return (
    <section ref={paneRef} className={`doc-pane${writingBodyVisible && writingNotes.length > 0 ? ' a4-with-writing-notes' : ''}`} id="docPane">
      {toolbarHost && createPortal(<>
      <div className="step-bar-card">
        <div className="step-pills">
          {([1, 2, 3] as WorkflowStep[]).map((st, i) => (
            <React.Fragment key={st}>
              {i > 0 && <span className="step-arrow">→</span>}
              <button
                type="button"
                className={`step-pill ${curStep === st ? 'active' : curStep > st ? 'done' : ''}`}
                onClick={() => {
                  if (st !== 3 || (curCase.evalSummary.who !== '미평가' && reviewOpenQuestions(normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions)).length === 0)) setStep(st);
                  if (st === 2 && curCase.detail.trim() && curCase.fixes.length === 0) {
                    onRunEdit();
                  } else if (st === 3 && (curCase.evalSummary.who === '미평가' || reviewOpenQuestions(normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions)).length > 0)) {
                    onRunReview();
                  }
                }}
              >
                {st === 1 ? '① 쓰기' : st === 2 ? '② 첨삭' : '③ 리뷰'}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div className="step-cta-group">
          {writingBodyVisible && (
            <button type="button" className="btn-ghost-sm" onClick={() => onAddWritingNote()}>+메모</button>
          )}
          {reviewStale && (
            <span className="review-stale-badge">리뷰 이후 변경됨</span>
          )}
          {curStep >= 2 && (
            <button
              type="button"
              className={`ruby-switch ${showRuby ? 'on' : ''}`}
              onClick={() => { setEditingDetailRaw(false); setShowRuby(!showRuby); }}
            >
              <span className="sw-track"><span className="sw-knob" /></span>
              <span>글 위 제안 {inlineFixCount}건</span>
            </button>
          )}
          {curStep === 2 && (
            <button type="button" className="btn-ghost-sm" disabled={editBusy} onClick={onRunEdit}>
              {editBusy ? '첨삭 중…' : '다시 첨삭'}
            </button>
          )}
          {curStep === 3 && onOpenKaers && (
            <button type="button" className="btn-kaers-crimson" onClick={onOpenKaers}>
              KAERS 8탭 도우미
            </button>
          )}
          <button
            type="button"
            className="btn-primary-sm"
            disabled={(curStep === 3 && reviewBusy) || (curStep === 2 && editBusy)}
            onClick={() => {
              if (curStep === 1) {
                setStep(2);
                if (curCase.detail.trim() && curCase.fixes.length === 0) onRunEdit();
              } else if (curStep === 2) {
                onRunReview();
              } else {
                onRunReview();
              }
            }}
          >
            {curStep === 1
              ? '첨삭으로 →'
              : curStep === 2
                ? '리뷰로 →'
                : reviewBusy
                  ? '리뷰 중…'
                  : '다시 리뷰'}
          </button>
        </div>
      </div>

      <div className="doc-toolbar" role="toolbar" aria-label="문서 서식">
        <select
          aria-label="글꼴"
          className="tb-select"
          value={docStyle.font}
          onChange={(e) => onChangeDocStyle({ ...docStyle, font: e.target.value as DocFont })}
        >
          {(Object.keys(DOC_FONT_STACKS) as DocFont[]).map((f) => (
            <option key={f} value={f}>{DOC_FONT_STACKS[f].label}</option>
          ))}
        </select>
        <span className="tb-sep" />
        <button
          type="button"
          className="tb-btn"
          aria-label="글자 작게"
          onClick={() => onChangeDocStyle({ ...docStyle, size: Math.max(11, docStyle.size - 0.5) })}
        >
          가<sub>−</sub>
        </button>
        <span className="tb-value">{docStyle.size}</span>
        <button
          type="button"
          className="tb-btn"
          aria-label="글자 크게"
          onClick={() => onChangeDocStyle({ ...docStyle, size: Math.min(18, docStyle.size + 0.5) })}
        >
          가<sup>+</sup>
        </button>
        <span className="tb-sep" />
        <select
          aria-label="줄 간격"
          className="tb-select"
          value={String(docStyle.lineHeight)}
          onChange={(e) => onChangeDocStyle({ ...docStyle, lineHeight: Number(e.target.value) })}
        >
          {[1.5, 1.7, 1.85, 2.1].map((lh) => (
            <option key={lh} value={String(lh)}>줄 간격 {lh}</option>
          ))}
        </select>
        <span className="tb-sep" />
        <button
          type="button"
          className={`tb-btn ${docStyle.align === 'left' ? 'active' : ''}`}
          aria-label="왼쪽 정렬"
          onClick={() => onChangeDocStyle({ ...docStyle, align: 'left' })}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="15" y2="12" /><line x1="3" y1="18" x2="18" y2="18" /></svg>
        </button>
        <button
          type="button"
          className={`tb-btn ${docStyle.align === 'justify' ? 'active' : ''}`}
          aria-label="양쪽 정렬"
          onClick={() => onChangeDocStyle({ ...docStyle, align: 'justify' })}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
        </button>
        <span className="tb-sep" />
        <button
          type="button"
          className="tb-btn"
          aria-label="문서 축소"
          title="문서 축소 (Ctrl+휠)"
          disabled={zoom === 70}
          onClick={() => adjustZoom(-10)}
        >
          −
        </button>
        <button
          type="button"
          className="tb-btn tb-zoom-value"
          aria-label={`현재 배율 ${zoom}%`}
          title="100%로 초기화"
          onClick={() => setZoom(100)}
        >
          {zoom}%
        </button>
        <button
          type="button"
          className="tb-btn"
          aria-label="문서 확대"
          title="문서 확대 (Ctrl+휠)"
          disabled={zoom === 200}
          onClick={() => adjustZoom(10)}
        >
          +
        </button>
      </div>

      </>, toolbarHost)}
      <A4AiAura
        active={auraActive}
        activity={workStatus?.activity}
        style={uiSettings.aiAuraStyle}
        intensity={uiSettings.aiAuraIntensity}
        paneRef={paneRef}
        sheetRef={sheetRef}
      />
      <div className="a4-clarification-dock">
      {curStep >= 2 && activeQuestion && <EditQuestionsCard
        dock
        collapsible
        forceCollapsed={editingDetailRaw || detailFocused}
        evidence={curCase.evidence}
        showChoicesOnAnswer
        progress={questionProgress}
        onNext={hasNextQuestion ? () => setPriorityAnswerId(null) : undefined}
        onPrevious={canGoPrevious && previousQuestion ? () => setPriorityAnswerId(previousQuestion.id) : undefined}
        onComplete={!hasNextQuestion ? () => setPriorityAnswerId(null) : undefined}
        onSubmitAnswers={
          !hasNextQuestion && curStep === 2 && onRerunEditWithAnswers
            ? () => { setPriorityAnswerId(null); onRerunEditWithAnswers(); }
            : !hasNextQuestion && curStep === 3
              ? () => { setPriorityAnswerId(null); onRunReview(); }
              : undefined
        }
        submitLabel={
          curStep === 3
            ? (reviewBusy ? '다시 리뷰 중…' : '답변 제출 · 다시 리뷰')
            : (editBusy ? '다시 첨삭 중…' : '답변 제출 · 다시 첨삭')
        }
        submitBusy={curStep === 3 ? reviewBusy : editBusy}
        items={[activeQuestion]}
        editBusy={editBusy}
        onAnswerEditQuestion={(id, answer, option, source, quote, selectedOptions) => { setPriorityAnswerId(id); onAnswerEditQuestion(id, answer, option, source, quote, selectedOptions); }}
        onApplyAnswer={id => { const applied = onApplyAnswer(id); if (applied) setPriorityAnswerId(null); return applied; }}
      />}
      </div>
      <article
        ref={sheetRef}
        className={sheetClasses}
        id="a4Sheet"
        style={
          {
            '--doc-font': DOC_FONT_STACKS[docStyle.font].stack,
            '--doc-size': `${docStyle.size}px`,
            '--doc-lh': String(docStyle.lineHeight),
            '--doc-align': docStyle.align,
            '--doc-zoom': String(zoom / 100),
          } as React.CSSProperties
        }
        data-zoom={zoom}
      >
        {workStatus && <A4WorkStatus status={workStatus} auraActive={auraActive} />}
        {!isPureWriteSheet && (
          <div className="blank-helper-bar">
            {reportConfig.sections.patient && (
              <button type="button" className="btn-xs" onClick={(event) => onOpenPatientInfoSets(event.currentTarget)}>+ 환자 정보</button>
            )}
            <button type="button" className="btn-xs" onClick={() => onUpdateCase((p) => ({ ...p, showOpinion: !(p.writeShowOpinion ?? p.showOpinion), writeShowOpinion: !(p.writeShowOpinion ?? p.showOpinion) }))}>+ 검토의견</button>
          </div>
        )}

        {writingBodyVisible && (
          <A4WritingTools
            key={curCase.id}
            body={displayedDetail}
            rawEmr={curCase.rawEmr}
            settings={writingSettings}
            onSave={onSaveWritingSettings}
            onGenerate={onGenerateWritingDraft}
            onApply={onApplyWritingDraft}
          />
        )}

        <div className="a4-doc-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              ref={titleRef}
              className="a4-doc-title"
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="제목"
              onBlur={(e) => {
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                if (txt !== curCase.title) onUpdateCase((p) => ({ ...p, title: txt }));
              }}
            />
          </div>
          <div className="a4-doc-date">{curCase.dateSort}</div>
        </div>

        {reportConfig.sections.patient && (
          <section className="a4-sec" data-asec="patient" aria-label="환자 정보">
            <div className="a4-sec-head patient-info-head">
              <div className="a4-sec-title">1. 환자 정보</div>
              <div className="a4-sec-tools">
                <button type="button" className="btn-xs" onClick={(event) => onOpenPatientInfoSets(event.currentTarget)}>세트 선택</button>
                <button type="button" className="btn-xs" onClick={() => setAddingPatientField(!addingPatientField)}>+ 항목 추가</button>
                <button type="button" className="btn-xs" onClick={onParsePatientInfo}>자동 추출</button>
                {blankMode && !isPureWriteSheet && (
                  <button type="button" className="btn-xs" onClick={() => onUpdateCase((current) => ({ ...current, showMeta: false, writeShowMeta: false }))}>표 숨기기</button>
                )}
              </div>
            </div>
            {addingPatientField && (
              <form className="patient-field-form" onSubmit={(event) => { event.preventDefault(); addPatientField(); }}>
                <input className="field-inp" aria-label="새 환자 정보 항목명" placeholder="항목 이름" value={patientFieldName} onChange={(event) => setPatientFieldName(event.target.value)} autoFocus />
                <button type="submit" className="btn-xs primary" disabled={!patientFieldName.trim()}>추가</button>
              </form>
            )}
            {visibleMeta.length > 0 ? (
              <div className="tbl-scroll">
                <table className="a4-tight-tbl patient-info-table" aria-label="환자 정보 표" ref={patientTableRef}>
                  <tbody>
                    {visibleMeta.map((field) => (
                      <tr key={`${field.k}-${field.idx}`}>
                        <th scope="row">{field.k}</th>
                        <td>
                          <div className="patient-value">
                            <WrappedCellInput
                              className="cell-inp"
                              value={field.v}
                              aria-label={field.k}
                              placeholder="값 입력"
                              onChange={(event) => {
                                const value = event.target.value;
                                onUpdateCase((current) => updatePatientInfoValue(current, field.idx, value));
                              }}
                            />
                            <button
                              type="button"
                              className="tbl-del-btn"
                              aria-label={`${field.k} 항목 삭제`}
                              onClick={() => onUpdateCase((current) => ({
                                ...current,
                                meta: current.meta.filter((_, index) => index !== field.idx),
                              }), true)}
                            >×</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="patient-set-note">세트를 선택하거나 항목을 추가하세요.</p>}
          </section>
        )}

        {/* 2. 이상반응 */}
        {reportConfig.sections.adr && (
          <A4AdrTable curCase={curCase} onUpdateCase={onUpdateCase} pairEvals={pairEvals || []} expandedAdrEval={expandedAdrEval} setExpandedAdrEval={setExpandedAdrEval} />
        )}

        {/* 3. 상세내용 */}
        {reportConfig.sections.detail && (
          <div className="a4-sec" data-asec="detail">
            <div className="a4-sec-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <div className="a4-sec-title">3. 상세내용</div>
                {curCase.originalDetail !== undefined && (
                  <span className={`detail-version-badge ${curStep === 1 ? 'original' : 'current'}`}>
                    {curStep === 1 ? '쓰기 원문' : '현재 첨삭본'}
                  </span>
                )}
              </div>
              <div className="a4-sec-tools">
                {curStep >= 2 && visibleFixes.length > 0 && (
                  <button
                    type="button"
                    className={`btn-xs ${editingDetailRaw ? 'active' : ''}`}
                    onClick={() => editingDetailRaw ? setEditingDetailRaw(false) : beginDetailEdit()}
                  >
                    {editingDetailRaw ? '제안 보기' : '본문 수정'}
                  </button>
                )}
                <button type="button" className="ico-btn" onClick={() => onCopyText(displayedDetail, '상세내용을 복사했습니다.')} title="상세내용 복사">
                  <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                </button>
              </div>
            </div>
            <div
              ref={detailRef}
              className={`a4-editor${curStep >= 2 && visibleFixes.length > 0 ? ' ruby-active' : ''}`}
              style={rubyMode ? { display: 'none' } : undefined}
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="경과를 입력하거나 AI 도우미에 EMR을 붙여넣으세요."
              aria-label={curStep === 1 ? '쓰기 원문' : '상세내용'}
              data-a4-writing-body={curStep === 1 ? true : undefined}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                lastEmittedDetailRef.current = txt;
                commitDisplayedDetail(txt);
              }}
              onInput={(e) => {
                if (composingRef.current) return;
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                lastEmittedDetailRef.current = txt;
                commitDisplayedDetail(txt);
              }}
              onFocus={() => {
                editingDetailModeRef.current = curStep === 1 ? 'write' : 'proofread';
                setDetailFocused(true);
              }}
              onBlur={(e) => {
                composingRef.current = false;
                lastEmittedDetailRef.current = null;
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                if (txt !== displayedDetail) commitDisplayedDetail(txt, true);
                setDetailFocused(false);
                setEditingDetailRaw(false);
              }}
            />
            {rubyMode && (
              <div
                ref={rubyContainerRef}
                className="a4-editor ruby-active"
                data-testid="ruby-inline-editor"
                style={{ whiteSpace: 'pre-wrap' }}
                onMouseDown={(e) => {
                  a4PointerStartRef.current = { x: e.clientX, y: e.clientY };
                }}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('.hl-issue')) return;
                  const start = a4PointerStartRef.current;
                  a4PointerStartRef.current = null;
                  // 드래그로 글자를 선택한 경우에는 편집 모드로 전환하지 않는다.
                  if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
                  const selection = window.getSelection();
                  if (selection && !selection.isCollapsed && selection.toString().trim()) return;
                  beginDetailEdit();
                }}
                title="본문을 누르면 바로 수정할 수 있습니다"
              >
                {buildRubySegments(displayedDetail, visibleFixes).map((seg, idx) => {
                  if (seg.kind === 'text') {
                    return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
                  }
                  const fx = seg.fix;
                  if (fx.applied) {
                    return (
                      <span
                        key={fx.id}
                        className="hl-issue applied"
                        title="반영됨 — 위 ↶ 아이콘을 누르면 되돌립니다"
                      >
                        <span
                          className="hl-rt"
                          role="button"
                          aria-label={`${fx.orig} 되돌리기`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onUndoFix?.(fx.id);
                          }}
                        >
                          ↶
                        </span>
                        <span className="hl-base" title="클릭해서 직접 수정" onClick={(e) => { e.stopPropagation(); beginDetailEdit(fixEditOffset(fx)); }}>{seg.text}</span>
                      </span>
                    );
                  }
                  return (
                    <span
                      key={fx.id}
                      className={`hl-issue ${fx.type}`}
                      title={`${fx.sugg}${fx.desc ? ` — ${fx.desc}` : ''}`}
                    >
                      <span
                        className="hl-rt"
                        role="button"
                        tabIndex={0}
                        aria-label={`${fx.sugg} 적용`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onApplyFix?.(fx.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          e.stopPropagation();
                          onApplyFix?.(fx.id);
                        }}
                      >
                        {fx.sugg}
                      </span>
                      <span
                        className="hl-base"
                        title="클릭해서 직접 수정"
                        onClick={(e) => {
                          e.stopPropagation();
                          beginDetailEdit(fixEditOffset(fx));
                        }}
                      >
                        {seg.text}
                      </span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 4. 검토의견 */}
        {reportConfig.sections.opinion && (
          <div className="a4-sec a4-sec-opinion" data-asec="opinion">
            <div className="a4-sec-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <div className="a4-sec-title">4. 검토의견</div>
                {activeRuleCount > 0 && (
                  <button type="button" className="rule-badge-pill" onClick={onOpenReportConfig}>
                    규칙 {activeRuleCount}
                  </button>
                )}
              </div>
              <div className="a4-sec-tools">
                {onPreviewOpinionStyle && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      setRuleKind('style');
                      setSuggestedCandidates([]);
                      setSuggestNote('');
                      setStylePreview(null);
                      setStyleDrawerOpen((prev) => !prev);
                    }}
                  >
                    문장 다듬기
                  </button>
                )}
                <button type="button" className="btn-xs" onClick={onOpenReportConfig}>평가 방식 · 규칙</button>
                <button type="button" className="ico-btn" onClick={() => onCopyText(curCase.opinion, '검토의견을 복사했습니다.')} title="검토의견 복사">
                  <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                </button>
              </div>
            </div>
            {manualEditDiff && !styleDrawerOpen && onApplyOpinionStyle && (
              <div className="opinion-style-bar">
                <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                  고친 검토의견 표현을 규칙으로 남길 수 있습니다.
                </span>
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={() => {
                    const detCandidates = extractDeterministicRuleSuggestions(
                      manualEditDiff.before,
                      manualEditDiff.after,
                    );
                    const first = detCandidates[0];
                    const initialRule =
                      first?.rule || suggestEndingRuleFromDiff(manualEditDiff.before, manualEditDiff.after);
                    const initialKind: SuggestedRuleKind = first?.kind ?? 'style';
                    const check = validateStyleOnlyRewrite({
                      beforeCase: curCase,
                      beforeOpinion: manualEditDiff.before,
                      afterOpinion: manualEditDiff.after,
                      ruleText: initialRule,
                    });
                    setRuleKind(initialKind);
                    setSuggestedCandidates(detCandidates);
                    setSuggestNote('');
                    if (initialKind === 'criteria' && activeProfile) {
                      setStyleScope('profile');
                    }
                    setStyleRuleText(initialRule);
                    setStylePreview({
                      ok: true,
                      beforeOpinion: manualEditDiff.before,
                      afterOpinion: manualEditDiff.after,
                      source: 'manual',
                      check,
                    });
                    setStyleDrawerOpen(true);
                  }}
                >
                  이 표현을 규칙으로 저장
                </button>
              </div>
            )}
            {canUndoOpinionStyle && onUndoOpinionStyle && (
              <div className="opinion-style-bar">
                <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                  방금 적용한 표현과 규칙을 한 번에 되돌릴 수 있습니다.
                </span>
                <button type="button" className="btn-xs" onClick={onUndoOpinionStyle}>
                  되돌리기
                </button>
              </div>
            )}
            {styleDrawerOpen && (
              <section className="opinion-style-panel" aria-labelledby={`${opinionStyleId}-heading`}>
                <h4 className="opinion-style-heading" id={`${opinionStyleId}-heading`}>문장 미리보기 · 규칙 저장</h4>
                <p className="opinion-style-note">
                  {ruleKind === 'criteria'
                    ? '저장한 질문은 다음 리뷰에서 사용합니다.'
                    : '검토의견의 문체, 어미, 분량을 조정합니다.'}
                </p>
                {suggestedCandidates.length > 0 && (
                  <div className="rule-candidate-list" aria-label="추천 규칙 후보">
                    {suggestedCandidates.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        className={`rule-candidate-chip${styleRuleText.trim() === cand.rule && ruleKind === cand.kind ? ' active' : ''}`}
                        title={cand.rationale}
                        onClick={() => {
                          setRuleKind(cand.kind);
                          setStyleRuleText(cand.rule);
                          if (cand.kind === 'criteria' && activeProfile) {
                            setStyleScope('profile');
                          }
                          if (stylePreview?.source === 'manual') {
                            setStylePreview({
                              ...stylePreview,
                              check: validateStyleOnlyRewrite({
                                beforeCase: curCase,
                                beforeOpinion: stylePreview.beforeOpinion,
                                afterOpinion: stylePreview.afterOpinion,
                                ruleText: cand.rule,
                              }),
                            });
                          }
                        }}
                      >
                        <span className={`rule-kind-tag ${cand.kind}`}>
                          {cand.kind === 'criteria' ? '평가 질문' : '표현'}
                        </span>
                        <span>{cand.rule}</span>
                      </button>
                    ))}
                  </div>
                )}
                {suggestNote && (
                  <p className="opinion-style-note" style={{ color: 'var(--danger)' }}>
                    {suggestNote}
                  </p>
                )}
                <div className="opinion-style-row">
                  <input
                    type="text"
                    className="field-inp"
                    aria-label={ruleKind === 'criteria' ? '평가 확인 질문 내용' : '표현 규칙 내용'}
                    placeholder={
                      ruleKind === 'criteria'
                        ? '예: 동시 중단 약물이 있으면 구분 가능 여부를 설명에 포함합니다.'
                        : "예: 검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다."
                    }
                    value={styleRuleText}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setStyleRuleText(nextVal);
                      if (stylePreview?.source === 'manual') {
                        setStylePreview({
                          ...stylePreview,
                          check: validateStyleOnlyRewrite({
                            beforeCase: curCase,
                            beforeOpinion: stylePreview.beforeOpinion,
                            afterOpinion: stylePreview.afterOpinion,
                            ruleText: nextVal,
                          }),
                        });
                      } else if (stylePreview) {
                        setStylePreview(null);
                      }
                    }}
                  />
                </div>
                <div className="opinion-style-scopes" role="radiogroup" aria-label="규칙 종류">
                  {(
                    [
                      ['style', '표현 규칙'],
                      ['criteria', '평가 확인 질문'],
                    ] as const
                  ).map(([val, label]) => (
                    <label key={val} className="opinion-style-scope-opt">
                      <input
                        type="radio"
                        name={`opinionRuleKind_${curCase.id}`}
                        value={val}
                        checked={ruleKind === val}
                        onChange={() => {
                          setRuleKind(val);
                          if (val === 'criteria' && styleScope === 'case') {
                            setStyleScope(activeProfile ? 'profile' : 'global');
                          }
                        }}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <fieldset className="opinion-style-storage" aria-describedby={`${opinionStyleId}-scope-help`}>
                  <legend>저장 범위</legend>
                  <div className="opinion-style-scopes">
                    {(
                      [
                        ['case', '이 보고서', ruleKind === 'criteria', '평가 확인 질문은 평가 방식이나 공통 작성 규칙에 저장할 수 있습니다.'],
                        ['profile', '현재 평가 방식', !activeProfile, '사용자 정의 평가 방식을 선택하면 이 범위에 저장할 수 있습니다.'],
                        ['global', '공통 작성 규칙', false, ''],
                      ] as const
                    ).map(([val, label, disabled, disabledReason]) => (
                      <label
                        key={val}
                        className={`opinion-style-scope-opt${disabled ? ' disabled' : ''}`}
                        title={disabled ? disabledReason : undefined}
                      >
                        <input
                          type="radio"
                          name={`opinionStyleScope_${curCase.id}`}
                          value={val}
                          checked={effectiveStyleScope === val}
                          disabled={disabled}
                          onChange={() => setStyleScope(val)}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                  <p className="opinion-style-note" id={`${opinionStyleId}-scope-help`}>
                    {OPINION_STYLE_SCOPE_DESCRIPTIONS[effectiveStyleScope]}
                  </p>
                </fieldset>
                <div className="opinion-style-actions">
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={opinionStyleBusy || ruleSuggestBusy || !styleRuleText.trim() || !curCase.opinion.trim() || !onPreviewOpinionStyle}
                    onClick={async () => {
                      if (!onPreviewOpinionStyle) return;
                      const baseText =
                        stylePreview?.source === 'manual' && manualEditDiff
                          ? manualEditDiff.before
                          : curCase.opinion;
                      const preview = await onPreviewOpinionStyle(styleRuleText, baseText);
                      setStylePreview(preview);
                    }}
                  >
                    {opinionStyleBusy ? '미리보기 생성 중…' : '미리보기'}
                  </button>
                  {manualEditDiff && onSuggestRulesFromDiff && (
                    <button
                      type="button"
                      className="btn-xs"
                      disabled={opinionStyleBusy || ruleSuggestBusy}
                      onClick={async () => {
                        setSuggestNote('');
                        const res = await onSuggestRulesFromDiff(
                          manualEditDiff.before,
                          manualEditDiff.after,
                        );
                        if (res.error) setSuggestNote(res.error);
                        if (res.candidates.length > 0) {
                          const det = extractDeterministicRuleSuggestions(
                            manualEditDiff.before,
                            manualEditDiff.after,
                          );
                          const merged = [...res.candidates, ...det];
                          const seen = new Set<string>();
                          const deduped = merged.filter((item) => {
                            const key = `${item.kind}::${item.rule.toLowerCase()}`;
                            if (seen.has(key)) return false;
                            seen.add(key);
                            return true;
                          });
                          setSuggestedCandidates(deduped);
                          const preferred = res.candidates[0];
                          setRuleKind(preferred.kind);
                          setStyleRuleText(preferred.rule);
                          if (preferred.kind === 'criteria' && activeProfile) {
                            setStyleScope('profile');
                          }
                        }
                      }}
                    >
                      {ruleSuggestBusy ? '후보 추출 중…' : 'AI로 규칙 후보 제안'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-xs primary"
                    disabled={
                      opinionStyleBusy ||
                      ruleSuggestBusy ||
                      !stylePreview ||
                      !stylePreview.check.ok ||
                      !onApplyOpinionStyle
                    }
                    onClick={() => {
                      if (!stylePreview || !onApplyOpinionStyle) return;
                      onApplyOpinionStyle({
                        nextOpinion: stylePreview.afterOpinion,
                        prevOpinion: stylePreview.beforeOpinion,
                        ruleText: styleRuleText,
                        scope: effectiveStyleScope,
                        ruleKind,
                        check: stylePreview.check,
                      });
                      setStyleDrawerOpen(false);
                      setStylePreview(null);
                      setManualEditDiff(null);
                      setSuggestedCandidates([]);
                      setSuggestNote('');
                      setRuleKind('style');
                    }}
                  >
                    {styleRuleText.trim() ? '문장 적용 및 규칙 저장' : '문장 적용'}
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      setStyleDrawerOpen(false);
                      setStylePreview(null);
                      setSuggestedCandidates([]);
                      setSuggestNote('');
                      setRuleKind('style');
                    }}
                  >
                    닫기
                  </button>
                </div>
                {!stylePreview && (
                  <p className="opinion-style-note">
                    [미리보기]를 먼저 눌러 변경 후 문장을 확인해야 [문장 적용 및 규칙 저장]이 활성화됩니다.
                  </p>
                )}
                {stylePreview && !stylePreview.check.ok && (
                  <p className="opinion-style-note" style={{ color: 'var(--red)' }}>
                    {stylePreview.check.violations?.[0] || '변경 후 문장이 안전성 검사를 통과하지 못해 적용할 수 없습니다.'}
                  </p>
                )}
                {stylePreview && (
                  <div className="opinion-style-diff">
                    <div className="opinion-style-diff-col">
                      <div className="opinion-style-diff-head">
                        <strong>변경 전</strong>
                        <span>
                          {stylePreview.check.metrics.beforeSentences}문장 · {stylePreview.check.metrics.beforeChars}자
                        </span>
                      </div>
                      <p>{stylePreview.beforeOpinion}</p>
                    </div>
                    <div className="opinion-style-diff-col">
                      <div className="opinion-style-diff-head">
                        <strong>변경 후</strong>
                        <span>
                          {stylePreview.check.metrics.afterSentences}문장 · {stylePreview.check.metrics.afterChars}자
                        </span>
                      </div>
                      <p>{stylePreview.afterOpinion}</p>
                    </div>
                    <div
                      role="status"
                      className={`opinion-style-status ${stylePreview.check.ok ? 'ok' : 'err'}`}
                    >
                      {stylePreview.check.ok ? (
                        <>
                          사실·약물별 등급·불확실성 유지 확인됨
                          {stylePreview.check.warnings.length > 0 && (
                            <span> ({stylePreview.check.warnings.join(' · ')})</span>
                          )}
                          {stylePreview.error && <span> · {stylePreview.error}</span>}
                        </>
                      ) : (
                        <>적용 차단: {stylePreview.check.violations.join(' / ')}</>
                      )}
                    </div>
                  </div>
                )}
              </section>
            )}
            <div
              ref={opinionRef}
              data-testid="opinion-editor"
              className="a4-editor opinion-box"
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="리뷰를 실행하면 채워집니다."
              onFocus={(e) => {
                opinionFocusSnapshotRef.current =
                  e.currentTarget.innerText ?? e.currentTarget.textContent ?? curCase.opinion;
              }}
              onBlur={(e) => {
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                if (txt !== curCase.opinion) {
                  const beforeText = opinionFocusSnapshotRef.current || curCase.opinion;
                  onUpdateCase((p) => ({ ...p, opinion: txt, customOpinionEdited: true }), true);
                  if (beforeText.trim() && txt.trim()) {
                    setManualEditDiff({ before: beforeText, after: txt });
                  }
                }
              }}
            />
          </div>
        )}

        {/* 5. 의심의약품 */}
        {reportConfig.sections.suspect && (
          <A4SuspectTable curCase={curCase} onUpdateCase={onUpdateCase} />
        )}

        {reportConfig.sections.concom && (
          <A4ConcomTable curCase={curCase} onUpdateCase={onUpdateCase} />
        )}

        {/* 7. 참고 문헌 */}
        {reportConfig.sections.refs && (
          <div className="a4-sec a4-sec-kaers" data-asec="refs">
            <div className="a4-sec-head">
              <div className="a4-sec-title">7. 참고 문헌</div>
              <div className="a4-sec-tools">
                <button type="button" className="btn-xs" disabled={litBusy} onClick={onFetchLiveLiterature}>
                  {litBusy ? '조회 중…' : '문헌 조회'}
                </button>
                <button type="button" className="btn-xs" onClick={onOpenEvidence}>근거표</button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl">
                <thead>
                  <tr>
                    <th style={{ width: '23%' }}>성분</th>
                    <th style={{ width: '19%' }}>출처</th>
                    <th>근거</th>
                  </tr>
                </thead>
                <tbody>
                  {curCase.evidence.length === 0 && (
                    <tr><td colSpan={3} style={{ color: 'var(--ink-muted)', textAlign: 'center' }}>없음</td></tr>
                  )}
                  {curCase.evidence.map((r, i) => (
                    <tr key={i}>
                      <td><b>{r.drug}</b><br /><span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{r.role}</span></td>
                      <td>
                        <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700 }}>{r.sourceLabel}</a>
                        <br /><span style={{ fontSize: 10, color: 'var(--green)' }}>{r.status}</span>
                      </td>
                      <td style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{r.quote}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </article>
      {writingBodyVisible && (
        <A4WritingNotes
          key={curCase.id}
          body={displayedDetail}
          editorRef={detailRef}
          notes={writingNotes}
          onChange={(id, text) => onUpdateCase((current) => ({
            ...current,
            writingNotes: current.writingNotes?.map((note) => note.id === id ? { ...note, text } : note),
          }))}
          onRemove={(id) => onUpdateCase((current) => ({
            ...current,
            writingNotes: current.writingNotes?.filter((note) => note.id !== id),
          }), true)}
        />
      )}

    </section>
  );
};
