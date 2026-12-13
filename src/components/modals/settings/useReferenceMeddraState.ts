import { useEffect, useRef, useState } from 'react';
import { importMeddraTextSafe, searchMeddraSafe, type MeddraSearchHit } from '../../../services/tauri/meddra';
import type { AdrCase } from '../../../types/adr';

export type MeddraImportState =
  | { kind: 'idle' }
  | { kind: 'loading'; fileName: string; lang: 'ko' | 'en' }
  | { kind: 'success'; fileName: string; lang: 'ko' | 'en'; count: number }
  | { kind: 'error'; fileName: string; lang: 'ko' | 'en'; message: string };

interface UseReferenceMeddraStateOptions {
  isMeddraPanelVisible: boolean;
  curCase: AdrCase;
  onRefreshMeddraStatus?: () => Promise<unknown>;
  onImportMeddra: (lang: 'ko' | 'en', count: number) => void;
  onToast: (message: string) => void;
}

/**
 * Owns user-reference / custom-dictionary drafts and MedDRA import/search state,
 * preserving inputs across tab switches while dropping stale async responses.
 */
export function useReferenceMeddraState({
  isMeddraPanelVisible,
  curCase,
  onRefreshMeddraStatus,
  onImportMeddra,
  onToast,
}: UseReferenceMeddraStateOptions) {
  const [newDictWord, setNewDictWord] = useState('');
  const [newRefName, setNewRefName] = useState('');
  const [newRefRole, setNewRefRole] = useState('원내 기준(SOP)');
  const [newRefSummary, setNewRefSummary] = useState('');
  const [meddraLang, setMeddraLang] = useState<'ko' | 'en'>('ko');
  const [meddraQuery, setMeddraQuery] = useState('');
  const [meddraHits, setMeddraHits] = useState<MeddraSearchHit[]>([]);
  const [meddraShowAll, setMeddraShowAll] = useState(false);
  const [meddraImportState, setMeddraImportState] = useState<MeddraImportState>({ kind: 'idle' });
  const [meddraSearchedQuery, setMeddraSearchedQuery] = useState('');
  const meddraSearchSeqRef = useRef(0);
  const meddraImportSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const searchSeqRef = meddraSearchSeqRef;
    return () => {
      mountedRef.current = false;
      searchSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!isMeddraPanelVisible) return;
    void onRefreshMeddraStatus?.();
  }, [isMeddraPanelVisible, onRefreshMeddraStatus]);

  const runMeddraSearch = async () => {
    const q = meddraQuery.trim();
    const seq = ++meddraSearchSeqRef.current;
    if (!q) {
      setMeddraHits([]);
      setMeddraShowAll(false);
      setMeddraSearchedQuery('');
      return;
    }
    const hits = await searchMeddraSafe(q);
    if (!mountedRef.current || seq !== meddraSearchSeqRef.current) return;
    setMeddraSearchedQuery(q);
    setMeddraShowAll(false);
    if (hits) {
      setMeddraHits(hits);
      return;
    }
    const fallback = curCase.meddra
      .filter((m) => m.ko.includes(q) || m.code.includes(q))
      .map((m) => ({ code: m.code, term: m.ko, ptCode: m.code, currency: 'Y', lang: meddraLang }));
    setMeddraHits(fallback);
  };

  const handleImportMeddraFile = async (inputEl: HTMLInputElement, file: File) => {
    const targetLang = meddraLang;
    const importSeq = ++meddraImportSeqRef.current;
    setMeddraImportState({ kind: 'loading', fileName: file.name, lang: targetLang });
    try {
      const txt = await file.text();
      if (!mountedRef.current || importSeq !== meddraImportSeqRef.current) return;
      const imported = await importMeddraTextSafe(txt, targetLang);
      if (importSeq !== meddraImportSeqRef.current) return;
      const count =
        imported !== null
          ? imported
          : txt
              .split(/\r?\n/)
              .filter((line) => {
                const cols = line.split('$');
                return cols.length >= 10 && cols[0].trim().length > 0 && cols[9].trim() === 'Y';
              }).length;
      if (count > 0) {
        onImportMeddra(targetLang, count);
        if (mountedRef.current) {
          meddraSearchSeqRef.current += 1;
          setMeddraHits([]);
          setMeddraSearchedQuery('');
        }
        if (imported !== null) {
          await onRefreshMeddraStatus?.();
          if (importSeq !== meddraImportSeqRef.current) return;
        }
        if (mountedRef.current) {
          setMeddraImportState({ kind: 'success', fileName: file.name, lang: targetLang, count });
        }
        onToast(`MedDRA ${targetLang.toUpperCase()} ${count.toLocaleString()}건을 인덱싱했습니다.`);
      } else {
        if (mountedRef.current) {
          setMeddraImportState({
            kind: 'error',
            fileName: file.name,
            lang: targetLang,
            message: '유효한 MedDRA Current(Y) 행을 찾지 못했습니다. ($ 구분 llt.asc 형식을 확인하세요.)',
          });
        }
        onToast('유효한 MedDRA 행을 찾지 못했습니다.');
      }
    } catch (err) {
      if (importSeq !== meddraImportSeqRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      if (mountedRef.current) {
        setMeddraImportState({ kind: 'error', fileName: file.name, lang: targetLang, message });
      }
      onToast(`MedDRA 임포트 실패: ${message}`);
    } finally {
      inputEl.value = '';
    }
  };

  return {
    newDictWord,
    setNewDictWord,
    newRefName,
    setNewRefName,
    newRefRole,
    setNewRefRole,
    newRefSummary,
    setNewRefSummary,
    meddraLang,
    setMeddraLang,
    meddraQuery,
    setMeddraQuery,
    meddraHits,
    meddraShowAll,
    setMeddraShowAll,
    meddraImportState,
    meddraSearchedQuery,
    setMeddraSearchedQuery,
    runMeddraSearch,
    handleImportMeddraFile,
  };
}

export type ReferenceMeddraState = ReturnType<typeof useReferenceMeddraState>;
