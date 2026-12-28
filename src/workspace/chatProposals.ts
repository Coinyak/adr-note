import { applyStructuredProposalGuarded } from './proposalNumericGuard';
import type { AdrCase, AdrRow, ChatMessage, StructuredProposal } from '../types/adr';
import { applyFixAtOffset, isConfirmOnlyProposal, isPlaceholderText } from '../domain/adrUpdate';

export type ChatProposalUndo = {
  caseId: string;
  label: string;
  targetId?: string;
  before: Partial<AdrCase>;
  expected: Partial<AdrCase>;
};

const CHANGE_SUMMARY_SKIP_FIELDS = new Set<string>([
  'rawEmr',
  'checkpoints',
  'evaluationHistory',
]);

const CHANGE_FIELD_LABELS: Record<string, string> = {
  detail: '상세내용',
  originalDetail: '쓰기 원문',
  opinion: '검토의견',
  title: '제목',
  fixes: '교정 제안',
  pendingProposals: '구조화 제안',
  adrRows: '이상반응 표',
  suspectRows: '의심약 표',
  concomRows: '병용약 표',
  evalSummary: '평가 결과',
  timeline: '타임라인',
  meta: '환자 정보',
  patientName: '환자 정보',
  regNo: '환자 정보',
  sexAge: '환자 정보',
  dept: '환자 정보',
  dx: '진단',
  showMeta: '환자 정보 표시',
  showOpinion: '검토의견 표시',
  isBlank: '빈 문서 상태',
  customDetailEdited: '본문 직접 편집',
  customOpinionEdited: '검토의견 직접 편집',
  suspectedDrug: '대표 의심약',
  shortLabel: '문서 약칭',
  severityRank: '중대성 요약',
};

function excerpt(text: string, limit = 60): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
}

function countLabel(count: number, unit = '건'): string {
  return `${count}${unit}`;
}

function summarizeFieldValue(field: string, value: unknown): string {
  if (value === undefined || value === null) return '없음';
  if (field === 'detail' || field === 'originalDetail') {
    return typeof value === 'string' ? `${countLabel(value.length, '자')}` : '변경됨';
  }
  if (field === 'opinion') {
    return typeof value === 'string' ? `${countLabel(value.length, '자')}${value.trim() ? ` · ${excerpt(value)}` : ''}` : '변경됨';
  }
  if (field === 'title' || field === 'patientName' || field === 'regNo' || field === 'sexAge' || field === 'dept' || field === 'meta') {
    return '변경됨';
  }
  if (field === 'adrRows' || field === 'suspectRows' || field === 'concomRows' || field === 'timeline') {
    return Array.isArray(value) ? countLabel(value.length) : '변경됨';
  }
  if (field === 'fixes') {
    if (!Array.isArray(value)) return '변경됨';
    const applied = value.filter((item) => Boolean((item as { applied?: boolean }).applied || (item as { dictAdded?: boolean }).dictAdded)).length;
    return `${countLabel(value.length)} (적용 ${applied})`;
  }
  if (field === 'pendingProposals') {
    if (!Array.isArray(value)) return '변경됨';
    const applied = value.filter((item) => Boolean((item as { applied?: boolean }).applied)).length;
    return `${countLabel(value.length)} (적용 ${applied})`;
  }
  if (field === 'evalSummary' && typeof value === 'object') {
    const summary = value as { who?: string; pairEvals?: unknown[] };
    return [summary.who ? `WHO-UMC ${summary.who}` : '', summary.pairEvals?.length ? `쌍별 ${summary.pairEvals.length}건` : '']
      .filter(Boolean)
      .join(' · ') || '변경됨';
  }
  if (typeof value === 'string') return excerpt(value, 40) || '빈 값';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return countLabel(value.length);
  if (typeof value === 'object') return '변경됨';
  return String(value);
}

/**
 * Chat context must not carry the whole previous document between reports.
 * Serialize only the fields the applied proposal actually changed, and never raw
 * EMR, checkpoint history, or evaluation history.
 */
export function summarizeChatProposalChange(
  before: Partial<AdrCase>,
  after: Partial<AdrCase>,
  targetFields: readonly string[],
): { summaryBefore: string; summaryAfter: string; targetFields: string[] } {
  const fields = Array.from(new Set(targetFields)).filter((field) => {
    if (CHANGE_SUMMARY_SKIP_FIELDS.has(field)) return false;
    return JSON.stringify(before[field as keyof AdrCase]) !== JSON.stringify(after[field as keyof AdrCase]);
  });
  const line = (source: Partial<AdrCase>) =>
    fields
      .map((field) => `${CHANGE_FIELD_LABELS[field] || field}: ${summarizeFieldValue(field, source[field as keyof AdrCase])}`)
      .join(' · ') || '변경 필드 없음';
  return { summaryBefore: line(before), summaryAfter: line(after), targetFields: fields };
}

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
  const proposedTerms = [...(proposal.payload.adrRows as AdrRow[]), ...current.adrRows].map((row) => row.term.trim());
  // 표에 묶을 증상 행이 하나도 없으면 진단명 행은 증상을 대신한 것이 아니므로 그대로 둔다.
  const groups = proposals.filter((item) => item.kind === 'symptomGroup' && Array.isArray(item.payload.symptoms)
    && item.payload.symptoms.some((symptom) => proposedTerms.includes(String(symptom).trim())));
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
  | { ok: true; next: AdrCase; label: string; undo: ChatProposalUndo; warning?: string }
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
  if (isConfirmOnlyProposal(proposal)) {
    return {
      ok: false,
      message: `‘${proposal.label}’은 문서 구조를 바꾸는 확인 제안이라 오른쪽 카드에서 직접 적용해 주세요.`,
    };
  }
  const next = applyStructuredProposalGuarded(targetCase, proposal);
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
    warning: appliedProposal.warning,
    undo: {
      caseId: targetCase.id,
      label: proposal.label,
      targetId: proposal.id,
      before: snapshotCaseFields(targetCase, fields),
      expected: snapshotCaseFields(next, fields),
    },
  };
};
