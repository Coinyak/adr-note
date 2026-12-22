import type { AdrCase, StructuredProposal } from '../types/adr';
import { applyStructuredProposal, isConfirmOnlyProposal } from '../domain/adrUpdate';
import { isNumericTableHoldAck } from '../domain/proposalConfirmation';
import { indexEmrLocal } from '../domain/emrIndex';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows, quarantinedTextKinds } from '../domain/verification/numericQuarantine';
import { keepTableValues } from '../domain/verification/previousRows';
import type { SpanLike } from '../domain/verification/types';

export interface GuardedProposalResult {
  proposal: StructuredProposal;
  blocked: boolean;
  warning?: string;
}

function sourceTextOf(prev: AdrCase): string {
  return prev.rawEmr.trim() ? prev.rawEmr : prev.detail;
}

/** 제안 행의 인용 스팬 ID가 원문의 어느 부분을 가리키는지 재적용 경로에서도 복원한다. */
function sourceSpansOf(prev: AdrCase, source: string): SpanLike[] | undefined {
  try {
    return indexEmrLocal(source, prev.id || 'case', {
      primaryDept: prev.dept,
      referenceDate: prev.dateSort,
    }).spans;
  } catch {
    return undefined;
  }
}

/**
 * 적용 직전 후보를 현재 원문과 대조해 수치·함량·날짜가 어긋난 필드만 보류한다.
 * 오래된 확인 카드·일괄 적용·재시도로 잘못된 값이 다시 들어오지 않게 한다.
 * tables는 평가자가 적어 둔 표다. 여러 제안을 이어서 적용할 때는 첫 제안을 적용하기 전의 표를 넘긴다.
 */
export function guardProposalNumeric(prev: AdrCase, proposal: StructuredProposal, tables: AdrCase = prev): GuardedProposalResult {
  const source = sourceTextOf(prev);
  if (!source.trim()) return { proposal, blocked: false };
  const spans = sourceSpansOf(prev, source);
  if (proposal.kind === 'adr' || proposal.kind === 'suspect' || proposal.kind === 'concom') {
    const payload = proposal.payload as {
      adrRows?: unknown[];
      suspectRows?: unknown[];
      concomRows?: unknown[];
    };
    const candidate = {
      adrRows: Array.isArray(payload.adrRows) ? payload.adrRows : [],
      suspectRows: Array.isArray(payload.suspectRows) ? payload.suspectRows : [],
      concomRows: Array.isArray(payload.concomRows) ? payload.concomRows : [],
    };
    const guard = verifyNumericFormulationGuard({
      rawText: source,
      confirmed: tables,
      spans,
      adrRows: candidate.adrRows as never,
      suspectRows: candidate.suspectRows as never,
      concomRows: candidate.concomRows as never,
    });
    const cleaned = quarantineStructuredRows(candidate, guard.violations, {
      adrRows: tables.adrRows,
      suspectRows: tables.suspectRows,
      concomRows: tables.concomRows,
    });
    if (cleaned.quarantined.length === 0) return { proposal, blocked: false };
    const warning = '수치·함량·날짜 근거가 원문과 달라 해당 필드를 보류했습니다.';
    return {
      proposal: {
        ...proposal,
        payload: {
          ...payload,
          ...(Array.isArray(payload.adrRows) ? { adrRows: cleaned.rows.adrRows } : {}),
          ...(Array.isArray(payload.suspectRows) ? { suspectRows: cleaned.rows.suspectRows } : {}),
          ...(Array.isArray(payload.concomRows) ? { concomRows: cleaned.rows.concomRows } : {}),
        },
        warning,
      },
      blocked: false,
      warning,
    };
  }
  if (proposal.kind === 'opinion' || proposal.kind === 'detail') {
    const opinion = typeof proposal.payload.opinion === 'string' ? proposal.payload.opinion : undefined;
    const detail = typeof proposal.payload.revisedDetail === 'string' ? proposal.payload.revisedDetail : undefined;
    const guard = verifyNumericFormulationGuard({ rawText: source, confirmed: prev, spans, opinion, detail });
    const textKinds = quarantinedTextKinds(guard.violations);
    if ((proposal.kind === 'opinion' && textKinds.has('opinion'))
      || (proposal.kind === 'detail' && textKinds.has('detail'))) {
      const warning = proposal.kind === 'opinion'
        ? '수치·날짜 근거가 원문과 달라 검토의견 제안을 보류했습니다.'
        : '수치·날짜 근거가 원문과 달라 상세내용 제안을 보류했습니다.';
      return { proposal, blocked: true, warning };
    }
  }
  return { proposal, blocked: false };
}

/** 개별 확인 카드·채팅 적용: 보류된 필드는 빈 값/기존 확정값으로 적용하고 경고를 남긴다. */
export function applyStructuredProposalGuarded(prev: AdrCase, proposal: StructuredProposal, tables: AdrCase = prev): AdrCase {
  if (isNumericTableHoldAck(proposal)) {
    const next = applyStructuredProposal(prev, proposal);
    return {
      ...next,
      pendingProposals: (next.pendingProposals || []).map((item) =>
        item.id === proposal.id ? { ...item, applied: true, rejected: false, blocked: false } : item),
    };
  }
  // AI의 답변으로 만든 제안에는 사용자가 비우라고 한 칸의 목록이 있다. 목록이 없으면 평가자가 정한 내용이므로 빈칸도 그대로 적용한다.
  const payload = Array.isArray(proposal.payload.clearedCells) ? keepTableValues(proposal.payload, tables) : proposal.payload;
  const checked = guardProposalNumeric(prev, { ...proposal, payload }, tables);
  if (checked.blocked) {
    return {
      ...prev,
      pendingProposals: (prev.pendingProposals || []).map((item) =>
        item.id === proposal.id
          ? { ...item, payload: proposal.payload, applied: false, blocked: true, warning: checked.warning }
          : item),
    };
  }
  const next = applyStructuredProposal(prev, checked.proposal);
  const warning = checked.warning ?? (proposal.blocked ? undefined : proposal.warning);
  return {
    ...next,
    pendingProposals: (next.pendingProposals || []).map((item) =>
      item.id === proposal.id
        ? { ...item, payload: proposal.payload, applied: true, rejected: false, blocked: false, warning }
        : item),
  };
}

/** 사용자가 고친 내용을 제안에 합친다. 고친 표의 빈칸은 사용자가 정한 것이므로 이전 값으로 채우지 않는다. */
export function withPayloadOverride(target: StructuredProposal, payloadOverride: Record<string, unknown>): StructuredProposal {
  return { ...target, payload: { ...target.payload, clearedCells: undefined, ...payloadOverride } };
}

/** 후보 본문을 사용자가 수정해 다시 검증·적용할 때 같은 보류 경로를 재사용한다. */
export function applyStructuredProposalWithOverride(
  prev: AdrCase,
  proposalId: string,
  payloadOverride?: Record<string, unknown>,
): AdrCase {
  const pending = prev.pendingProposals || [];
  const target = pending.find((item) => item.id === proposalId);
  if (!target) return prev;
  if (!payloadOverride) return applyStructuredProposalGuarded(prev, target);
  const merged = withPayloadOverride(target, payloadOverride);
  const base: AdrCase = {
    ...prev,
    pendingProposals: pending.map((item) => (item.id === proposalId ? merged : item)),
  };
  return applyStructuredProposalGuarded(base, merged);
}

/** 일괄 적용: 확인 전용 제안은 건너뛰고 나머지도 같은 V3 보류를 거친다. */
export function applyAllStructuredProposalsGuarded(prev: AdrCase): AdrCase {
  let next = prev;
  for (const proposal of prev.pendingProposals || []) {
    if (isConfirmOnlyProposal(proposal)) continue;
    if (!proposal.applied && !proposal.rejected) {
      next = applyStructuredProposalGuarded(next, proposal, prev);
    }
  }
  return next;
}
