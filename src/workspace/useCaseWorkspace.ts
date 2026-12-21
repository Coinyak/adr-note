import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { deleteCaseSafe, getUnsavedCaseIds, saveCaseSafe } from '../services/tauri/save';
import { destroyNativeWindowSafe, listenNativeCloseSafe } from '../services/tauri/settings';
import { createBlankCase } from '../data/seedCases';

import type { AdrCase, CaseCheckpoint, CheckpointReason } from '../types/adr';
import { getDerivedDrug, getDerivedSeverityRank, isPlaceholderText } from '../domain/adrUpdate';
import { buildCheckpointSnapshot, restoreCheckpointWithRaw } from './emrSourceBridge';

interface CaseWorkspaceOptions {
  autosaveOn: boolean;
  view: 'home' | 'editor';
  showToast: (message: string) => void;
}

interface DirtyEntry {
  id: string;
  seq: number;
}

// One pending entry per document keeps every unsaved id even when React batches many
// updates; the latest seq marks the write that still has to be read by the layout effect.
function queueDirtyWrite(queue: DirtyEntry[], id: string, seq: number): DirtyEntry[] {
  return [...queue.filter((entry) => entry.id !== id), { id, seq }];
}

/**
 * 초기 문서 로드 응답이 도착했을 때 이미 작성·선택 중인 로컬 문서를 덮어쓰지 않고 병합한다.
 */
export function mergeLoadedCases(currentCases: AdrCase[], loadedCases: AdrCase[]): AdrCase[] {
  if (currentCases.length === 0) return loadedCases;
  const seen = new Set(currentCases.map((item) => item.id));
  const merged = [...currentCases];
  for (const item of loadedCases) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export function useCaseWorkspace({ autosaveOn, view, showToast }: CaseWorkspaceOptions) {
  const [history, setHistory] = useState<{
    cases: AdrCase[];
    undoByCase: Record<string, AdrCase[]>;
    redoByCase: Record<string, AdrCase[]>;
    dirtySeq: number;
    dirtyQueue: DirtyEntry[];
  }>({
    cases: [],
    undoByCase: {},
    redoByCase: {},
    dirtySeq: 0,
    dirtyQueue: [],
  });
  const { cases, undoByCase, redoByCase } = history;
  const processedDirtySeqRef = useRef(0);
  const pendingCommitRef = useRef(0);
  const commitWaitersRef = useRef<Array<() => void>>([]);
  const [curCaseId, setCurCaseId] = useState<string>('');
  const [deleteUndo, setDeleteUndo] = useState<{ item: AdrCase; timerId: number } | null>(null);
  const pendingSaveIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    if (history.dirtySeq <= processedDirtySeqRef.current) return;
    for (const entry of history.dirtyQueue) {
      if (entry.seq > processedDirtySeqRef.current) {
        pendingSaveIdsRef.current.add(entry.id);
      }
    }
    const processedSeq = history.dirtySeq;
    processedDirtySeqRef.current = processedSeq;
    // Drop the entries this pass consumed. The updater stays pure: it filters against the
    // committed seq and keeps writes enqueued after that commit.
    setHistory((prev) => {
      const remaining = prev.dirtyQueue.filter((entry) => entry.seq > processedSeq);
      if (remaining.length === prev.dirtyQueue.length) return prev;
      return { ...prev, dirtyQueue: remaining };
    });
  }, [history.dirtySeq, history.dirtyQueue]);
  useLayoutEffect(() => {
    // Any history update queued before this commit has been applied now.
    pendingCommitRef.current = 0;
    const waiters = commitWaitersRef.current;
    if (waiters.length === 0) return;
    commitWaitersRef.current = [];
    for (const resolve of waiters) resolve();
  });
  const [saveFailures, setSaveFailures] = useState<string[]>([]);
  const saveFailuresRef = useRef(new Set<string>());
  const [closeBlocked, setCloseBlocked] = useState(false);
  const activeWrites = useRef(new Set<Promise<void>>());
  const closeInProgress = useRef(false);
  const discardInProgress = useRef(false);
  const autosaveOnRef = useRef(autosaveOn);
  autosaveOnRef.current = autosaveOn;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const saveVersions = useRef(new Map<string, number>());
  const deletingIds = useRef(new Set<string>());
  const casesRef = useRef<AdrCase[]>(cases);
  casesRef.current = cases;
  const fallbackBlankCase = useMemo(() => createBlankCase(), []);
  const curCase = cases.find((c) => c.id === curCaseId) || cases[0] || fallbackBlankCase;
  const getCaseById = useCallback((id: string) => casesRef.current.find((item) => item.id === id), []);
  const setCasesOnly = (updater: AdrCase[] | ((prev: AdrCase[]) => AdrCase[])) =>
    setHistory((prev) => ({
      ...prev,
      cases: typeof updater === 'function' ? updater(prev.cases) : updater,
    }));
  const replaceCasesLocal = (items: AdrCase[]) => setCasesOnly(items);
  const hasLocalCases = () => casesRef.current.length > 0;
  const mergeLoadedCasesLocal = (items: AdrCase[]) => setCasesOnly((prev) => mergeLoadedCases(prev, items));
  const rewriteCasesLocal = (rewrite: (item: AdrCase) => AdrCase) => setCasesOnly((prev) => prev.map(rewrite));
  const prependCases = (items: AdrCase[], persist = false) => {
    if (persist) for (const item of items) pendingSaveIdsRef.current.add(item.id);
    setCasesOnly((prev) => [...items, ...prev]);
  };
  const persistCase = useCallback(async (item: AdrCase) => {
    if (deletingIds.current.has(item.id)) return false;
    const version = (saveVersions.current.get(item.id) || 0) + 1;
    saveVersions.current.set(item.id, version);
    try {
      const write = saveCaseSafe(item.id, item.title, item.dateSort, JSON.stringify(item));
      activeWrites.current.add(write);
      try { await write; } finally { activeWrites.current.delete(write); }
      if (saveVersions.current.get(item.id) === version) {
        const latest = getCaseById(item.id);
        if (latest && JSON.stringify(latest) === JSON.stringify(item)) pendingSaveIdsRef.current.delete(item.id);
        if (latest && JSON.stringify(latest) === JSON.stringify(item) && !pendingSaveIdsRef.current.has(item.id) && saveFailuresRef.current.delete(item.id)) {
          setSaveFailures((ids) => ids.filter((id) => id !== item.id));
          if (saveFailuresRef.current.size === 0) setCloseBlocked(false);
        }
      }
      return true;
    } catch {
      if (saveVersions.current.get(item.id) === version && !saveFailuresRef.current.has(item.id)) {
        saveFailuresRef.current.add(item.id);
        setSaveFailures((ids) => [...ids, item.id]);
      }
      return false;
    }
  }, [getCaseById]);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenNativeCloseSafe(async (event) => {
      if (closeInProgress.current) { event.preventDefault(); return; }
      closeInProgress.current = true;
      try {
        // Let queued history updates commit before examining their autosave snapshot.
        for (let waitPass = 0; autosaveOnRef.current && pendingCommitRef.current > 0 && waitPass < 3; waitPass += 1) {
          await new Promise<void>((resolve) => {
            commitWaitersRef.current.push(resolve);
            setHistory((prev) => ({ ...prev }));
          });
        }
        let pass = 0;
        while (true) {
          await Promise.allSettled(Array.from(activeWrites.current));
          if (activeWrites.current.size > 0) continue;
          if (saveFailuresRef.current.size > 0) break;
          if (!autosaveOnRef.current || pendingSaveIdsRef.current.size === 0) break;
          if (pass++ >= 3) break;
          const ids = Array.from(pendingSaveIdsRef.current);
          for (const id of ids) {
            const item = getCaseById(id);
            if (item && !deletingIds.current.has(id)) await persistCase(item);
          }
        }
        const remaining = autosaveOnRef.current ? Array.from(pendingSaveIdsRef.current) : [];
        for (const id of remaining) saveFailuresRef.current.add(id);
        if (remaining.length) setSaveFailures(Array.from(saveFailuresRef.current));
        if (saveFailuresRef.current.size > 0) {
          event.preventDefault();
          setCloseBlocked(true);
        }
      } finally {
        closeInProgress.current = false;
      }
    }).then((remove) => { if (disposed) remove(); else unlisten = remove; }).catch(() => {
      if (!disposed) showToastRef.current('창 닫기 보호를 설정하지 못했습니다. 저장 상태를 확인해 주세요.');
    });
    return () => { disposed = true; unlisten?.(); };
  }, [getCaseById, persistCase]);
  const discardAndClose = async () => {
    if (discardInProgress.current) return;
    discardInProgress.current = true;
    try { await destroyNativeWindowSafe(); }
    catch { showToastRef.current('창을 닫지 못했습니다. 다시 시도해 주세요.'); }
    finally { discardInProgress.current = false; }
  };
  const retryFailedSaves = async () => {
    await Promise.all(saveFailures.map(async (id) => {
      const item = casesRef.current.find((candidate) => candidate.id === id);
      if (item) await persistCase(item);
    }));
  };
  useEffect(() => { if (saveFailures.length === 0) setCloseBlocked(false); }, [saveFailures.length]);
  useEffect(() => {
    if (saveFailures.length === 0) return;
    const warnBeforeClose = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeClose);
    return () => window.removeEventListener('beforeunload', warnBeforeClose);
  }, [saveFailures]);
  const flushPendingSaves = async () => {
    for (let pass = 0; pass < 3; pass += 1) {
      if (deletingIds.current.size) throw new Error('문서 삭제가 진행 중입니다. 완료 후 다시 시도해 주세요.');
      const ids = new Set([...pendingSaveIdsRef.current, ...getUnsavedCaseIds(), ...saveFailures]);
      if (view === 'editor' && casesRef.current.some((item) => item.id === curCase.id)) ids.add(curCase.id);
      if (ids.size === 0) return;
      for (const id of ids) {
        const item = casesRef.current.find((candidate) => candidate.id === id);
        pendingSaveIdsRef.current.delete(id);
        if (item) {
          if (!(await persistCase(item))) throw new Error('문서를 저장하지 못했습니다. 다시 시도해 주세요.');
          const latest = getCaseById(id);
          if (latest && JSON.stringify(latest) !== JSON.stringify(item)) pendingSaveIdsRef.current.add(id);
        }
      }
      if (pendingSaveIdsRef.current.size === 0 && getUnsavedCaseIds().length === 0) return;
    }
    throw new Error('저장할 변경 사항이 남아 있습니다. 다시 시도해 주세요.');
  };
  useEffect(() => {
    if (!autosaveOn || pendingSaveIdsRef.current.size === 0) return;
    const ids = Array.from(pendingSaveIdsRef.current);
    pendingSaveIdsRef.current.clear();
    for (const id of ids) {
      const target = cases.find((c) => c.id === id);
      if (target && !deletingIds.current.has(id)) {
        void persistCase(target);
      } else if (target) {
        pendingSaveIdsRef.current.add(id);
      }
    }
  }, [cases, autosaveOn, persistCase]);

  const updateCaseById = (
    targetId: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo = false,
    appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[])
  ) => {
    pendingCommitRef.current += 1;
    setHistory((prev) => {
      let changed = false;
      let snapshotBefore: AdrCase | undefined;
      const nextCases = prev.cases.map((c) => {
        if (c.id !== targetId) return c;
        const rawUpdated = updater(c);
        if (rawUpdated === c) return c;
        changed = true;
        snapshotBefore = c;
        const updated = invalidateChangedClarificationFacts(c, rawUpdated);
        const applied: string | readonly string[] | undefined =
          typeof appliedQuestionId === 'function' ? appliedQuestionId(c, updated) : appliedQuestionId;
        const next = reconcileCaseClarifications(c, updated, applied);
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
      });
      if (!changed) return prev;
      const nextSeq = prev.dirtySeq + 1;
      return {
        cases: nextCases,
        undoByCase: pushUndo && snapshotBefore
          ? { ...prev.undoByCase, [targetId]: [...(prev.undoByCase[targetId] || []), snapshotBefore] }
          : prev.undoByCase,
        redoByCase: pushUndo && snapshotBefore
          ? { ...prev.redoByCase, [targetId]: [] }
          : prev.redoByCase,
        dirtySeq: nextSeq,
        dirtyQueue: queueDirtyWrite(prev.dirtyQueue, targetId, nextSeq),
      };
    });
  };

  const updateCurCase = (
    updater: (prev: AdrCase) => AdrCase,
    pushUndo = false,
    appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[])
  ) => {
    updateCaseById(curCase.id, updater, pushUndo, appliedQuestionId);
  };

  const createCheckpoint = (
    targetId: string,
    reason: CheckpointReason,
    label: string,
  ): string | undefined => {
    const target = getCaseById(targetId);
    if (!target) return undefined;
    const idBase = `checkpoint_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    let checkpointId = idBase;
    let suffix = 1;
    while (target.checkpoints?.some((item) => item.id === checkpointId)) {
      checkpointId = `${idBase}_${suffix++}`;
    }
    const checkpoint: CaseCheckpoint = {
      id: checkpointId,
      caseId: targetId,
      createdAt: new Date().toISOString(),
      label,
      reason,
      // A checkpoint must not contain earlier checkpoints. Otherwise every new
      // snapshot duplicates the full history and autosave grows exponentially.
      snapshot: buildCheckpointSnapshot(target),
    };
    updateCaseById(targetId, (current) => ({
      ...current,
      checkpoints: [checkpoint, ...(current.checkpoints || [])],
    }));
    return checkpointId;
  };

  const restoreCheckpoint = (checkpointId: string) => {
    const targetId = curCase.id;
    const target = getCaseById(targetId);
    const checkpoint = target?.checkpoints?.find((item) => item.id === checkpointId);
    if (!target || !checkpoint || checkpoint.caseId !== targetId) {
      showToast('이 문서에서 복원 지점을 찾지 못했습니다.');
      return false;
    }
    updateCaseById(targetId, (current) => ({
      ...restoreCheckpointWithRaw(current, checkpoint.snapshot),
      id: current.id,
      checkpoints: (current.checkpoints || []).map((item) =>
        item.id === checkpointId ? { ...item, restoredAt: new Date().toISOString() } : item,
      ),
      writingNotes: current.writingNotes ?? checkpoint.snapshot.writingNotes,
      evaluationHistory: current.evaluationHistory,
    }), true);
    showToast(`복원 지점 '${checkpoint.label}'으로 되돌렸습니다.`);
    return true;
  };

  const saveCurrentCase = useCallback(async () => {
    if (view !== 'editor' || casesRef.current.length === 0) return;
    const snapshot = getCaseById(curCase.id) || curCase;
    // 수동 저장이 대기 중인 자동 저장을 대신하므로 같은 스냅샷을 두 번 쓰지 않는다.
    pendingSaveIdsRef.current.delete(snapshot.id);
    const save = persistCase(snapshot);
    const version = saveVersions.current.get(snapshot.id);
    const saved = await save;
    if (saveVersions.current.get(snapshot.id) !== version) {
      showToast('저장 중 변경된 내용이 있습니다. 최신 내용을 확인해 주세요.');
      return;
    }
    if (saved) {
      if (JSON.stringify(getCaseById(snapshot.id)) === JSON.stringify(snapshot) && !pendingSaveIdsRef.current.has(snapshot.id)) {
        showToast('저장했습니다.');
      } else {
        showToast('저장 중 변경된 내용이 있습니다. 최신 내용을 확인해 주세요.');
      }
    } else {
      showToast('저장 실패: 다시 시도해 주세요.');
    }
  }, [view, curCase, getCaseById, persistCase, showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (view !== 'editor' || casesRef.current.length === 0) return;
        void saveCurrentCase();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, saveCurrentCase]);

  const handleDeleteDoc = async (id: string) => {
    const target = casesRef.current.find((c) => c.id === id);
    if (!target || deletingIds.current.has(id)) return;
    deletingIds.current.add(id);
    try {
      await deleteCaseSafe(id);
      saveVersions.current.set(id, (saveVersions.current.get(id) || 0) + 1);
      pendingSaveIdsRef.current.delete(id);
      if (saveFailuresRef.current.delete(id)) setSaveFailures((ids) => ids.filter((failedId) => failedId !== id));
      if (deleteUndo?.timerId) window.clearTimeout(deleteUndo.timerId);
      const timerId = window.setTimeout(() => {
        setDeleteUndo((cur) => (cur?.item.id === id ? null : cur));
      }, 8000);
      setDeleteUndo({ item: getCaseById(id) || target, timerId });
      setCasesOnly((prev) => prev.filter((c) => c.id !== id));
      if (curCaseId === id) setCurCaseId('');
    } catch (err) {
      showToast(`삭제 실패: ${err instanceof Error ? err.message : String(err)}`);
      deletingIds.current.delete(id);
      if (autosaveOn && pendingSaveIdsRef.current.delete(id)) {
        const latest = getCaseById(id);
        if (latest) void persistCase(latest);
      }
    } finally {
      deletingIds.current.delete(id);
    }
  };

  const discardCases = (predicate: (item: AdrCase) => boolean) => {
    const discarded = casesRef.current.filter(predicate);
    setCasesOnly((prev) => prev.filter((item) => !predicate(item)));
    for (const item of discarded) {
      deletingIds.current.add(item.id);
      void deleteCaseSafe(item.id).then(() => {
        pendingSaveIdsRef.current.delete(item.id);
        if (saveFailuresRef.current.delete(item.id)) setSaveFailures((ids) => ids.filter((id) => id !== item.id));
      }).catch(() => {
        setCasesOnly((prev) => prev.some((candidate) => candidate.id === item.id) ? prev : [item, ...prev]);
        showToast('빈 문서를 삭제하지 못했습니다. 다시 시도해 주세요.');
      }).finally(() => deletingIds.current.delete(item.id));
    }
  };

  const handleUndoDelete = async () => {
    if (!deleteUndo) return;
    window.clearTimeout(deleteUndo.timerId);
    const restored = deleteUndo.item;
    setDeleteUndo(null);
    setCasesOnly((prev) => (prev.some((c) => c.id === restored.id) ? prev : [restored, ...prev]));
    const save = persistCase(restored);
    const version = saveVersions.current.get(restored.id);
    if (await save && saveVersions.current.get(restored.id) === version && !pendingSaveIdsRef.current.has(restored.id)) {
      showToast('삭제된 문서를 복원했습니다.');
    }
  };

  const onUndo = () => {
    const targetId = curCase.id;
    if (!(undoByCase[targetId]?.length)) { showToast('되돌릴 기록이 없습니다.'); return; }
    pendingCommitRef.current += 1;
    setHistory((prev) => {
      const stack = prev.undoByCase[targetId] || [];
      const current = prev.cases.find((c) => c.id === targetId);
      if (!stack.length || !current) return prev;
      const last = stack[stack.length - 1];
      const nextSeq = prev.dirtySeq + 1;
      return {
        cases: prev.cases.map((c) => (c.id === targetId ? last : c)),
        undoByCase: { ...prev.undoByCase, [targetId]: stack.slice(0, -1) },
        redoByCase: { ...prev.redoByCase, [targetId]: [...(prev.redoByCase[targetId] || []), current] },
        dirtySeq: nextSeq,
        dirtyQueue: queueDirtyWrite(prev.dirtyQueue, targetId, nextSeq),
      };
    });
  };
  const onRedo = () => {
    const targetId = curCase.id;
    if (!(redoByCase[targetId]?.length)) { showToast('다시 실행할 항목이 없습니다.'); return; }
    pendingCommitRef.current += 1;
    setHistory((prev) => {
      const stack = prev.redoByCase[targetId] || [];
      const current = prev.cases.find((c) => c.id === targetId);
      if (!stack.length || !current) return prev;
      const next = stack[stack.length - 1];
      const nextSeq = prev.dirtySeq + 1;
      return {
        cases: prev.cases.map((c) => (c.id === targetId ? next : c)),
        undoByCase: { ...prev.undoByCase, [targetId]: [...(prev.undoByCase[targetId] || []), current] },
        redoByCase: { ...prev.redoByCase, [targetId]: stack.slice(0, -1) },
        dirtySeq: nextSeq,
        dirtyQueue: queueDirtyWrite(prev.dirtyQueue, targetId, nextSeq),
      };
    });
  };
  return {
    cases, replaceCasesLocal, hasLocalCases, mergeLoadedCasesLocal, rewriteCasesLocal, prependCases, discardCases, getCaseById, setCurCaseId, curCase,
    updateCaseById, updateCurCase, createCheckpoint, restoreCheckpoint, onUndo, onRedo, deleteUndo, handleDeleteDoc,
    handleUndoDelete, saveCurrentCase, saveFailures, retryFailedSaves, flushPendingSaves, closeBlocked, discardAndClose,
  };
}
import { invalidateChangedClarificationFacts, reconcileCaseClarifications } from './reviewSnapshot';
