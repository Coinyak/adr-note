import type { AdrCase, AdrRow } from '../types/adr';

/** 제목·본문·검토의견·메모·표가 모두 비어 있는 초안 문서인지 판정한다. */
export function isDiscardedBlankCase(c: AdrCase): boolean {
  return c.isBlank
    && !c.title.trim()
    && !c.detail.trim()
    && !c.opinion.trim()
    && !c.writingNotes?.length
    && c.meta.length === 0
    && c.adrRows.length === 0
    && c.suspectRows.length === 0;
}

/** 새 이상반응 행. 사용자가 쓰지 않은 결과·중대성·조치를 미리 채우지 않는다. */
export function blankAdrRow(term = '', meddra = ''): AdrRow {
  return { term, meddra, startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' };
}
