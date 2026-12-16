import type { AdrCase } from '../types/adr';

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
