import { useEffect, useRef } from 'react';

import { clearPhiSessionSafe } from '../services/tauri/emr';

/**
 * 케이스 전환·새 문서·홈 복귀 시 이전 케이스의 메모리 전용 PHI 토큰 세션을 정리한다.
 * 같은 케이스에 머무는 동안에는 세션을 유지해 다중 패스·채팅 간 토큰을 일관되게 쓴다.
 */
export function useCasePhiSessionCleanup(caseId: string, view: 'home' | 'editor'): void {
  const previousRef = useRef(caseId);
  useEffect(() => {
    const previous = previousRef.current;
    if (previous && (previous !== caseId || view === 'home')) {
      void clearPhiSessionSafe(previous);
    }
    previousRef.current = view === 'home' ? '' : caseId;
  }, [caseId, view]);
}
