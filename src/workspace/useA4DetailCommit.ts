import { useEffect, useRef } from 'react';

import type { AdrCase } from '../types/adr';
import { rebaseFixesForDetailEdit } from '../domain/adrUpdate';
import {
  normalizeClarificationQuestions,
  reconcileClarificationsForDocumentChange,
} from './clarification';
import { applyEmrIndexStamp, syncRawEmrIndex } from './emrIndexSync';

export const RAW_EMR_INDEX_DEBOUNCE_MS = 400;

/** AI 요약·정리본이 적용된 뒤에는 rawEmr를 불변 원본으로 잠근다. */
export function isRawEmrLocked(caseItem: Pick<AdrCase, 'rawEmr' | 'detail' | 'rawEmrLocked'>): boolean {
  return Boolean(caseItem.rawEmrLocked)
    || (caseItem.rawEmr.trim() !== '' && caseItem.rawEmr !== caseItem.detail);
}

interface PendingRawIndex {
  caseId: string;
  rawText: string;
  dept?: string;
  referenceDate?: string;
}

/**
 * ① 쓰기 원문 커밋과 디바운스 EMR 인덱싱을 담당한다.
 * AI 작성/정리본 적용 전까지 사용자가 입력·붙여넣은 최신 원문을 rawEmr에 반영하고,
 * AI 요약본이 적용된 문서는 rawEmr를 잠근 채 보존한다.
 */
export function useA4DetailCommit(options: {
  curCase: AdrCase;
  curStep: number;
  editingDetailModeRef: { current: 'write' | 'proofread' };
  onUpdateCase: (updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
}) {
  const { curCase, curStep, editingDetailModeRef, onUpdateCase } = options;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingRawIndex | null>(null);
  const latestUpdateRef = useRef(onUpdateCase);
  latestUpdateRef.current = onUpdateCase;
  const latestCaseIdRef = useRef(curCase.id);
  latestCaseIdRef.current = curCase.id;

  const flushPending = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    void syncRawEmrIndex(pending.caseId, pending.rawText, {
      primaryDept: pending.dept,
      referenceDate: pending.referenceDate,
    });
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (!pending) return;
      const stampPromise = syncRawEmrIndex(pending.caseId, pending.rawText, {
        primaryDept: pending.dept,
        referenceDate: pending.referenceDate,
      });
      if (latestCaseIdRef.current !== pending.caseId) {
        void stampPromise;
        return;
      }
      void stampPromise.then((stamp) => {
        if (!stamp) return;
        latestUpdateRef.current((p) => (
          p.id === pending.caseId && p.rawEmr === pending.rawText ? applyEmrIndexStamp(p, stamp) : p
        ));
      });
    };
  }, [curCase.id]);

  const scheduleIndex = (caseId: string, rawText: string, dept?: string, referenceDate?: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingRef.current = { caseId, rawText, dept, referenceDate };
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (!pending) return;
      void syncRawEmrIndex(pending.caseId, pending.rawText, {
        primaryDept: pending.dept,
        referenceDate: pending.referenceDate,
      }).then((stamp) => {
        if (!stamp) return;
        latestUpdateRef.current((p) => (
          p.id === pending.caseId && p.rawEmr === pending.rawText ? applyEmrIndexStamp(p, stamp) : p
        ));
      });
    }, RAW_EMR_INDEX_DEBOUNCE_MS);
  };

  const commitDisplayedDetail = (text: string, pushUndo = false) => {
    const isWriteEdit = curStep === 1 && editingDetailModeRef.current === 'write';
    const lockedBefore = isRawEmrLocked(curCase);
    if (isWriteEdit) {
      if (!lockedBefore && text.trim()) {
        scheduleIndex(curCase.id, text, curCase.dept, curCase.dateSort);
      }
    } else if (!curCase.rawEmr.trim()) {
      const nextRaw = curCase.detail.trim() ? curCase.detail : text;
      if (nextRaw.trim()) scheduleIndex(curCase.id, nextRaw, curCase.dept, curCase.dateSort);
    }
    onUpdateCase((p) => {
      if (isWriteEdit && p.originalDetail !== undefined) {
        const nextRaw = isRawEmrLocked(p) ? p.rawEmr : text;
        return {
          ...p,
          rawEmr: nextRaw,
          originalDetail: text,
          detail: text,
          customDetailEdited: true,
          fixes: [],
          editQuestionItems: reconcileClarificationsForDocumentChange(
            normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions),
            p.originalDetail ?? p.detail,
            text,
          ).questions,
          clarificationCoverage: undefined,
          clarificationEnding: undefined,
          pendingProposals: [],
          reviewedHash: undefined,
          aiCausalityNote: undefined,
        };
      }
      const nextRaw = isWriteEdit
        ? (isRawEmrLocked(p) ? p.rawEmr : text)
        : (p.rawEmr.trim() ? p.rawEmr : p.detail.trim() ? p.detail : text);
      return {
        ...p,
        rawEmr: nextRaw,
        detail: text,
        customDetailEdited: true,
        fixes: isWriteEdit ? p.fixes : rebaseFixesForDetailEdit(p.detail, text, p.fixes),
        editQuestionItems: reconcileClarificationsForDocumentChange(
          normalizeClarificationQuestions(p.editQuestionItems, p.editQuestions),
          isWriteEdit ? (p.originalDetail ?? p.detail) : p.detail,
          text,
        ).questions,
        clarificationCoverage: undefined,
        clarificationEnding: undefined,
      };
    }, pushUndo);
  };

  return { commitDisplayedDetail, flushPending };
}
