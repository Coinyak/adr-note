import React from 'react';
import type { CausalityChecklistItem, PairEval } from '../types/adr';

/** 쌍(의심약-이상반응)의 4개 척도 + 중대성 + 결과를 나란히 보여 준다. */
export const PairEvalGrid: React.FC<{ pe: PairEval }> = ({ pe }) => (
  <div className="pair-eval-grid">
    {pe.source === 'ai' && <div className="pair-eval-cell">AI 추정 · 근거 확인 필요</div>}
    {pe.gradeConflict && <div className="pair-eval-cell pair-eval-warn">{pe.gradeConflict}</div>}
    <div className="pair-eval-cell"><span className="pair-eval-lbl">WHO-UMC</span><b>{pe.who}</b></div>
    <div className="pair-eval-cell"><span className="pair-eval-lbl">한국형 v2.0</span><b>{pe.kor}</b></div>
    <div className="pair-eval-cell"><span className="pair-eval-lbl">Naranjo</span><b>{pe.naranjo}</b></div>
    <div className="pair-eval-cell"><span className="pair-eval-lbl">CTCAE</span><b>{pe.ctcae}</b></div>
    <div className="pair-eval-cell"><span className="pair-eval-lbl">중대성</span><b>{pe.sae || '미입력'}</b></div>
    <div className="pair-eval-cell"><span className="pair-eval-lbl">결과</span><b>{pe.outcome || '미입력'}</b></div>
  </div>
);

/** Naranjo 문항별 점수를 펼쳐 보는 목록. */
export const NaranjoItemList: React.FC<{ items?: CausalityChecklistItem[]; unassessable?: boolean }> = ({ items, unassessable }) => {
  if (!items?.length) return null;
  const total = items.reduce((sum, it) => sum + (it.score || 0), 0);
  const summaryText = unassessable
    ? 'Naranjo 문항별 참고 항목 (정보 부족 · 평가불가)'
    : `Naranjo 문항별 점수 (총 ${total}점)`;
  return (
    <details className="pair-naranjo">
      <summary>{summaryText}</summary>
      <ul className="naranjo-item-list">
        {items.map((it) => (
          <li key={it.label}>
            <span className={`chk-badge ${it.state}`} aria-hidden="true">
              {it.state === 'ok' ? '✓' : it.state === 'no' ? '✕' : '–'}
            </span>
            <span className="naranjo-item-label">{it.label}</span>
            <span className="naranjo-item-note">{it.note}</span>
            <b className={`naranjo-item-score ${it.score > 0 ? 'pos' : it.score < 0 ? 'neg' : ''}`}>
              {it.score > 0 ? `+${it.score}` : `${it.score}`}
            </b>
          </li>
        ))}
      </ul>
    </details>
  );
};
