import React from 'react';
import type { PairEval } from '../types/adr';
import { shortNaranjoScore, shortWhoLabel } from '../domain/evalChecklist';
import { gradeStatusLabel, needsGradeCheck, showsRuleGrade } from '../domain/gradeStatus';
import type { EvalToolSelection } from '../utils/evalToolSelection';
import { PairChecklistLists, PairEvalGrid } from './PairEvalDetail';

function formatShortSae(sae: string): string {
  const trimmed = (sae || '').trim();
  if (!trimmed) return '-';
  if (/비중대|non[- ]?serious/i.test(trimmed)) return '비중대';
  return trimmed;
}

/** 접힌 쌍별 평가 행 하나. 선택한 평가 도구만 등급 칩과 펼친 상세에 표시한다. */
export const PairEvalListItem: React.FC<{
  pe: PairEval;
  origIdx: number;
  isOpen: boolean;
  tools: EvalToolSelection;
  onToggle: (index: number) => void;
  onSelectWho?: (pairId: string, who: string | null) => void;
}> = ({ pe, origIdx, isOpen, tools, onToggle, onSelectWho }) => {
  const isSerious = /중대|serious|입원|사망|생명/i.test(pe.sae) && !/비중대/i.test(pe.sae);
  return (
    <div className={`pair-eval-item ${isOpen ? 'open' : ''}`}>
      <button
        type="button"
        className="pair-eval-toggle"
        onClick={() => onToggle(origIdx)}
        aria-expanded={isOpen}
      >
        <span className="pair-eval-main">
          <span className="pair-eval-title">{pe.term?.trim() || '이상반응'}</span>
          <span className="pair-eval-grades">
            {tools.who && <span className="pair-grade-chip">{shortWhoLabel(pe.who)}</span>}
            {tools.naranjo && <span className="pair-grade-chip">Naranjo {shortNaranjoScore(pe.naranjo)}</span>}
            {tools.kor && <span className="pair-grade-chip">한국형 {shortNaranjoScore(pe.kor)}</span>}
            <span className={`pair-grade-chip ${isSerious ? 'serious' : ''}`}>{formatShortSae(pe.sae)}</span>
            {pe.source === 'ai' && <span className="pair-grade-chip ai">AI 추정</span>}
            {gradeStatusLabel(pe) && (
              <span className={`pair-grade-chip ${!needsGradeCheck(pe) ? '' : showsRuleGrade(pe) ? 'warn' : 'note'}`} title={pe.gradeConflict}>{gradeStatusLabel(pe)}</span>
            )}
          </span>
        </span>
        <span className="pair-eval-chevron" aria-hidden="true">{isOpen ? '▴' : '▾'}</span>
      </button>
      {isOpen && (
        <div className="pair-eval-body">
          <PairEvalGrid pe={pe} tools={tools} onSelectWho={onSelectWho} />
          <PairChecklistLists pe={pe} tools={tools} />
        </div>
      )}
    </div>
  );
};
