import { useEffect, useRef, useState } from 'react';
import type {
  AdrCase,
  ChatAppliedChangeContext,
  ChatSelectionContext,
  ChatStructuredContext,
  WorkflowStep,
} from '../types/adr';
import { computeReviewHash } from '../domain/adrUpdate';
import { captureSelectionOffsets, captureWritingAnchor } from '../utils/writingNotes';
import { visibleChatAppliedChange } from './ai/chatContext';

export interface SelectionQuote {
  text: string;
  left: number;
  top: number;
  caseId: string;
  noteAnchor: ReturnType<typeof captureWritingAnchor>;
  source?: 'detail';
  start?: number;
  end?: number;
}

/** Owns selection quotes and the structured context sent with the next chat request. */
export function useSelectionQuote(args: {
  curCase: AdrCase;
  curStep: WorkflowStep;
  activeThreadId: string;
  curCaseIdRef: { current: string };
  lastAppliedChange: ChatAppliedChangeContext | null;
}) {
  const [selectionQuote, setSelectionQuote] = useState<SelectionQuote | null>(null);
  const [pendingSelectionContext, setPendingSelectionContext] = useState<ChatSelectionContext | null>(null);
  const structuredChatContextRef = useRef<ChatStructuredContext>({ mentionedDrugs: [], mentionedConditions: [] });

  useEffect(() => {
    const syncSelectionQuote = () => {
      const sel = window.getSelection();
      const txt = sel ? sel.toString().trim() : '';
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const writingEditor = document.querySelector<HTMLElement>('[data-a4-writing-body]');
      const noteAnchor = writingEditor && range ? captureWritingAnchor(writingEditor, range) : null;
      const detailEditor = range?.commonAncestorContainer.parentElement?.closest<HTMLElement>('[data-asec="detail"] .a4-editor');
      const selectionOffsets = detailEditor && range ? captureSelectionOffsets(detailEditor, range) : null;
      if (range && (txt.length >= 2 || noteAnchor)) {
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          setSelectionQuote(null);
          return;
        }
        const actionWidth = noteAnchor && txt.length >= 2 ? 210 : 110;
        setSelectionQuote({
          text: txt,
          left: Math.max(16, Math.min(window.innerWidth - actionWidth - 16, rect.left + rect.width / 2 - actionWidth / 2)),
          top: Math.max(54, rect.top - 36),
          caseId: args.curCaseIdRef.current,
          noteAnchor,
          ...(detailEditor && selectionOffsets
            ? { source: 'detail' as const, start: selectionOffsets.start, end: selectionOffsets.end }
            : {}),
        });
      } else {
        setSelectionQuote(null);
      }
    };
    const onSelChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) setSelectionQuote(null);
    };
    document.addEventListener('mouseup', syncSelectionQuote);
    document.addEventListener('selectionchange', onSelChange);
    return () => {
      document.removeEventListener('mouseup', syncSelectionQuote);
      document.removeEventListener('selectionchange', onSelChange);
    };
  }, [args.curCaseIdRef]);

  const visibleAppliedChange = visibleChatAppliedChange(args.lastAppliedChange, {
    caseId: args.curCase.id,
    threadId: args.activeThreadId,
  });
  const visibleSelection = pendingSelectionContext?.caseId === args.curCase.id
    ? pendingSelectionContext
    : selectionQuote?.caseId === args.curCase.id
      ? {
          caseId: selectionQuote.caseId,
          text: selectionQuote.text,
          source: selectionQuote.source || 'detail',
          start: selectionQuote.start,
          end: selectionQuote.end,
          capturedAt: new Date().toISOString(),
        }
      : undefined;
  structuredChatContextRef.current = {
    ...(visibleSelection ? { selection: visibleSelection } : {}),
    ...(visibleAppliedChange ? { lastAppliedChange: visibleAppliedChange } : {}),
    mentionedDrugs: [
      ...args.curCase.suspectRows.map((row) => row.drug.trim()),
      ...args.curCase.concomRows.map((row) => row.drug.trim()),
    ].filter(Boolean),
    mentionedConditions: [args.curCase.dx.trim()].filter(Boolean),
    document: {
      title: args.curCase.title,
      stage: args.curStep,
      detailLength: args.curCase.detail.length,
      suspectCount: args.curCase.suspectRows.length,
      adrCount: args.curCase.adrRows.length,
      concomCount: args.curCase.concomRows.length,
      reviewStale: Boolean(args.curCase.reviewedHash && computeReviewHash(args.curCase) !== args.curCase.reviewedHash),
    },
  };

  const clearSelection = () => {
    setPendingSelectionContext(null);
    setSelectionQuote(null);
  };
  const dismissSelectionQuote = () => setSelectionQuote(null);
  const rememberSelection = (quote: SelectionQuote) => {
    setPendingSelectionContext({
      caseId: quote.caseId,
      text: quote.text,
      source: quote.source || 'detail',
      start: quote.start,
      end: quote.end,
      capturedAt: new Date().toISOString(),
    });
  };

  return { selectionQuote, structuredChatContextRef, clearSelection, dismissSelectionQuote, rememberSelection };
}
