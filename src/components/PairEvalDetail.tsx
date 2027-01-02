import { ruleOrigin } from '../domain/gradeStatus';
import { shortWhoLabel } from '../domain/evalChecklist';
import { describeScaleTotal, resolveEffectiveScaleSummary, SCALE_TOTAL_INCOMPLETE, SCALE_TOTAL_UNCOMPUTED } from '../domain/scaleTotal';
import React from 'react';
import type { CausalityChecklistItem, EvalSummary, PairEval } from '../types/adr';
import type { EvalToolSelection } from '../utils/evalToolSelection';
import { ALL_EVAL_TOOLS } from '../utils/evalToolSelection';
import { gradeText, hasGradeChoice } from '../domain/gradeStatus';
import { PairWhoChoice } from './PairWhoChoice';

/** 쌍(의심약-이상반응)의 선택된 평가 척도 + 중대성 + 결과를 나란히 보여 준다. */
export const PairEvalGrid: React.FC<{
  pe: PairEval;
  tools?: EvalToolSelection;
  onSelectWho?: (pairId: string, who: string | null) => void;
  aiReview?: EvalSummary['aiReview'];
}> = ({ pe, tools = ALL_EVAL_TOOLS, onSelectWho, aiReview }) => (
  <div className="pair-eval-grid">
    {tools.who && <PairWhoChoice pe={pe} onSelectWho={onSelectWho} />}
    {tools.who && <div className="pair-eval-cell"><span className="pair-eval-lbl">WHO-UMC</span><b>{gradeText(pe.who, aiReview)}</b></div>}
    {tools.kor && <div className="pair-eval-cell"><span className="pair-eval-lbl">한국형 v2.0</span><b>{gradeText(resolveEffectiveScaleSummary(pe.kor, pe.korItems, 'kor', pe.aiKorItems), aiReview)}</b></div>}
    {tools.naranjo && <div className="pair-eval-cell"><span className="pair-eval-lbl">Naranjo</span><b>{gradeText(resolveEffectiveScaleSummary(pe.naranjo, pe.naranjoItems, 'naranjo', pe.aiNaranjoItems), aiReview)}</b></div>}
    {tools.ctcae && <div className="pair-eval-cell"><span className="pair-eval-lbl">CTCAE</span><b>{pe.ctcae}</b></div>}
    <div className="pair-eval-cell"><span className="pair-eval-lbl">중대성</span><b>{pe.sae || '미입력'}</b></div>
    <div className="pair-eval-cell"><span className="pair-eval-lbl">결과</span><b>{pe.outcome || '미입력'}</b></div>
    {tools.who && pe.aiFirstWho && <div className="pair-eval-cell"><span className="pair-eval-lbl">AI의 처음 답</span><span>{shortWhoLabel(pe.aiFirstWho)}</span></div>}
    {pe.scaleConflict && (pe.whoLocked || pe.scaleConflict !== pe.gradeConflict || !hasGradeChoice(pe)) && (
      <p className="pair-who-note">{pe.scaleConflict}</p>
    )}
  </div>
);

const ChecklistItems: React.FC<{
  detailsClassName: string;
  listClassName: string;
  items?: CausalityChecklistItem[];
  summaryText: string;
}> = ({ detailsClassName, listClassName, items, summaryText }) => {
  if (!items?.length) return null;
  return (
    <details className={detailsClassName}>
      <summary>{summaryText}</summary>
      <ul className={listClassName}>
        {items.map((it, idx) => (
          <li key={`${it.label}-${idx}`}>
            <span className={`chk-badge ${it.state}`} aria-hidden="true">
              {it.state === 'ok' ? '✓' : it.state === 'no' ? '✕' : '–'}
            </span>
            <span className="naranjo-item-label">{it.label}</span>
            <span className="naranjo-item-note">{it.note}</span>
            <b className={`naranjo-item-score ${it.unanswered ? 'unanswered' : it.score > 0 ? 'pos' : it.score < 0 ? 'neg' : ''}`}>
              {it.unanswered ? '미응답' : it.score > 0 ? `+${it.score}` : `${it.score}`}
            </b>
          </li>
        ))}
      </ul>
    </details>
  );
};

type ItemListProps = { items?: CausalityChecklistItem[]; unassessable?: boolean; ruleOnly?: boolean };

/** 한국형 v2.0 문항별 점수를 접어서 보여 주는 목록. */
export const KorItemList: React.FC<ItemListProps> = ({ items, unassessable, ruleOnly }) => {
  const assessment = describeScaleTotal(items ?? [], 'kor');
  const totalLabel = assessment.status === 'invalid'
    ? `총 ${SCALE_TOTAL_UNCOMPUTED}`
    : assessment.status === 'incomplete'
      ? `${SCALE_TOTAL_INCOMPLETE} · ${assessment.answeredCount}/${assessment.totalCount}문항`
      : `총 ${assessment.total ?? 0}점`;
  const summaryText = unassessable
    ? '한국형 v2.0 문항별 참고 항목 (정보 부족 · 평가불가)'
    : `한국형 v2.0 문항별 점수 (${totalLabel}${ruleOnly ? ' · 규칙 계산' : ''})`;
  return (
    <ChecklistItems
      detailsClassName="pair-kor"
      listClassName="kor-item-list"
      items={items}
      summaryText={summaryText}
    />
  );
};

/** Naranjo 문항별 점수를 접어서 보여 주는 목록. */
export const NaranjoItemList: React.FC<ItemListProps> = ({ items, unassessable, ruleOnly }) => {
  const assessment = describeScaleTotal(items ?? [], 'naranjo');
  const totalLabel = assessment.status === 'invalid'
    ? `총 ${SCALE_TOTAL_UNCOMPUTED}`
    : assessment.status === 'incomplete'
      ? `${SCALE_TOTAL_INCOMPLETE} · ${assessment.answeredCount}/${assessment.totalCount}문항`
      : `총 ${assessment.total ?? 0}점`;
  const summaryText = unassessable
    ? 'Naranjo 문항별 참고 항목 (정보 부족 · 평가불가)'
    : `Naranjo 문항별 점수 (${totalLabel}${ruleOnly ? ' · 규칙 계산' : ''})`;
  return (
    <ChecklistItems
      detailsClassName="pair-naranjo"
      listClassName="naranjo-item-list"
      items={items}
      summaryText={summaryText}
    />
  );
};

/** 선택된 쌍별 한국형·Naranjo 문항 목록을 함께 접어서 보여 준다. */
export const PairChecklistLists: React.FC<{ pe: PairEval; tools?: EvalToolSelection }> = ({ pe, tools = ALL_EVAL_TOOLS }) => (
  <>
    {tools.kor && (
      <KorItemList ruleOnly={ruleOrigin(pe) === 'all'} items={pe.korItems} unassessable={pe.kor.includes('평가불가') || pe.kor === '미평가'} />
    )}
    {tools.naranjo && (
      <NaranjoItemList ruleOnly={ruleOrigin(pe) === 'all'} items={pe.naranjoItems} unassessable={pe.naranjo.includes('평가불가') || pe.naranjo === '미평가'} />
    )}
  </>
);
