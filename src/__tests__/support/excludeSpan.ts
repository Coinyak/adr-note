import type { EmrIndexDocument } from '../../types/emrIndex';

/** 평가자가 원문 화면에서 '보고서에서 제외'를 누른 상태. */
export function excludeSpan(doc: EmrIndexDocument, spanId: string): EmrIndexDocument {
  return {
    ...doc,
    curation: doc.curation.map((item) => (item.spanId === spanId
      ? { ...item, pool: 'folded' as const, reasonCode: 'USER_FOLD', reasonLabel: '사용자 접기', promotedBy: 'user' as const }
      : item)),
  };
}
