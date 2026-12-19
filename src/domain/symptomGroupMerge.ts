import type { AdrCase, AdrRow, StructuredProposal } from '../types/adr';
import { isEndBeforeStart } from '../utils/dateValidation';

export interface SymptomGroupApplyResult {
  applied: boolean;
  next: AdrCase;
}

function withProposalWarning(next: AdrCase, proposalId: string, warning: string): AdrCase {
  return {
    ...next,
    pendingProposals: (next.pendingProposals || []).map((item) =>
      item.id === proposalId ? { ...item, warning } : item),
  };
}

function saeRank(sae: string): number {
  const s = sae.trim();
  if (!s) return 0;
  if (/사망/.test(s)) return 5;
  if (/생명위협/.test(s)) return 4;
  if (/장애|기형/.test(s)) return 3;
  if (/중대/.test(s) && !/비중대/.test(s)) return 2;
  return 1;
}

/**
 * 사용자가 증상 묶기 제안을 수락했을 때만 선택된 이상반응 행을 진단명 행으로 합친다.
 * 쌍별 평가는 사라진 증상 행에 대해서만 정리하고, 사용자 잠금 문항은 보존한다.
 */
export function applySymptomGroupProposal(
  prev: AdrCase,
  current: AdrCase,
  proposal: StructuredProposal,
): SymptomGroupApplyResult {
  const symptoms = Array.from(new Set(
    (Array.isArray(proposal.payload.symptoms) ? proposal.payload.symptoms : [])
      .map((item) => String(item || '').trim())
      .filter(Boolean),
  ));
  const diagnosis = String(proposal.payload.diagnosis || '').trim();
  const matchedIdx: number[] = [];
  current.adrRows.forEach((row, index) => {
    if (symptoms.includes(row.term.trim())) matchedIdx.push(index);
  });
  if (!diagnosis || symptoms.length < 2 || !symptoms.every((symptom) =>
    current.adrRows.some((row) => row.term.trim() === symptom))) {
    return {
      applied: false,
      next: withProposalWarning(
        current,
        proposal.id,
        '이상반응 표에서 해당 증상 행을 찾지 못했습니다. 표 제안을 먼저 적용했는지 확인해 주세요.',
      ),
    };
  }
  const matched = matchedIdx.map((index) => current.adrRows[index]);
  const differs = (pick: (row: AdrRow) => string) =>
    new Set(matched.map((row) => pick(row).trim()).filter(Boolean)).size > 1;
  if (differs((row) => row.startDate) || differs((row) => row.endDate) || differs((row) => row.outcome)) {
    return {
      applied: false,
      next: withProposalWarning(
        current,
        proposal.id,
        '증상별 날짜 또는 회복 결과가 다릅니다. 표에서 확인한 뒤 다시 적용해 주세요.',
      ),
    };
  }
  const firstNonEmpty = (pick: (row: AdrRow) => string) =>
    matched.map((row) => pick(row).trim()).find(Boolean) || '';
  if (isEndBeforeStart(firstNonEmpty((row) => row.startDate), firstNonEmpty((row) => row.endDate))) {
    return {
      applied: false,
      next: withProposalWarning(
        current,
        proposal.id,
        '묶은 날짜의 종료일이 발현일보다 빠릅니다. 표를 확인해 주세요.',
      ),
    };
  }
  const merged: AdrRow = {
    ...matched[0],
    term: diagnosis,
    meddra: '',
    startDate: firstNonEmpty((row) => row.startDate),
    endDate: firstNonEmpty((row) => row.endDate),
    timeNote: Array.from(new Set(matched.map((row) => row.timeNote.trim()).filter(Boolean))).join(' · '),
    outcome: firstNonEmpty((row) => row.outcome),
    sae: matched.map((row) => row.sae).reduce((worst, cur) => (saeRank(cur) > saeRank(worst) ? cur : worst), ''),
    action: Array.from(new Set(matched.map((row) => row.action.trim()).filter(Boolean))).join(' · '),
  };
  const drop = new Set(matchedIdx);
  const adrRows = current.adrRows
    .map((row, index) => (index === matchedIdx[0] ? merged : row))
    .filter((_, index) => index === matchedIdx[0] || !drop.has(index));
  const keptTerms = new Set(adrRows.map((row) => row.term.trim()));
  const keptPairs = (current.evalSummary.pairEvals || []).filter((pair) => keptTerms.has(pair.term.trim()));
  const lockedKorItems = (prev.evalSummary.korItems ?? []).filter((item) => item.locked);
  const lockedNaranjoItems = (prev.evalSummary.naranjoItems ?? []).filter((item) => item.locked);
  return {
    applied: true,
    next: {
      ...current,
      adrRows,
      isBlank: false,
      evalSummary: {
        ...current.evalSummary,
        who: '미평가',
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
        kaersBox: '',
        emrBox: '',
        conditions: [],
        doubts: [],
        pairEvals: keptPairs,
        whoChecks: undefined,
        korItems: lockedKorItems.length > 0 ? lockedKorItems : undefined,
        naranjoItems: lockedNaranjoItems.length > 0 ? lockedNaranjoItems : undefined,
        ctcaeGrades: undefined,
        saeItems: undefined,
      },
    },
  };
}
