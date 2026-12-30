import type { AdrCase } from '../types/adr';
import {
  conflictTargetSignature,
  extractWhoKey,
  reconcileOpinionCausality,
  type OpinionCausalityConflict,
  type OpinionTextEdit,
} from './evalChecklistOpinion';
import {
  normalizeScaleGradeKey,
  normalizeWhoGradeToken,
  parseOpinionScaleMentions,
  type ParsedOpinionMentions,
} from './opinionGradeParser';
import { applyTextEdits, hasOverlappingEdits } from './scaleOpinionReconcile';

export interface OpinionSyncVerificationResult {
  ok: boolean;
  reason?: string;
  postRemaining: OpinionCausalityConflict[];
}

function deltaBefore(
  sortedEdits: ReadonlyArray<OpinionTextEdit>,
  pos: number,
  exclude?: OpinionTextEdit,
): number {
  let delta = 0;
  for (const edit of sortedEdits) {
    if (edit === exclude) continue;
    if (edit.end <= pos) delta += edit.value.length - (edit.end - edit.start);
    else if (edit.start > pos) break;
  }
  return delta;
}

function shiftOffset(sortedEdits: ReadonlyArray<OpinionTextEdit>, pos: number): number {
  return pos + deltaBefore(sortedEdits, pos);
}

/**
 * 정렬된 전체 편집 집합(`sortedEdits`)을 기준으로 한 충돌의 편집 구간이
 * 편집 후 문자열에서 차지하는 정확한 `[start, end)` 오프셋 범위를 계산한다.
 * `conflictEdits`가 역순으로 들어오거나 마지막 편집의 길이가 달라져도 동일한 원리로 매핑한다.
 */
function mapEditRange(
  sortedEdits: ReadonlyArray<OpinionTextEdit>,
  conflictEdits: ReadonlyArray<OpinionTextEdit>,
): { start: number; end: number } | null {
  if (conflictEdits.length === 0) return null;
  const ordered = [...conflictEdits].sort((a, b) => a.start - b.start || a.end - b.end);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  return {
    start: first.start + deltaBefore(sortedEdits, first.start, first),
    end: last.start + deltaBefore(sortedEdits, last.start, last) + last.value.length,
  };
}

function scaleFingerprint(parsed: ParsedOpinionMentions, field: 'who' | 'kor' | 'naranjo'): string {
  if (field === 'who') {
    return JSON.stringify(parsed.who.map((m) => [m.canonicalKey, m.internalMismatch, m.clinicalParen?.content ?? '']));
  }
  const scores = field === 'kor' ? parsed.kor : parsed.naranjo;
  const gradeOnly = field === 'kor' ? parsed.korGradeOnly : parsed.naranjoGradeOnly;
  return JSON.stringify({
    scores: scores.map((m) => [m.score, m.paren?.content ?? '']),
    gradeOnly: gradeOnly.map((m) => m.key),
  });
}

function verifyTargetPresentAfterEdit(
  conflict: OpinionCausalityConflict,
  afterParsed: ParsedOpinionMentions,
  sortedEdits: ReadonlyArray<OpinionTextEdit>,
): string | null {
  const range = conflict.edits ? mapEditRange(sortedEdits, conflict.edits) : null;
  if (!range) return '편집 위치 정보가 없습니다.';
  const mappedStart = range.start;
  const mappedEnd = range.end;
  const coversEdit = (s: number, e: number) => s <= mappedStart && e >= mappedEnd;

  if (conflict.field === 'who') {
    const targetWho = extractWhoKey(conflict.expected) || normalizeWhoGradeToken(conflict.expected);
    if (!targetWho) return '목표 WHO-UMC 등급을 확인할 수 없습니다.';
    const match = afterParsed.who.find((m) => coversEdit(m.unitStart, m.unitEnd));
    if (!match) return '수정 위치에서 WHO-UMC 목표 등급을 확인할 수 없습니다.';
    if (match.internalMismatch || match.clinicalParen?.kind === 'mixed' || match.canonicalKey !== targetWho) {
      return `수정 후 WHO-UMC 등급이 목표(${targetWho})와 일치하지 않습니다.`;
    }
    return null;
  }

  const expectedScore = conflict.expected.match(/(-?\d+)\s*점/)?.[1];
  if (expectedScore === undefined) {
    const targetKey = normalizeScaleGradeKey(conflict.expected.replace(/\([^)]*\)/g, '').trim());
    if (!targetKey) return `목표 ${conflict.field} 등급을 확인할 수 없습니다.`;
    const gradeOnlyList = conflict.field === 'kor' ? afterParsed.korGradeOnly : afterParsed.naranjoGradeOnly;
    const match = gradeOnlyList.find((m) => m.start <= mappedEnd && m.end >= mappedStart);
    if (!match || match.key !== targetKey) {
      return `수정 후 ${conflict.field} 등급이 목표(${targetKey})와 일치하지 않습니다.`;
    }
    return null;
  }
  const targetGrade = conflict.expected.match(/\(([^)]+)\)/)?.[1]?.trim();
  const targetGradeKey = targetGrade ? normalizeScaleGradeKey(targetGrade) : null;
  const list = conflict.field === 'kor' ? afterParsed.kor : afterParsed.naranjo;
  const match = list.find((m) => coversEdit(m.valueStart, m.end));
  if (!match) return `수정 위치에서 ${conflict.field} 목표 점수를 확인할 수 없습니다.`;
  if (match.score !== expectedScore) {
    return `수정 후 점수가 목표(${expectedScore}점)와 일치하지 않습니다.`;
  }
  if (match.paren?.kind === 'mixed') return '수정 후 혼합 괄호가 감지되었습니다.';
  if (match.paren?.kind === 'pure_grade' && targetGradeKey && match.paren.gradeKey !== targetGradeKey) {
    return `수정 후 등급 표기가 목표(${targetGradeKey})와 일치하지 않습니다.`;
  }
  return null;
}

/**
 * 비순환 사후 일관성 검증:
 * 1) 승인 대상 일치, 비겹침, 비공백, 편집 구간 밖 바이트 단위 원문 보존
 * 2) 수정 후 원문 독립 재파싱으로 대상 위치에 목표 등급/점수가 명시적으로 존재함을 긍정 확인
 * 3) 수정 대상 외 척도의 파싱 결과 보존 및 임상 메모 괄호 보존
 * 4) 신규 충돌 부재 및 동일 상태 재적용 멱등성 확인
 */
export function verifyOpinionSyncResult(params: {
  beforeOpinion: string;
  afterOpinion: string;
  evalSummary: AdrCase['evalSummary'];
  approvedConflicts: readonly OpinionCausalityConflict[];
  appliedConflicts: readonly OpinionCausalityConflict[];
}): OpinionSyncVerificationResult {
  const { beforeOpinion, afterOpinion, evalSummary, approvedConflicts, appliedConflicts } = params;
  if (appliedConflicts.length === 0 || !afterOpinion.trim() || afterOpinion === beforeOpinion) {
    return { ok: false, reason: '적용된 변경이 없거나 결과가 비어 있습니다.', postRemaining: [] };
  }
  const approvedSigs = new Set(approvedConflicts.map(conflictTargetSignature));
  const appliedEdits: OpinionTextEdit[] = [];
  for (const conflict of appliedConflicts) {
    if (!approvedSigs.has(conflictTargetSignature(conflict))) {
      return { ok: false, reason: '승인되지 않은 대상이 포함되었습니다.', postRemaining: [] };
    }
    if (!conflict.edits?.length) {
      return { ok: false, reason: '편집 위치 정보가 없습니다.', postRemaining: [] };
    }
    appliedEdits.push(...conflict.edits);
  }
  if (hasOverlappingEdits(appliedEdits)) {
    return { ok: false, reason: '편집 구간이 서로 겹칩니다.', postRemaining: [] };
  }
  if (applyTextEdits(beforeOpinion, appliedEdits) !== afterOpinion) {
    return { ok: false, reason: '허용된 구간 밖의 원문이 변경되었습니다.', postRemaining: [] };
  }

  const sortedEdits = [...appliedEdits].sort((a, b) => a.start - b.start || a.end - b.end);
  const beforeParsed = parseOpinionScaleMentions(beforeOpinion);
  const afterParsed = parseOpinionScaleMentions(afterOpinion);

  for (const conflict of appliedConflicts) {
    const error = verifyTargetPresentAfterEdit(conflict, afterParsed, sortedEdits);
    if (error) return { ok: false, reason: error, postRemaining: [] };
  }

  // 수정 대상이 아닌 다른 척도의 파싱 결과는 전혀 변하지 않아야 한다.
  const touchedFields = new Set(appliedConflicts.map((c) => c.field));
  for (const field of ['who', 'kor', 'naranjo'] as const) {
    if (touchedFields.has(field)) continue;
    if (scaleFingerprint(beforeParsed, field) !== scaleFingerprint(afterParsed, field)) {
      return { ok: false, reason: `다른 척도(${field})의 판독 결과가 변경되었습니다.`, postRemaining: [] };
    }
  }

  const beforeLive = reconcileOpinionCausality(beforeOpinion, evalSummary, { apply: false }).conflicts;
  const postLive = reconcileOpinionCausality(afterOpinion, evalSummary, { apply: false }).conflicts;
  const appliedKeys = new Set(appliedConflicts.map((c) => `${c.pairKey}::${c.field}::${c.spanStart ?? ''}`));
  const beforeUnapplied = new Set(
    beforeLive
      .filter((c) => !appliedKeys.has(`${c.pairKey}::${c.field}::${c.spanStart ?? ''}`))
      .map((c) => `${c.pairKey}::${c.field}::${c.found}::${c.spanStart !== undefined ? shiftOffset(sortedEdits, c.spanStart) : ''}`),
  );
  for (const conflict of postLive) {
    const key = `${conflict.pairKey}::${conflict.field}::${conflict.found}::${conflict.spanStart ?? ''}`;
    if (!beforeUnapplied.has(key)) {
      return { ok: false, reason: `동기화 후 새 충돌 또는 미해결 항목이 남았습니다(${conflict.field}: ${conflict.found}).`, postRemaining: postLive };
    }
  }
  const idempotentCheck = reconcileOpinionCausality(afterOpinion, evalSummary, {
    apply: true,
    allowedTargetSignatures: new Set(appliedConflicts.map(conflictTargetSignature)),
  });
  if (idempotentCheck.opinion !== afterOpinion) {
    return { ok: false, reason: '동기화 결과의 멱등성 검증에 실패했습니다.', postRemaining: postLive };
  }
  return { ok: true, postRemaining: postLive };
}
