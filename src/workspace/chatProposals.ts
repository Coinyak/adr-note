import type { AdrCase, AdrRow, ChatMessage, StructuredProposal } from '../types/adr';
import { applyFixAtOffset, applyStructuredProposal, isConfirmOnlyProposal, isPlaceholderText } from '../domain/adrUpdate';

export type ChatProposalUndo = {
  caseId: string;
  label: string;
  targetId?: string;
  before: Partial<AdrCase>;
  expected: Partial<AdrCase>;
};

const CHAT_FIX_UNDO_FIELDS: readonly (keyof AdrCase)[] = ['detail', 'fixes', 'originalDetail'];
const CHAT_STRUCTURED_UNDO_FIELDS: Record<StructuredProposal['kind'], readonly (keyof AdrCase)[]> = {
  title: ['title', 'isBlank', 'pendingProposals'],
  detail: ['detail', 'originalDetail', 'customDetailEdited', 'fixes', 'isBlank', 'pendingProposals'],
  patient: ['showMeta', 'meta', 'patientName', 'regNo', 'sexAge', 'dept', 'dx', 'isBlank', 'pendingProposals'],
  adr: ['adrRows', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
  suspect: ['suspectRows', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
  concom: ['concomRows', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
  causality: ['evalSummary', 'pendingProposals'],
  opinion: ['opinion', 'showOpinion', 'customOpinionEdited', 'isBlank', 'pendingProposals'],
  split: [],
  symptomGroup: ['adrRows', 'evalSummary', 'suspectedDrug', 'shortLabel', 'severityRank', 'timeline', 'isBlank', 'pendingProposals'],
};

function snapshotCaseFields(target: AdrCase, fields: readonly (keyof AdrCase)[]): Partial<AdrCase> {
  return Object.fromEntries(fields.map((field) => [field, target[field]])) as Partial<AdrCase>;
}

export function preserveProposedSymptoms(proposal: StructuredProposal, proposals: StructuredProposal[], current: AdrCase): StructuredProposal {
  if (proposal.kind !== 'adr' || !Array.isArray(proposal.payload.adrRows)) return proposal;
  const groups = proposals.filter((item) => item.kind === 'symptomGroup');
  const symptoms = new Set(groups.flatMap((group) => Array.isArray(group.payload.symptoms) ? group.payload.symptoms.map((s) => String(s).trim()) : []));
  const diagnoses = new Set(groups.map((group) => String(group.payload.diagnosis || '').trim()).filter(Boolean));
  const proposed = proposal.payload.adrRows as AdrRow[];
  const terms = new Set(proposed.map((row) => row.term.trim()));
  const replaces = proposed.some((row) => diagnoses.has(row.term.trim())) || current.adrRows.some((row) => symptoms.has(row.term.trim()) && !terms.has(row.term.trim()));
  if (!replaces) return proposal;
  const kept = proposed.filter((row) => !diagnoses.has(row.term.trim()) && !symptoms.has(row.term.trim()));
  const rows = current.adrRows.filter((row) => !isPlaceholderText(row.term)).map((row) => symptoms.has(row.term.trim()) ? row : kept.find((candidate) => candidate.term.trim() === row.term.trim()) || row);
  for (const row of proposed.filter((item) => symptoms.has(item.term.trim()))) if (!rows.some((existing) => existing.term.trim() === row.term.trim())) rows.push(row);
  for (const row of kept) if (!rows.some((existing) => existing.term.trim() === row.term.trim())) rows.push(row);
  return { ...proposal, payload: { ...proposal.payload, adrRows: rows } };
}

export const markProposalCardApplied = (
  msgs: ChatMessage[],
  targetId: string,
  applied: boolean
): ChatMessage[] =>
  msgs.map((msg) => {
    if (!msg.proposalCards?.some((card) => card.targetId === targetId)) return msg;
    return {
      ...msg,
      proposalCards: msg.proposalCards.map((card) =>
        card.targetId === targetId ? { ...card, applied } : card
      ),
    };
  });

export const applyProposalTarget = (
  targetCase: AdrCase,
  target: { kind: 'fix' | 'structured'; id: string; label?: string }
):
  | { ok: true; next: AdrCase; label: string; undo: ChatProposalUndo }
  | { ok: false; message: string; alreadyApplied?: boolean } => {
  if (target.kind === 'fix') {
    const fix = targetCase.fixes.find((item) => item.id === target.id);
    if (!fix) {
      return { ok: false, message: '현재 문서에서 해당 제안을 찾지 못했어요. 제안 목록을 확인해 주세요.' };
    }
    if (fix.applied || fix.dictAdded) {
      return {
        ok: false,
        alreadyApplied: true,
        message: `‘${fix.orig} → ${fix.sugg}’ 제안은 이미 적용되었거나 사전에 추가되어 있어요.`,
      };
    }
    const { nextDetail, applied } = applyFixAtOffset(targetCase.detail, fix);
    if (!applied) {
      return {
        ok: false,
        message: `원문에서 ‘${fix.orig}’를 찾지 못해 적용하지 않았어요. 본문을 확인해 주세요.`,
      };
    }
    const label = target.label || `${fix.orig} → ${fix.sugg}`;
    const next: AdrCase = {
      ...targetCase,
      originalDetail: targetCase.originalDetail ?? targetCase.detail,
      detail: nextDetail,
      customDetailEdited: true,
      fixes: targetCase.fixes.map((item) =>
        item.id === fix.id ? { ...item, applied: true, appliedTo: fix.sugg } : item
      ),
    };
    return {
      ok: true,
      next,
      label,
      undo: {
        caseId: targetCase.id,
        label,
        targetId: fix.id,
        before: snapshotCaseFields(targetCase, CHAT_FIX_UNDO_FIELDS),
        expected: snapshotCaseFields(next, CHAT_FIX_UNDO_FIELDS),
      },
    };
  }

  const proposal = (targetCase.pendingProposals || []).find((item) => item.id === target.id);
  if (!proposal) {
    return { ok: false, message: '현재 문서에서 해당 구조화 제안을 찾지 못했어요.' };
  }
  if (proposal.applied || proposal.rejected) {
    return {
      ok: false,
      alreadyApplied: true,
      message: `‘${proposal.label}’ 제안은 이미 처리되어 있어요.`,
    };
  }
  if (isConfirmOnlyProposal(proposal.kind)) {
    return {
      ok: false,
      message: `‘${proposal.label}’은 문서 구조를 바꾸는 확인 제안이라 오른쪽 카드에서 직접 적용해 주세요.`,
    };
  }
  const next = applyStructuredProposal(targetCase, proposal);
  const appliedProposal = (next.pendingProposals || []).find((item) => item.id === proposal.id);
  if (!appliedProposal?.applied) {
    return {
      ok: false,
      message: appliedProposal?.warning || `‘${proposal.label}’을 적용하지 못했어요. 현재 표를 확인해 주세요.`,
    };
  }
  const fields = CHAT_STRUCTURED_UNDO_FIELDS[proposal.kind];
  if (fields.length === 0) {
    return {
      ok: false,
      message: '이 제안은 표나 본문에 직접 반영할 수 없어 오른쪽 카드에서 확인해 주세요.',
    };
  }
  return {
    ok: true,
    next,
    label: proposal.label,
    undo: {
      caseId: targetCase.id,
      label: proposal.label,
      targetId: proposal.id,
      before: snapshotCaseFields(targetCase, fields),
      expected: snapshotCaseFields(next, fields),
    },
  };
};
