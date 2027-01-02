import React from 'react';
import type { AdrCase, PairEval } from '../../types/adr';
import { gradeText, needsGradeCheck } from '../../domain/gradeStatus';
import { KAERS_OUTCOMES, KAERS_SAE_OPTS } from '../../constants/kaers';
import { blankAdrRow } from '../../workspace/caseBlank';
import { lltText } from '../../utils/lltNames';
import { formatDateInputValue } from '../../utils/ruleEngine';
import { isEndBeforeStart, isPlaceholderText, isValidDrugDate, isYearlessPartialDate } from '../../domain/adrUpdate';
import { resolveEffectiveScaleSummary } from '../../domain/scaleTotal';
import { shortNaranjoScore, shortWhoLabel } from '../../domain/evalChecklist';
import { PairChecklistLists, PairEvalGrid } from '../PairEvalDetail';
import type { EvalToolSelection } from '../../utils/evalToolSelection';
import { ALL_EVAL_TOOLS } from '../../utils/evalToolSelection';
import { LltCellInput, WrappedCellInput, WrappedCellSelect } from './A4Inputs';
import { SpanEvidenceChip } from '../emr/SpanEvidenceChip';
/** 칩에는 등급 하나만 적는다. 나머지 척도는 펼친 표와 리뷰 패널에, 중대성은 옆 칸에 있다. */
const shownGrade = (pair: PairEval, tools: EvalToolSelection, aiReview: AdrCase['evalSummary']['aiReview']) => {
  if (tools.who) return gradeText(shortWhoLabel(pair.who), aiReview);
  if (tools.kor) return `한국형 ${gradeText(resolveEffectiveScaleSummary(pair.kor, pair.korItems, 'kor', pair.aiKorItems), aiReview)}`;
  return tools.naranjo ? `Naranjo ${gradeText(shortNaranjoScore(resolveEffectiveScaleSummary(pair.naranjo, pair.naranjoItems, 'naranjo', pair.aiNaranjoItems)), aiReview)}` : '평가 보기';
};

interface A4AdrTableProps {
  curCase: AdrCase;
  onUpdateCase: (updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  pairEvals: NonNullable<AdrCase['evalSummary']['pairEvals']>;
  expandedAdrEval: number | null;
  setExpandedAdrEval: (id: number | null) => void;
  onOpenSpan?: (spanId: string) => void;
  evalTools?: EvalToolSelection;
}

export const A4AdrTable: React.FC<A4AdrTableProps> = ({ curCase, onUpdateCase, pairEvals, expandedAdrEval, setExpandedAdrEval, onOpenSpan, evalTools = ALL_EVAL_TOOLS }) => (
          <div className="a4-sec a4-sec-kaers" data-asec="adr">
            <div className="a4-sec-head">
              <div className="a4-sec-title">2. 이상반응</div>
              <div className="a4-sec-tools">
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    onUpdateCase((p) => ({
                      ...p,
                      adrRows: [
                        ...p.adrRows,
                        blankAdrRow(),
                      ],
                    }))
                  }
                >
                  + 이상반응 행 추가
                </button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl" style={{ minWidth: 640 }}>
                <thead>
                  <tr>
                    <th style={{ width: '22%' }}>이상반응명</th>
                    <th style={{ width: 100 }}>발현일</th>
                    <th style={{ width: 100 }}>종료일</th>
                    <th style={{ width: '15%' }}>회복여부(결과)</th>
                    <th style={{ width: '17%' }}>중대성</th>
                    <th>조치 · 처치</th>
                    <th style={{ width: 22 }} />
                  </tr>
                </thead>
                <tbody>
                  {curCase.adrRows.length === 0 && (
                    <tr><td colSpan={7} style={{ color: 'var(--ink-muted)', textAlign: 'center' }}>없음</td></tr>
                  )}
                  {curCase.adrRows.map((r, i) => {
                    const startPartial = isYearlessPartialDate(r.startDate);
                    const endPartial = isYearlessPartialDate(r.endDate);
                    const startInvalid = r.startDate.trim().length > 0 && !isValidDrugDate(r.startDate) && !startPartial;
                    const endInvalid = r.endDate.trim().length > 0 && !isValidDrugDate(r.endDate) && !endPartial;
                    const rangeInvalid = isEndBeforeStart(r.startDate, r.endDate);
                    const rowPairEval = !isPlaceholderText(r.term)
                      ? pairEvals.find((pe) => pe.term.trim() === r.term.trim())
                      : undefined;
                    const rowEvalOpen = expandedAdrEval === i && rowPairEval;
                    return (
                    <React.Fragment key={i}>
                    <tr>
                      <td data-label="이상반응명">
                        <LltCellInput
                          aria-label={`이상반응명 ${i + 1}`}
                          className="cell-inp cell-inp-bold"
                          placeholder="이상반응명 입력"
                          value={isPlaceholderText(r.term) ? '' : r.term}
                          llt={lltText(curCase, r.term, r.meddra)}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({
                              ...p,
                              adrRows: p.adrRows.map((x, idx) =>
                                idx === i
                                  ? {
                                      ...x,
                                      term: v,
                                      ...(v.trim() !== x.term.trim() ? { meddra: '', meddraLabel: undefined } : {}),
                                    }
                                  : x
                              ),
                            }));
                          }}
                        />
                        {r.timeNote && (
                          <div style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{r.timeNote}</div>
                        )}
                        <div className="cell-links">
                          {rowPairEval && (
                            <button
                              type="button"
                              className="adr-pair-eval-btn"
                              aria-expanded={Boolean(rowEvalOpen)}
                              title={`이 반응의 쌍별 인과성 평가(${[evalTools.who ? 'WHO-UMC' : '', evalTools.kor ? '한국형' : '', evalTools.naranjo ? 'Naranjo' : '', evalTools.ctcae ? 'CTCAE' : ''].filter(Boolean).join(' · ')})를 펼칩니다`}
                              onClick={() => setExpandedAdrEval(expandedAdrEval === i ? null : i)}
                            >
                              <span>{shownGrade(rowPairEval, evalTools, curCase.evalSummary.aiReview)}{needsGradeCheck(rowPairEval) && ' · 등급 확인'}</span>
                              <span aria-hidden="true">{rowEvalOpen ? '▴' : '▾'}</span>
                            </button>
                          )}
                          <SpanEvidenceChip spans={r.evidenceSpans} onClick={onOpenSpan} />
                        </div>
                      </td>
                      <td data-label="발현일">
                        <input
                          aria-label={`이상반응 발현일 ${i + 1}`}
                          className={`date-mask-inp ${startInvalid ? 'date-invalid' : startPartial ? 'date-partial' : ''}`}
                          inputMode="numeric"
                          maxLength={14}
                          placeholder="YYYY-MM-DD"
                          value={r.startDate}
                          onChange={(e) => {
                            const v = formatDateInputValue(e.target.value, r.startDate);
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, startDate: v } : x)) }));
                          }}
                        />
                        {startInvalid ? (
                          <div className="date-err-msg">날짜 오류</div>
                        ) : startPartial ? (
                          <div className="date-warn-msg">연도 확인 필요</div>
                        ) : null}
                      </td>
                      <td data-label="종료일">
                        <input
                          aria-label={`이상반응 종료일 ${i + 1}`}
                          className={`date-mask-inp ${endInvalid || rangeInvalid ? 'date-invalid' : endPartial ? 'date-partial' : ''}`}
                          inputMode="numeric"
                          maxLength={14}
                          placeholder=""
                          value={r.endDate}
                          onChange={(e) => {
                            const v = formatDateInputValue(e.target.value, r.endDate);
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, endDate: v } : x)) }));
                          }}
                        />
                        {endInvalid ? (
                          <div className="date-err-msg">날짜 오류</div>
                        ) : rangeInvalid ? (
                          <div className="date-err-msg">발현일 이전</div>
                        ) : endPartial ? (
                          <div className="date-warn-msg">연도 확인 필요</div>
                        ) : null}
                      </td>
                      <td data-label="회복여부(결과)">
                        <WrappedCellSelect
                          aria-label={`이상반응 회복여부 ${i + 1}`}
                          className="cell-sel"
                          value={r.outcome}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, outcome: v } : x)) }));
                          }}
                        >
                          <option value="">선택 안 함</option>
                          {KAERS_OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}
                        </WrappedCellSelect>
                      </td>
                      <td data-label="중대성">
                        <WrappedCellSelect
                          aria-label={`이상반응 중대성 ${i + 1}`}
                          className="cell-sel"
                          value={r.sae}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, sae: v } : x)) }));
                          }}
                        >
                          <option value="">선택 안 함</option>
                          {KAERS_SAE_OPTS.map((o) => <option key={o} value={o}>{o}</option>)}
                        </WrappedCellSelect>
                      </td>
                      <td data-label="조치 · 처치">
                        <WrappedCellInput
                          aria-label={`이상반응 조치 ${i + 1}`}
                          className="cell-inp"
                          placeholder="조치 · 처치 입력"
                          value={r.action}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, action: v } : x)) }));
                          }}
                        />
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          className="tbl-del-btn"
                          aria-label={`이상반응 행 삭제 ${i + 1}`}
                          onClick={() => onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.filter((_, idx) => idx !== i) }))}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                    {rowEvalOpen && rowPairEval && (
                      <tr className="adr-pair-eval-row">
                        <td colSpan={7}>
                          <div className="adr-pair-eval-body">
                            <PairEvalGrid pe={rowPairEval} tools={evalTools} aiReview={curCase.evalSummary.aiReview} />
                            <PairChecklistLists pe={rowPairEval} tools={evalTools} />
                          </div>
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
);
