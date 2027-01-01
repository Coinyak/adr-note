import React from 'react';
import type { AdrCase, CausalityChecklistItem, EvalCheckState, PairEval } from '../../types/adr';
import { resolveChecklistAnswerConflicts, type ChecklistAnswerConflict } from '../../domain/clinicalFactAuthority';
import { resolveScopedAnswerOverrides } from '../../workspace/clarificationApply';
import { listedPairEvals, pairKey, resolveRepresentativeRows } from '../../workspace/pairEvaluation';
import { checklistSlot, type ChecklistEditTarget, type ChecklistScale } from '../../workspace/whoChoice';

interface EvaluationChecklistTabProps {
  curCase: AdrCase;
  evalTab: ChecklistScale;
  items: CausalityChecklistItem[];
  summary: string;
  target: ChecklistEditTarget;
  targetPair: PairEval | null;
  targetScopeKey: string;
  targetLabel: string;
  canSwitchScope: boolean;
  switchPair: PairEval | null;
  onSelectTarget: (target: ChecklistEditTarget) => void;
  canEdit: boolean;
  renderBadge: (state: EvalCheckState, onClick: () => void, ariaLabel: string) => React.ReactNode;
  onToggleScoreItem: (kind: ChecklistScale, idx: number) => void;
  onUpdateScoreNote: (kind: ChecklistScale, idx: number, note: string) => void;
  onResolveAnswerConflict: (
    kind: ChecklistScale,
    slot: number,
    mode: 'apply_answer' | 'keep_independent',
    conflict: ChecklistAnswerConflict,
  ) => void;
}

export const EvaluationChecklistTab: React.FC<EvaluationChecklistTabProps> = ({
  curCase,
  evalTab,
  items,
  summary,
  target,
  targetPair,
  targetScopeKey,
  targetLabel,
  canSwitchScope,
  switchPair,
  onSelectTarget,
  canEdit,
  renderBadge,
  onToggleScoreItem,
  onUpdateScoreNote,
  onResolveAnswerConflict,
}) => {
  const isKor = evalTab === 'kor';
  const guide = isKor
    ? '한국형 v2.0 기준: 확실함 ≥12 · 상당히 확실함 6~11 · 가능함 2~5'
    : 'Naranjo 기준: Definite ≥9 · Probable 5~8 · Possible 1~4';

  const hasPairs = (curCase.evalSummary.pairEvals?.length ?? 0) > 0;
  const repRows = resolveRepresentativeRows(curCase, targetPair ? [targetPair] : listedPairEvals(curCase));
  const targetMatchesRep = hasPairs
    ? Boolean(
      targetPair
      && repRows?.pair
      && pairKey(targetPair.term, targetPair.drug) === pairKey(repRows.pair.term, repRows.pair.drug),
    )
    : Boolean(repRows && !repRows.pair && repRows.suspect);
  const answerOverrides = targetMatchesRep && repRows?.suspect
    ? resolveScopedAnswerOverrides(curCase, repRows.suspect.drug, repRows.adr.term)
    : null;
  const conflictBySlot = new Map<number, ChecklistAnswerConflict>(
    answerOverrides
      ? resolveChecklistAnswerConflicts(evalTab, items, answerOverrides).map((entry) => [entry.slot, entry])
      : [],
  );

  return (
    <>
      <div className="card" style={{ background: 'var(--accent-soft)', padding: '9px 12px', marginBottom: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong>
            {summary.includes('평가불가')
              ? `${summary} — 투약 시점·중단 경과를 보완한 뒤 [자동 판정] 또는 [다시 리뷰]를 실행하세요`
              : `${summary} (${guide})`}
          </strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="lit-role-tag" data-testid="eval-edit-target">
              편집 대상: {targetLabel}
            </span>
            {canSwitchScope && switchPair && (target.kind === 'case' || pairKey(switchPair.term, switchPair.drug) !== target.pairKey) && (
              <button
                type="button"
                className="btn-xs"
                data-testid="eval-edit-pair"
                onClick={() => onSelectTarget({ kind: 'pair', pairKey: pairKey(switchPair.term, switchPair.drug) })}
              >
                {[switchPair.drug, switchPair.term].filter(Boolean).join(' — ')} 보기
              </button>
            )}
            {canSwitchScope && target.kind === 'pair' && (
              (curCase.evalSummary[evalTab === 'kor' ? 'korItems' : 'naranjoItems']?.some((it) => it.locked) || !switchPair) && (
                <button
                  type="button"
                  className="btn-xs"
                  data-testid="eval-edit-case"
                  onClick={() => onSelectTarget({ kind: 'case' })}
                >
                  사례 보기
                </button>
              )
            )}
          </div>
        </div>
      </div>
      <table className="wide-tbl">
        <thead>
          <tr>
            <th style={{ width: '8%', textAlign: 'center' }}>판정</th>
            <th style={{ width: '42%' }}>공식 평가 항목</th>
            <th style={{ width: '12%' }}>점수</th>
            <th>본 사례 임상 근거 (클릭 시 수정)</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => {
            const slot = checklistSlot(item.label, evalTab);
            const conflict = slot !== null ? conflictBySlot.get(slot) : undefined;
            const rowKey = `${targetScopeKey}:${evalTab}:${slot ?? item.label}`;
            return (
              <tr key={rowKey}>
                <td style={{ textAlign: 'center' }}>
                  {renderBadge(
                    item.state,
                    () => onToggleScoreItem(evalTab, idx),
                    `${item.label} 판정`,
                  )}
                </td>
                <td><b>{item.label}</b></td>
                <td><b>{item.unanswered ? '미응답' : item.score > 0 ? `+${item.score}점` : `${item.score}점`}</b></td>
                <td>
                  <input
                    key={rowKey}
                    type="text"
                    className="crit-note"
                    aria-label={`${item.label} 근거`}
                    style={{ fontSize: 12, color: 'var(--ink)' }}
                    value={item.note}
                    placeholder="임상 근거 입력…"
                    onChange={(e) => onUpdateScoreNote(evalTab, idx, e.target.value)}
                  />
                  {conflict && slot !== null && canEdit && (
                    <div className="pair-who-note" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      <span>{conflict.message}</span>
                      {isKor ? (
                        <>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => onResolveAnswerConflict(evalTab, slot, 'keep_independent', conflict)}
                          >
                            감량 근거 반영 (+3)
                          </button>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => onResolveAnswerConflict(evalTab, slot, 'apply_answer', conflict)}
                          >
                            호전 없음 정정 (-2)
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => onResolveAnswerConflict(evalTab, slot, 'apply_answer', conflict)}
                          >
                            답변 반영 (0점)
                          </button>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => onResolveAnswerConflict(evalTab, slot, 'keep_independent', conflict)}
                          >
                            독립 근거 유지 (+1)
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
};
