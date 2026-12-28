import type { AdrCase, StructuredProposal } from '../types/adr';
import { applyStructuredProposal, isConfirmOnlyProposal } from '../domain/adrUpdate';
import { keepMeasures } from '../domain/patientMeasures';
import { isNumericTableHoldAck } from '../domain/proposalConfirmation';
import { indexEmrLocal } from '../domain/emrIndex';
import { buildPatientMeasureGrounding, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows, quarantinedTextKinds } from '../domain/verification/numericQuarantine';
import { keepTableValues } from '../domain/verification/previousRows';
import type { SpanLike } from '../domain/verification/types';
import type { ParsedPatientPatch } from '../utils/adrResponseParser';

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
 * 적용 직전 후보를 현재 원문과 대조해 V3 오류가 있는지 표시하고, 평가자가 적어 둔 칸은 기존 값을 유지한다.
 * 평가자 값이 없던 칸은 AI 값을 지우지 않는다.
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
    const hasError = guard.violations.some((item) => item.code === 'V3' && item.severity === 'error');
    const cleaned = quarantineStructuredRows(candidate, guard.violations, {
      adrRows: tables.adrRows,
      suspectRows: tables.suspectRows,
      concomRows: tables.concomRows,
    });
    if (!hasError && cleaned.quarantined.length === 0) return { proposal, blocked: false };
    const warning = cleaned.quarantined.length > 0
      ? '수치·함량·날짜 근거가 원문과 달라 평가자가 적은 값을 유지했습니다. 의심되는 값을 확인해 주세요.'
      : '수치·함량·날짜 근거가 원문과 다릅니다. 적용 전에 확인해 주세요.';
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
      blocked: hasError,
      warning,
    };
  }
  if (proposal.kind === 'patient') {
    // 적어 둔 값과 달라 넣지 않는 체중·키는 빼고, 실제로 들어갈 값만 원문과 대조한다.
    const kept = keepMeasures(prev.meta, (proposal.payload.patient ?? {}) as ParsedPatientPatch);
    const missing = validatePatientNumericFields({ ...kept.rest }, buildPatientMeasureGrounding(source, prev.meta), source).warnings;
    const warning = [kept.warning, ...missing].filter(Boolean).join(' ');
    if (warning) return { proposal: { ...proposal, warning }, blocked: missing.length > 0, warning };
  }
  if (proposal.kind === 'opinion' || proposal.kind === 'detail') {
    const opinion = typeof proposal.payload.opinion === 'string' ? proposal.payload.opinion : undefined;
    const detail = typeof proposal.payload.revisedDetail === 'string' ? proposal.payload.revisedDetail : undefined;
    const guard = verifyNumericFormulationGuard({ rawText: source, confirmed: prev, spans, opinion, detail });
    const textKinds = quarantinedTextKinds(guard.violations);
    if ((proposal.kind === 'opinion' && textKinds.has('opinion'))
      || (proposal.kind === 'detail' && textKinds.has('detail'))) {
      const warning = proposal.kind === 'opinion'
        ? '수치·날짜 근거가 원문과 다릅니다. 검토의견을 확인해 주세요.'
        : '수치·날짜 근거가 원문과 다릅니다. 상세내용을 확인해 주세요.';
      return { proposal: { ...proposal, warning }, blocked: true, warning };
    }
  }
  return { proposal, blocked: false };
}

/** 개별 확인 카드·채팅 적용: V3 오류가 있어도 막지 않고 경고와 함께 적용한다. 평가자가 적어 둔 칸은 유지한다. */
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
  const next = applyStructuredProposal(prev, checked.proposal);
  const warning = checked.warning ?? (proposal.blocked ? undefined : proposal.warning);
  return {
    ...next,
    pendingProposals: (next.pendingProposals || []).map((item) =>
      // 적용 단계가 이유를 남기고 보류한 제안은 적용된 것으로 바꾸지 않는다.
      item.id === proposal.id
        ? { ...item, payload: proposal.payload, blocked: false, ...(item.applied ? { rejected: false, warning } : {}) }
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

/** 일괄 적용: 확인 전용 제안과 V3 오류가 있는 제안은 적용하지 않고 남긴다. */
export function applyAllStructuredProposalsGuarded(prev: AdrCase): AdrCase {
  let next = prev;
  for (const proposal of prev.pendingProposals || []) {
    if (isConfirmOnlyProposal(proposal)) continue;
    if (!proposal.applied && !proposal.rejected) {
      const payload = Array.isArray(proposal.payload.clearedCells) ? keepTableValues(proposal.payload, prev) : proposal.payload;
      const checked = guardProposalNumeric(next, { ...proposal, payload }, prev);
      if (checked.blocked) {
        next = {
          ...next,
          pendingProposals: (next.pendingProposals || []).map((item) =>
            item.id === proposal.id
              ? { ...item, applied: false, blocked: true, warning: checked.warning }
              : item),
        };
        continue;
      }
      next = applyStructuredProposalGuarded(next, proposal, prev);
    }
  }
  return next;
}
