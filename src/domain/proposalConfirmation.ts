import type { AdrCase, StructuredProposal } from '../types/adr';

/** 수치 보류로 생긴 확인 제안인지 구분한다. */
export function isNumericHoldProposal(
  proposal: Pick<StructuredProposal, 'id' | 'kind'>,
): boolean {
  return proposal.id.startsWith('sp_numeric_');
}

export function isNumericTableHoldAck(
  proposal: Pick<StructuredProposal, 'id' | 'kind'>,
): boolean {
  return isNumericHoldProposal(proposal)
    && (proposal.kind === 'adr' || proposal.kind === 'suspect' || proposal.kind === 'concom');
}

/**
 * 수락(적용) 클릭 없이는 절대 반영되지 않는 제안 종류.
 * 본문 정리는 작성 본문을 바꾸고, 보고서 분리는 문서를 새로 만들며,
 * 증상 묶기는 이상반응 표를 바꾸므로 "모두 적용" 같은 일괄 반영 경로도 타지 않게 한다.
 * 수치 보류 확인 제안도 개별 확인 대상이다.
 */
export function isConfirmOnlyProposal(
  kindOrProposal: StructuredProposal['kind'] | Pick<StructuredProposal, 'id' | 'kind' | 'confirmOnly'>,
): boolean {
  if (typeof kindOrProposal !== 'string') {
    if (kindOrProposal.confirmOnly || isNumericHoldProposal(kindOrProposal)) return true;
    return isConfirmOnlyProposal(kindOrProposal.kind);
  }
  return kindOrProposal === 'detail' || kindOrProposal === 'split' || kindOrProposal === 'symptomGroup';
}

/** 이미 보류된 표 상태를 확인하는 제안은 현재 표를 과거 스냅샷으로 덮어쓰지 않고 확인만 기록한다. */
export function acknowledgeNumericHoldProposal(prev: AdrCase, proposal: StructuredProposal): AdrCase {
  return {
    ...prev,
    pendingProposals: (prev.pendingProposals || []).map((item) =>
      item.id === proposal.id ? { ...item, applied: true, rejected: false } : item),
  };
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sortedRowsOfPayload(payload: Record<string, unknown>): string {
  const rows = [
    ...(Array.isArray(payload.adrRows) ? payload.adrRows : []),
    ...(Array.isArray(payload.suspectRows) ? payload.suspectRows : []),
    ...(Array.isArray(payload.concomRows) ? payload.concomRows : []),
  ];
  return stableSerialize(rows.map(stableSerialize).sort());
}

/** 같은 후보인지 종류·고정 요약만이 아니라 대상·내용·근거를 함께 비교하기 위한 정규 키. */
export function proposalCandidateKey(
  proposal: Pick<StructuredProposal, 'kind' | 'label' | 'summary' | 'payload'>,
): string {
  const payload = proposal.payload ?? {};
  let content: string;
  if (proposal.kind === 'opinion') content = String(payload.opinion ?? '');
  else if (proposal.kind === 'detail') content = String(payload.revisedDetail ?? payload.detail ?? '');
  else if (Array.isArray(payload.holdRows)) {
    content = `${stableSerialize(payload.holdRows)}|${sortedRowsOfPayload(payload)}`;
  } else content = stableSerialize(payload);
  return `${proposal.kind}|${proposal.label}|${proposal.summary}|${content}`;
}
