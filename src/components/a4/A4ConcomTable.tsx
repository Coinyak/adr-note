import React from 'react';
import type { AdrCase } from '../../types/adr';
import { KAERS_DRUG_ACTIONS, kpicUrl } from '../../constants/kaers';
import { formatDateInputValue, formatMeddraKoCode } from '../../utils/ruleEngine';
import { isEndBeforeStart, isPlaceholderText, isValidDrugDate, isYearlessPartialDate } from '../../domain/adrUpdate';
import { WrappedCellInput, WrappedCellSelect } from './A4Inputs';
import { SpanEvidenceChip } from '../emr/SpanEvidenceChip';
interface A4ConcomTableProps {
  curCase: AdrCase;
  onUpdateCase: (updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  onOpenSpan?: (spanId: string) => void;
}

export const A4ConcomTable: React.FC<A4ConcomTableProps> = ({ curCase, onUpdateCase, onOpenSpan }) => (
          <div className="a4-sec a4-sec-kaers" data-asec="concom">
            <div className="a4-sec-head">
              <div className="a4-sec-title">6. 병용의약품</div>
              <div className="a4-sec-tools">
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    onUpdateCase((p) => ({
                      ...p,
                      concomRows: [
                        ...p.concomRows,
                        { drug: '', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', note: '' },
                      ],
                    }))
                  }
                >
                  + 병용약 추가
                </button>
              </div>
            </div>
            <div className="tbl-scroll drug-table-container">
              <table className="a4-tight-tbl drug-table concom-table" style={{ minWidth: 900 }}>
                <thead>
                  <tr>
                    <th style={{ width: '17%' }}>병용의약품 (함량·경로)</th>
                    <th style={{ width: 52, textAlign: 'center' }} title="함량 또는 1회 투여량">용량</th>
                    <th style={{ width: 38, textAlign: 'center' }} title="1일 투여 횟수">횟수</th>
                    <th style={{ width: 46, textAlign: 'center' }} title="일 단위 간격 (1일 2회 → 0.5)">투여간격</th>
                    <th style={{ width: 86 }}>시작일</th>
                    <th style={{ width: 86 }}>종료일</th>
                    <th style={{ width: '13%' }}>투여 목적</th>
                    <th style={{ width: '16%', minWidth: 108 }}>투여 조치</th>
                    <th style={{ minWidth: 160 }}>비고 (감별 사유)</th>
                    <th style={{ width: 20 }} />
                  </tr>
                </thead>
                <tbody>
                  {curCase.concomRows.length === 0 ? (
                    <tr><td colSpan={10} style={{ color: 'var(--ink-muted)', textAlign: 'center' }}>없음</td></tr>
                  ) : (
                    curCase.concomRows.map((r, i) => {
                      const startPartial = isYearlessPartialDate(r.startDate);
                      const endPartial = isYearlessPartialDate(r.endDate);
                      const startInvalid = r.startDate.trim().length > 0 && !isValidDrugDate(r.startDate) && !startPartial;
                      const endInvalid = r.endDate.trim().length > 0 && !isValidDrugDate(r.endDate) && !endPartial;
                      const rangeInvalid = isEndBeforeStart(r.startDate, r.endDate);
                      const kpicTarget = !isPlaceholderText(r.kpicQuery || r.drug) ? (r.kpicQuery || r.drug).trim() : '';
                      return (
                      <tr key={i}>
                        <td data-label="병용의약품 (함량·경로)">
                          <WrappedCellInput

                            aria-label={`병용약명 ${i + 1}`}
                            className="cell-inp cell-inp-bold"
                            placeholder="병용약명 입력"
                            value={isPlaceholderText(r.drug) ? '' : r.drug}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({
                                ...p,
                                concomRows: p.concomRows.map((x, idx) =>
                                  idx === i ? { ...x, drug: v, kpicQuery: v.split(/[(\s]/)[0] } : x
                                ),
                              }));
                            }}
                          />
                          {kpicTarget && (
                            <a className="drug-kpic-link" href={kpicUrl(kpicTarget)} target="_blank" rel="noopener noreferrer">
                              약학정보원 ↗
                            </a>
                          )}
                          {r.evidenceSpans && r.evidenceSpans.length > 0 && (
                            <div className="span-evidence-list">
                              {r.evidenceSpans.map((ref, refIdx) => (
                                <SpanEvidenceChip key={`${ref.spanId}-${refIdx}`} spanId={ref.spanId} quote={ref.quote} onClick={onOpenSpan} />
                              ))}
                            </div>
                          )}
                        </td>
                        <td data-label="용량">
                          <WrappedCellInput

                            aria-label={`병용약 용량 ${i + 1}`}
                            className="cell-inp cell-inp-num"
                            placeholder="용량"
                            value={r.dose}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, dose: v } : x)) }));
                            }}
                          />
                          {r.doseNote && <div className="dose-sub">({r.doseNote})</div>}
                        </td>
                        <td data-label="횟수">
                          <WrappedCellInput

                            aria-label={`병용약 횟수 ${i + 1}`}
                            className="cell-inp cell-inp-num"
                            value={r.freq}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, freq: v } : x)) }));
                            }}
                          />
                        </td>
                        <td data-label="투여간격">
                          <WrappedCellInput

                            aria-label={`병용약 투여간격 ${i + 1}`}
                            className="cell-inp cell-inp-num"
                            value={r.interval}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, interval: v } : x)) }));
                            }}
                          />
                        </td>
                        <td data-label="시작일">
                          <input
                            aria-label={`병용약 시작일 ${i + 1}`}
                            className={`date-mask-inp ${startInvalid ? 'date-invalid' : startPartial ? 'date-partial' : ''}`}
                            inputMode="numeric"
                            maxLength={14}
                            placeholder="YYYY-MM-DD"
                            value={r.startDate}
                            onChange={(e) => {
                              const v = formatDateInputValue(e.target.value, r.startDate);
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, startDate: v } : x)) }));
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
                            aria-label={`병용약 종료일 ${i + 1}`}
                            className={`date-mask-inp ${endInvalid || rangeInvalid ? 'date-invalid' : endPartial ? 'date-partial' : ''}`}
                            inputMode="numeric"
                            maxLength={14}
                            placeholder=""
                            value={r.endDate}
                            onChange={(e) => {
                              const v = formatDateInputValue(e.target.value, r.endDate);
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, endDate: v } : x)) }));
                            }}
                          />
                          {endInvalid ? (
                            <div className="date-err-msg">날짜 오류</div>
                          ) : rangeInvalid ? (
                            <div className="date-err-msg">시작일 이전</div>
                          ) : endPartial ? (
                            <div className="date-warn-msg">연도 확인 필요</div>
                          ) : null}
                        </td>
                        <td data-label="투여 목적">
                          <WrappedCellInput

                            aria-label={`병용약 투여 목적 ${i + 1}`}
                            className="cell-inp cell-inp-bold"
                            placeholder="투여 목적 입력"
                            value={isPlaceholderText(r.indication) ? '' : r.indication}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, indication: v, ...(v.trim() !== x.indication.trim() ? { meddraCode: '' } : {}) } : x)) }));
                            }}
                          />
                          {r.meddraCode && (
                            <div className="meddra-sub-code">{formatMeddraKoCode(r.indication, r.meddraCode)}</div>
                          )}
                        </td>
                        <td data-label="투여 조치">
                          <WrappedCellSelect
                            aria-label={`병용약 투여 조치 ${i + 1}`}
                            className="cell-sel"
                            value={r.action}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, action: v } : x)) }));
                            }}
                          >
                            <option value="">선택 안 함</option>
                            {KAERS_DRUG_ACTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                          </WrappedCellSelect>
                        </td>
                        <td data-label="비고 (감별 사유)">
                          <WrappedCellInput

                            aria-label={`병용약 비고 ${i + 1}`}
                            className="cell-inp"
                            placeholder="감별 사유 입력"
                            value={r.note}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, note: v } : x)) }));
                            }}
                          />
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button type="button" className="tbl-del-btn" aria-label={`병용약 행 삭제 ${i + 1}`} onClick={() => onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.filter((_, idx) => idx !== i) }))}>×</button>
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
);
