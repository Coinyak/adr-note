import { useEffect, useRef, useState } from 'react';

import type { EmrSpanSearchHit } from '../types/emrIndex';
import { promoteRepulledSpan as promoteSpan } from './ai/emrRepull';

/** 원문 스팬 점프 요청과 1클릭 재조회 편입(로컬·SQLite·드로어 갱신)을 관리한다. */
export function useEmrRepullUi(params: {
  caseId: string;
  showToast: (message: string) => void;
}) {
  const [focusRequest, setFocusRequest] = useState<{ spanId: string; nonce: number } | null>(null);
  const [docVersion, setDocVersion] = useState(0);
  const caseIdRef = useRef(params.caseId);
  const showToastRef = useRef(params.showToast);
  caseIdRef.current = params.caseId;
  showToastRef.current = params.showToast;

  useEffect(() => {
    caseIdRef.current = params.caseId;
    setFocusRequest(null);
  }, [params.caseId]);

  const openEmrSpan = (spanId: string) => {
    if (!spanId.trim()) return;
    setFocusRequest((prev) => ({ spanId, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const promoteRepulledSpan = async (hit: EmrSpanSearchHit) => {
    const requestedCaseId = params.caseId;
    const updated = await promoteSpan(requestedCaseId, hit, 'user').catch(() => null);
    if (caseIdRef.current !== requestedCaseId) return;
    if (!updated) {
      showToastRef.current(`${hit.span.spanId} 원문 스팬을 편입하지 못했습니다.`);
      return;
    }
    setDocVersion((version) => version + 1);
    showToastRef.current(`${hit.span.spanId} 원문을 보고서에 편입했습니다.`);
  };

  return { focusRequest, docVersion, openEmrSpan, promoteRepulledSpan };
}
