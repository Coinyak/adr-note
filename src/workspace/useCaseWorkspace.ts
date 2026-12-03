import { useEffect, useMemo, useRef, useState } from 'react';
import { createBlankCase } from '../data/seedCases';
import { deleteCaseSafe, saveCaseSafe } from '../services/tauriBridge';
import type { AdrCase } from '../types/adr';
import { getDerivedDrug, getDerivedSeverityRank, isPlaceholderText } from '../utils/adrUpdate';

interface CaseWorkspaceOptions {
  autosaveOn: boolean;
  view: 'home' | 'editor';
  showToast: (message: string) => void;
}

export function useCaseWorkspace({ autosaveOn, view, showToast }: CaseWorkspaceOptions) {
  const [cases, setCases] = useState<AdrCase[]>([]);
  const [curCaseId, setCurCaseId] = useState<string>('');
  const [undoByCase, setUndoByCase] = useState<Record<string, AdrCase[]>>({});
  const [redoByCase, setRedoByCase] = useState<Record<string, AdrCase[]>>({});
  const [deleteUndo, setDeleteUndo] = useState<{ item: AdrCase; timerId: number } | null>(null);
  const pendingSaveIdsRef = useRef<Set<string>>(new Set());
  const casesRef = useRef<AdrCase[]>(cases);
  casesRef.current = cases;
  const fallbackBlankCase = useMemo(() => createBlankCase(), []);
  const curCase = cases.find((c) => c.id === curCaseId) || cases[0] || fallbackBlankCase;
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
  }, [curCase, view, showToast]);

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

  const onUndo = () => {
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
  };
  const onRedo = () => {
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
  };
  return {
    cases, setCases, setCurCaseId, curCase, casesRef, pendingSaveIdsRef,
    updateCaseById, updateCurCase, onUndo, onRedo, deleteUndo, handleDeleteDoc,
    handleUndoDelete, saveCurrentCase,
  };
}
