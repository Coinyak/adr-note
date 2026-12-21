import { useEffect, useMemo, useState } from 'react';
import type { AdrCase } from '../../types/adr';
import type { MeddraLltRow } from '../../types/meddra';
import {
  getMeddraDictionaryRevision,
  getMeddraStatusSafe,
  isMeddraBackendAvailable,
  searchMeddraSafe,
  subscribeMeddraDictionaryChange,
  type MeddraStatus,
} from '../../services/tauri/meddra';
import {
  buildReviewMeddraRows,
  buildReviewMeddraRowsWithoutDictionary,
  collectReviewMeddraDescriptors,
} from '../../workspace/meddraReviewTerms';

export interface ReviewMeddraRowsState {
  rows: MeddraLltRow[];
  applyTargets: Map<string, { term: string; code: string; rowIdx?: number }>;
  loading: boolean;
}

interface StoredReviewRowsState extends ReviewMeddraRowsState {
  signature: string;
}

const EMPTY_STATE: ReviewMeddraRowsState = {
  rows: [],
  applyTargets: new Map(),
  loading: true,
};

function caseSignature(curCase: AdrCase): string {
  return JSON.stringify({
    dx: curCase.dx,
    suspect: curCase.suspectRows.map((row) => [row.drug, row.indication, row.meddraCode]),
    concom: curCase.concomRows.map((row) => [row.drug, row.indication, row.meddraCode]),
    adr: curCase.adrRows.map((row) => [row.term, row.meddra, row.meddraLabel]),
    meddra: curCase.meddra,
    pendingAdr: (curCase.pendingProposals ?? [])
      .filter((proposal) => proposal.kind === 'adr' && !proposal.rejected)
      .map((proposal) => proposal.payload),
    detail: curCase.detail,
    rawEmr: curCase.rawEmr,
    originalDetail: curCase.originalDetail,
    stored: curCase.meddraReviewTerms ?? [],
  });
}

/**
 * Resolves review MedDRA rows from current fields and stored evidence using only read-only
 * local dictionary searches. It never calls an AI model on render or tab switch, and it
 * returns no stale rows while a new document signature is still being revalidated.
 */
export function useReviewMeddraTerms(curCase: AdrCase): ReviewMeddraRowsState {
  const signature = useMemo(() => caseSignature(curCase), [curCase]);
  const [dictRevision, setDictRevision] = useState(() => (
    typeof getMeddraDictionaryRevision === 'function' ? getMeddraDictionaryRevision() : 0
  ));
  useEffect(() => (
    typeof subscribeMeddraDictionaryChange === 'function'
      ? subscribeMeddraDictionaryChange(() => setDictRevision(getMeddraDictionaryRevision()))
      : undefined
  ), []);
  const effectiveSignature = `${signature}::rev=${dictRevision}`;
  const backendAvailable = useMemo(() => {
    try {
      return isMeddraBackendAvailable();
    } catch {
      return false;
    }
  }, []);
  const syncFallback = useMemo(
    () => (backendAvailable ? null : buildReviewMeddraRowsWithoutDictionary(curCase)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backendAvailable, signature],
  );
  const [state, setState] = useState<StoredReviewRowsState>(() => ({
    ...EMPTY_STATE,
    signature: '',
  }));

  useEffect(() => {
    if (!backendAvailable) return;
    let cancelled = false;
    const controller = new AbortController();
    const descriptors = collectReviewMeddraDescriptors(curCase);
    setState({ rows: [], applyTargets: new Map(), loading: true, signature: effectiveSignature });
    const run = async () => {
      let status: MeddraStatus | null = null;
      try {
        status = await getMeddraStatusSafe();
      } catch {
        status = null;
      }
      if (cancelled) return;
      try {
        const result = await buildReviewMeddraRows({
          curCase,
          descriptors,
          search: searchMeddraSafe,
          status,
          signal: controller.signal,
        });
        if (!cancelled) setState({ ...result, signature: effectiveSignature });
      } catch {
        if (!cancelled) {
          setState({
            rows: [],
            applyTargets: new Map(),
            loading: false,
            signature: effectiveSignature,
          });
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
    // The signature captures every field that can change descriptors or stored evidence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendAvailable, effectiveSignature]);

  if (!backendAvailable) return syncFallback ?? EMPTY_STATE;
  if (state.signature !== effectiveSignature) return EMPTY_STATE;
  return state;
}
