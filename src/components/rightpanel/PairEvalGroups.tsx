import React from 'react';
import type { AdrCase, PairEval } from '../../types/adr';
import { reconcileOpinionCausality } from '../../domain/evalChecklist';
import { gradeText, representativeNote } from '../../domain/gradeStatus';
import type { EvalToolSelection } from '../../utils/evalToolSelection';
import { CASE_GRADE } from '../../workspace/whoChoice';
import { PairEvalListItem } from '../PairEvalListItem';

interface PairEvalGroupsProps {
  curCase: AdrCase;
  tools: EvalToolSelection;
  onSelectWho?: (pairId: string, who: string | null) => void;
}

/** 의심약별로 묶은 쌍별 인과성 평가 목록. */
export const PairEvalGroups: React.FC<PairEvalGroupsProps> = ({ curCase, tools, onSelectWho }) => {
  const [expanded, setExpanded] = React.useState<number | null>(null);
  const pairEvals = curCase.evalSummary.pairEvals ?? [];
  if (pairEvals.length === 0) return null;
  const groups = new Map<string, Array<{ pe: PairEval; origIdx: number }>>();
  pairEvals.forEach((pe, origIdx) => {
    const drug = pe.drug?.trim() || '의심약 미지정';
    groups.set(drug, [...(groups.get(drug) ?? []), { pe, origIdx }]);
  });
  // 등급을 고르면 이미 쓴 검토의견과 어긋날 수 있다. 의견은 자동으로 고치지 않는다.
  const { evalSummary } = curCase;
  const caseGradeChosen = pairEvals.length > 1 && Boolean(evalSummary.whoLockedFor);
  const mismatches = caseGradeChosen || pairEvals.some((pe) => pe.whoLocked)
    ? reconcileOpinionCausality(curCase.opinion, caseGradeChosen ? { ...evalSummary, pairEvals: [] } : evalSummary).conflicts.filter((conflict) => conflict.field === 'who')
    : [];
  const note = representativeNote(pairEvals);
  return (
    <div className="pair-eval-list">
      <div className="pair-eval-list-title">의심약–이상반응 쌍별 평가 ({pairEvals.length}건)</div>
      {caseGradeChosen ? (
        <p className="pair-who-note">
          대표 등급은 평가자가 고른 {gradeText(evalSummary.who, evalSummary.aiReview)}입니다. 쌍별 등급을 바꿔도 그대로입니다.
          {onSelectWho && <button type="button" className="btn-xs" onClick={() => onSelectWho(CASE_GRADE, null)}>자동 판정으로</button>}
        </p>
      ) : tools.who && note && <p className="pair-who-note">위의 대표 등급은 {note}입니다.</p>}
      {mismatches.length > 0 && (
        <p className="pair-who-note" role="status">
          검토의견의 등급은 {mismatches[0].found}입니다. 고른 등급과 다르니 의견을 확인해 주세요.
        </p>
      )}
      {[...groups].map(([drug, items]) => (
        <div key={drug} className="pair-drug-group">
          <div className="pair-drug-group-head">
            <span className="pair-drug-group-name">{drug}</span>
            <span className="pair-drug-group-count">{items.length}건</span>
          </div>
          <div className="pair-drug-group-rows">
            {items.map(({ pe, origIdx }) => (
              <PairEvalListItem
                key={pe.id || origIdx}
                pe={pe}
                origIdx={origIdx}
                isOpen={expanded === origIdx}
                tools={tools}
                onToggle={(index) => setExpanded(expanded === index ? null : index)}
                onSelectWho={onSelectWho}
                aiReview={evalSummary.aiReview}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};
