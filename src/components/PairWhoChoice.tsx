import React from 'react';
import type { PairEval } from '../types/adr';
import { extractWhoKey } from '../domain/evalChecklist';

/** AI 등급과 규칙 등급이 다르거나 평가자가 등급을 골랐으면 보여 줄 내용이 있다. */
export const hasWhoChoice = (pe: PairEval) =>
  Boolean(pe.whoLocked || pe.gradeConflict || (pe.aiWho && pe.ruleWho && extractWhoKey(pe.aiWho) !== extractWhoKey(pe.ruleWho)));

/** AI 판단과 규칙 계산을 나란히 보여 주고 평가자가 하나를 고르게 한다. */
export const PairWhoChoice: React.FC<{ pe: PairEval; onSelectWho?: (pairId: string, who: string | null) => void }> = ({ pe, onSelectWho }) => {
  if (!hasWhoChoice(pe)) return null;
  const used = extractWhoKey(pe.who);
  const options = [['AI 판단', pe.aiWho], ['규칙 계산', pe.ruleWho]].filter((option): option is [string, string] => Boolean(option[1]));
  return (
    <div className="pair-who-choice" role="group" aria-label={`${pe.term} WHO-UMC 등급 비교`}>
      {options.map(([label, who]) => (
        <button
          key={label}
          type="button"
          className="pair-who-option"
          aria-pressed={extractWhoKey(who) === used}
          disabled={!onSelectWho}
          onClick={() => onSelectWho?.(pe.id, who)}
        >
          <span>{label}</span><b>{who}</b>
        </button>
      ))}
      {pe.whoLocked ? (
        <p className="pair-who-note">
          평가자가 고른 등급: {pe.who}. 다시 리뷰해도 바뀌지 않습니다.
          {onSelectWho && <button type="button" className="btn-xs" onClick={() => onSelectWho(pe.id, null)}>자동 판정으로</button>}
        </p>
      ) : pe.gradeConflict && <p className="pair-who-note">{pe.gradeConflict}</p>}
    </div>
  );
};
