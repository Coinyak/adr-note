import React from 'react';
import {
  CTCAE_MEDDRA_VERSION,
  CTCAE_VERSION,
  extractCtcaeGradeNumber,
} from '../../constants/ctcaeGuideline';
import { WHO_OFFICIAL_CATS } from '../../constants/kaers';
import type { AdrCase, EvalCheckState, EvalTab } from '../../types/adr';
import {
  buildDefaultCtcaeGrades,
  buildDefaultSaeItems,
  buildDefaultWhoChecks,
  cycleCheckState,
  extractWhoKey,
  formatKorSummary,
  formatNaranjoSummary,
  formatWhoLabelFromKey,
  normalizeWhoSelectValue,
  WHO_SELECT_OPTIONS,
} from '../../domain/evalChecklist';
import { resolveChecklistAnswerConflicts, type ChecklistAnswerConflict } from '../../domain/clinicalFactAuthority';
import { resolveEffectiveScaleSummary } from '../../domain/scaleTotal';
import { resolveScopedAnswerOverrides } from '../../workspace/clarificationApply';
import { listedPairEvals, pairKey, resolveRepresentativeRows } from '../../workspace/pairEvaluation';
import { checklistSlot, editableChecklistTargetPair, resolveModalChecklistItems, type ChecklistItemEditMeta } from '../../workspace/whoChoice';
import { CtcaeGuidelinePanel } from '../CtcaeGuidelinePanel';
import { WrittenTableFacts } from './WrittenTableFacts';

interface EvaluationModalProps {
  curCase: AdrCase;
  evalTab: EvalTab;
  setEvalTab: (tab: EvalTab) => void;
  onUpdateEvalSummary?: (patch: Partial<AdrCase['evalSummary']>, silent?: boolean, meta?: ChecklistItemEditMeta) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}

export const EvaluationModal: React.FC<EvaluationModalProps> = ({
  curCase, evalTab, setEvalTab, onUpdateEvalSummary, onToast, onClose,
}) => {
const whoChecks = curCase.evalSummary.whoChecks || buildDefaultWhoChecks(curCase);
        const targetPair = editableChecklistTargetPair(curCase.evalSummary.pairEvals);
        const targetPairKey = targetPair ? pairKey(targetPair.term, targetPair.drug) : undefined;
        const korItems = resolveModalChecklistItems(curCase, 'kor', targetPair);
        const naranjoItems = resolveModalChecklistItems(curCase, 'naranjo', targetPair);
        const ctcaeGrades = curCase.evalSummary.ctcaeGrades || buildDefaultCtcaeGrades(curCase);
        const saeItems = curCase.evalSummary.saeItems || buildDefaultSaeItems(curCase);
        const matchedWhoKey = extractWhoKey(curCase.evalSummary.who);
        const normalizedWho = normalizeWhoSelectValue(curCase.evalSummary.who);

        const renderBadge = (
          state: EvalCheckState,
          onClick: () => void,
          ariaLabel: string
        ) => {
          const sym = state === 'ok' ? '✓' : state === 'no' ? '✕' : '—';
          return (
            <button
              type="button"
              className={`chk-badge ${state} editable`}
              onClick={onClick}
              title="클릭하여 판정(✓ / ✕ / —) 직접 변경"
              aria-label={ariaLabel}
            >
              {sym}
            </button>
          );
        };

        const toggleWhoCheck = (catKey: string, idx: number) => {
          const cloned: typeof whoChecks = { ...whoChecks };
          const list = [...(cloned[catKey] || [])];
          const curItem = list[idx];
          if (!curItem) return;
          list[idx] = { ...curItem, state: cycleCheckState(curItem.state) };
          cloned[catKey] = list;
          // 방금 누른 범주만 본다. 전에 다 채운 다른 범주가 평가자가 바꾼 등급을 되돌리지 않는다.
          const fullOk = list.every((x) => x.state === 'ok');
          onUpdateEvalSummary?.({
            whoChecks: cloned,
            ...(fullOk ? { who: formatWhoLabelFromKey(catKey) } : {}),
          });
        };

        const updateWhoNote = (catKey: string, idx: number, note: string) => {
          const cloned: typeof whoChecks = { ...whoChecks };
          const list = [...(cloned[catKey] || [])];
          if (!list[idx]) return;
          list[idx] = { ...list[idx], note };
          cloned[catKey] = list;
          onUpdateEvalSummary?.({ whoChecks: cloned }, true);
        };

        const slotMeta = (label: string): ChecklistItemEditMeta => {
          const slot = checklistSlot(label);
          return { targetPairKey, editedSlots: slot !== null ? [slot] : undefined };
        };

        const toggleScoreItem = (kind: 'kor' | 'naranjo', idx: number) => {
          const list = (kind === 'kor' ? korItems : naranjoItems).map((item) => ({ ...item }));
          const target = list[idx];
          if (!target) return;
          const nextState = cycleCheckState(target.state);
          const nextScore =
            nextState === 'ok'
              ? (target.okScore ?? 1)
              : nextState === 'no'
                ? (target.noScore ?? 0)
                : 0;
          const { unanswered: _dropUnanswered, ...targetRest } = target;
          list[idx] = { ...targetRest, state: nextState, score: nextScore, locked: true };
          const meta = slotMeta(target.label);
          if (kind === 'kor') {
            onUpdateEvalSummary?.({ korItems: list, kor: formatKorSummary(list) }, false, meta);
          } else {
            onUpdateEvalSummary?.({ naranjoItems: list, naranjo: formatNaranjoSummary(list) }, false, meta);
          }
        };

        const updateScoreNote = (kind: 'kor' | 'naranjo', idx: number, note: string) => {
          const list = (kind === 'kor' ? korItems : naranjoItems).map((item) => ({ ...item }));
          if (!list[idx]) return;
          list[idx] = { ...list[idx], note, locked: true };
          const meta = slotMeta(list[idx].label);
          if (kind === 'kor') {
            onUpdateEvalSummary?.({ korItems: list }, true, meta);
          } else {
            onUpdateEvalSummary?.({ naranjoItems: list }, true, meta);
          }
        };

        const resolveAnswerConflict = (
          kind: 'kor' | 'naranjo',
          kindItems: typeof korItems,
          slot: number,
          mode: 'apply_answer' | 'keep_independent',
          conflict: ChecklistAnswerConflict,
        ) => {
          const list = kindItems.map((item) => {
            if (checklistSlot(item.label) !== slot) return { ...item };
            const { unanswered: _dropUnanswered, ...rest } = item;
            if (mode === 'apply_answer') {
              return { ...rest, state: conflict.correctionState, score: conflict.correctionScore, note: conflict.correctionNote, locked: true };
            }
            return { ...rest, state: conflict.keepState ?? rest.state, score: conflict.keepScore ?? rest.score, note: conflict.keepNote ?? rest.note, locked: true };
          });
          const meta: ChecklistItemEditMeta = { targetPairKey, editedSlots: [slot] };
          if (kind === 'kor') {
            onUpdateEvalSummary?.({ korItems: list, kor: formatKorSummary(list) }, false, meta);
          } else {
            onUpdateEvalSummary?.({ naranjoItems: list, naranjo: formatNaranjoSummary(list) }, false, meta);
          }
        };

        const toggleCtcaeGrade = (idx: number) => {
          const nextGrades = ctcaeGrades.map((g, i) => ({
            ...g,
            state: (i === idx ? 'ok' : 'no') as EvalCheckState,
          }));
          const picked = nextGrades[idx];
          const prevGrade = extractCtcaeGradeNumber(curCase.evalSummary.ctcae);
          const hasSae = saeItems.some((s) => s.state === 'ok');
          onUpdateEvalSummary?.({
            ctcaeGrades: nextGrades,
            ctcae: `CTCAE G${picked.grade} · ${hasSae ? '중대성(SAE) 검토' : '비중대'}`,
            ctcaeSource: 'manual',
            ...(prevGrade !== picked.grade ? { ctcaeReason: undefined } : {}),
          });
        };

        const toggleSaeItem = (idx: number) => {
          const nextSae = saeItems.map((s, i) =>
            i === idx ? { ...s, state: (s.state === 'ok' ? 'no' : 'ok') as EvalCheckState } : s
          );
          const activeGrade = ctcaeGrades.find((g) => g.state === 'ok')?.grade || 3;
          const prevGrade = extractCtcaeGradeNumber(curCase.evalSummary.ctcae);
          const hasSae = nextSae.some((s) => s.state === 'ok');
          onUpdateEvalSummary?.({
            saeItems: nextSae,
            ctcae: `CTCAE G${activeGrade} · ${hasSae ? '중대성(SAE) 검토' : '비중대'}`,
            ctcaeSource: 'manual',
            ...(prevGrade !== activeGrade ? { ctcaeReason: undefined } : {}),
          });
        };

        return (
          <div className="modal wide" data-testid="eval-checklist-modal">
            <div className="modal-head">
              <h3>인과성 · 중증도 판정</h3>
              <button type="button" className="icon-xs" onClick={onClose}>✕</button>
            </div>
            <div className="modal-tabs" role="tablist" aria-label="인과성 및 중증도 평가 도구">
              {(
                [
                  ['who', 'WHO-UMC'],
                  ['kor', '한국형 v2.0 (8항목)'],
                  ['naranjo', '나란조 (10항목)'],
                  ['ctcae', 'CTCAE / 법정 SAE'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={evalTab === k}
                  className={`m-tab ${evalTab === k ? 'active' : ''}`}
                  onClick={() => setEvalTab(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="modal-body">
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--ink-soft)',
                  background: 'var(--surface-sub)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '7px 10px',
                  marginBottom: 10,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                }}
              >
                <span>
                  각 <b style={{ color: 'var(--green)' }}>✓</b>/<b style={{ color: 'var(--red)' }}>✕</b>/<b>—</b> 배지를 눌러 직접 수정하고, 근거 문장도 바로 고칠 수 있습니다.
                </span>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    onUpdateEvalSummary?.({
                      whoLockedFor: undefined,
                      whoChecks: undefined,
                      korItems: undefined,
                      naranjoItems: undefined,
                      ctcaeGrades: undefined,
                      saeItems: undefined,
                    });
                    onToast('체크리스트를 기본 판정 상태로 복원했습니다.');
                  }}
                >
                  ↺ 초기 판정 복원
                </button>
              </div>

              {evalTab === 'who' && (
                <>
                  {onUpdateEvalSummary && (
                    <div className="card" style={{ marginBottom: 12 }}>
                      <div className="card-head">
                        <strong>수동 판정 조정</strong>
                        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>아래 표의 범주나 ✓/✕ 배지를 클릭해도 바로 반영됩니다</span>
                      </div>
                      <div className="two-col">
                        <label style={{ fontSize: 12 }}>
                          WHO-UMC 등급
                          <select
                            aria-label="WHO-UMC 수동 등급"
                            className="policy-select"
                            style={{ width: '100%', marginTop: 4 }}
                            value={normalizedWho}
                            onChange={(e) => onUpdateEvalSummary({ who: e.target.value })}
                          >
                            {WHO_SELECT_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        </label>
                        <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                          <span style={{ color: 'var(--ink-muted)', marginBottom: 4 }}>현재 판정 상태</span>
                          <span className="lit-role-tag" style={{ alignSelf: 'flex-start' }}>
                            현재 판정: {curCase.evalSummary.who}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  <WrittenTableFacts curCase={curCase} />

                  <table className="wide-tbl who-tbl">
                    <thead>
                      <tr>
                        <th style={{ width: '24%' }}>인과성 용어</th>
                        <th>공식 평가 기준 (✓/✕) · 본 사례 판정 사유 (옆 칸에서 바로 수정)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {WHO_OFFICIAL_CATS.map((cat) => {
                        const matched = matchedWhoKey === cat.key;
                        const checks = whoChecks[cat.key] || [];
                        return (
                          <tr
                            key={cat.key}
                            className={matched ? 'eval-cat-row matched' : 'eval-cat-row'}
                          >
                            <td>
                              <b>{cat.title}</b>
                              <div style={{ marginTop: 6 }}>
                                {matched ? (
                                  <span className="lit-role-tag">현재 판정 ✓</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    onClick={() => onUpdateEvalSummary?.({ who: formatWhoLabelFromKey(cat.key) })}
                                  >
                                    이 범주로 판정
                                  </button>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="crit-list">
                                {cat.items.map((txt, idx) => {
                                  const ch = checks[idx] || { state: 'na' as EvalCheckState, note: '' };
                                  return (
                                    <div key={txt} className="crit-item">
                                      {renderBadge(
                                        ch.state,
                                        () => toggleWhoCheck(cat.key, idx),
                                        `${cat.key} 기준 ${idx + 1} 판정`
                                      )}
                                      <span className="crit-text">{txt}</span>
                                      <div className="crit-note-wrap" data-value={ch.note}>
                                      <textarea
                                        rows={1}
                                        className="crit-note crit-note-side"
                                        aria-label={`${cat.key} 기준 ${idx + 1} 근거`}
                                        value={ch.note}
                                        placeholder="판정 사유 직접 입력…"
                                        title="클릭해 판정 사유를 직접 수정할 수 있습니다"
                                        onChange={(e) => updateWhoNote(cat.key, idx, e.target.value)}
                                      />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </>
              )}

              {(evalTab === 'kor' || evalTab === 'naranjo') && (() => {
                const isKor = evalTab === 'kor';
                const items = isKor ? korItems : naranjoItems;
                const summary = isKor
                  ? resolveEffectiveScaleSummary(targetPair ? targetPair.kor : curCase.evalSummary.kor, items, 'kor')
                  : resolveEffectiveScaleSummary(targetPair ? targetPair.naranjo : curCase.evalSummary.naranjo, items, 'naranjo');
                const guide = isKor
                  ? '한국형 v2.0 기준: 확실함 ≥12 · 상당히 확실함 6~11 · 가능함 2~5'
                  : 'Naranjo 기준: Definite ≥9 · Probable 5~8 · Possible 1~4';
                const repRows = resolveRepresentativeRows(curCase, listedPairEvals(curCase));
                const answerOverrides = repRows?.suspect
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
                      <strong>{summary.includes('평가불가') ? `${summary} — 투약 시점·중단 경과를 보완한 뒤 [자동 판정] 또는 [다시 리뷰]를 실행하세요` : `${summary} (${guide})`}</strong>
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
                          const slot = checklistSlot(item.label);
                          const conflict = slot !== null ? conflictBySlot.get(slot) : undefined;
                          return (
                          <tr key={item.label}>
                            <td style={{ textAlign: 'center' }}>
                              {renderBadge(
                                item.state,
                                () => toggleScoreItem(evalTab, idx),
                                `${item.label} 판정`
                              )}
                            </td>
                            <td><b>{item.label}</b></td>
                            <td><b>{item.unanswered ? '미응답' : item.score > 0 ? `+${item.score}점` : `${item.score}점`}</b></td>
                            <td>
                              <input
                                type="text"
                                className="crit-note"
                                aria-label={`${item.label} 근거`}
                                style={{ fontSize: 12, color: 'var(--ink)' }}
                                value={item.note}
                                placeholder="임상 근거 입력…"
                                onChange={(e) => updateScoreNote(evalTab, idx, e.target.value)}
                              />
                              {conflict && slot !== null && onUpdateEvalSummary && (
                                <div className="pair-who-note" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                                  <span>{conflict.message}</span>
                                  {isKor ? (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-xs"
                                        onClick={() => resolveAnswerConflict(evalTab, items, slot, 'keep_independent', conflict)}
                                      >
                                        감량 근거 반영 (+3)
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-xs"
                                        onClick={() => resolveAnswerConflict(evalTab, items, slot, 'apply_answer', conflict)}
                                      >
                                        호전 없음 정정 (-2)
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-xs"
                                        onClick={() => resolveAnswerConflict(evalTab, items, slot, 'apply_answer', conflict)}
                                      >
                                        답변 반영 (0점)
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-xs"
                                        onClick={() => resolveAnswerConflict(evalTab, items, slot, 'keep_independent', conflict)}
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
              })()}

              {evalTab === 'ctcae' && (
                <>
                  {onUpdateEvalSummary && (
                    <div className="card" style={{ marginBottom: 12 }}>
                      <div className="card-head">
                        <strong>CTCAE / 중대성(SAE) 직접 입력</strong>
                        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>아래 ✓ 배지를 클릭해도 바로 반영됩니다</span>
                      </div>
                      <label style={{ fontSize: 12, display: 'block' }}>
                        CTCAE ({CTCAE_VERSION}) / 중대성(SAE)
                        <input
                          aria-label="CTCAE 수동 입력"
                          className="field-inp"
                          style={{ width: '100%', marginTop: 4 }}
                          value={curCase.evalSummary.ctcae}
                          onChange={(e) => {
                            const nextValue = e.target.value;
                            const prevGrade = extractCtcaeGradeNumber(curCase.evalSummary.ctcae);
                            const nextGrade = extractCtcaeGradeNumber(nextValue);
                            onUpdateEvalSummary({
                              ctcae: nextValue,
                              ctcaeSource: 'manual',
                              ...(prevGrade !== nextGrade ? { ctcaeReason: undefined } : {}),
                            });
                          }}
                        />
                      </label>
                      {curCase.evalSummary.ctcaeReason && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-soft)', marginTop: 6 }}>
                          <b>판정 근거:</b> {curCase.evalSummary.ctcaeReason}
                        </div>
                      )}
                    </div>
                  )}

                  <details className="ctcae-guide-details">
                    <summary>CTCAE {CTCAE_VERSION} · 법정 SAE 가이드라인 보기</summary>
                    <CtcaeGuidelinePanel compact />
                  </details>

                  <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)', marginBottom: 6 }}>
                    1) CTCAE {CTCAE_VERSION} (2025.07 · {CTCAE_MEDDRA_VERSION}) 중증도 등급 비교 (✓ 클릭 시 해당 등급 선택)
                  </div>
                  <table className="wide-tbl" style={{ marginBottom: 12 }}>
                    <thead>
                      <tr>
                        <th style={{ width: '8%', textAlign: 'center' }}>해당</th>
                        <th style={{ width: '20%' }}>등급</th>
                        <th style={{ width: '36%' }}>공식 정의</th>
                        <th>본 사례 근거 (클릭 시 수정)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ctcaeGrades.map((g, idx) => (
                        <tr key={g.grade} className={g.state === 'ok' ? 'eval-cat-row matched' : 'eval-cat-row'}>
                          <td style={{ textAlign: 'center' }}>
                            {renderBadge(g.state, () => toggleCtcaeGrade(idx), `${g.label} 선택`)}
                          </td>
                          <td><b>{g.label}</b></td>
                          <td>{g.definition}</td>
                          <td>
                            <input
                              type="text"
                              className="crit-note"
                              aria-label={`${g.label} 근거`}
                              style={{ fontSize: 12, color: 'var(--ink)' }}
                              value={g.note}
                              placeholder="근거 메모 입력…"
                              onChange={(e) => {
                                const nextGrades = ctcaeGrades.map((item, i) =>
                                  i === idx ? { ...item, note: e.target.value } : item
                                );
                                onUpdateEvalSummary?.({ ctcaeGrades: nextGrades }, true);
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)', marginBottom: 6 }}>
                    2) 약사법·식약처 법정 중대한 이상사례(SAE) 5대 기준
                  </div>
                  <table className="wide-tbl">
                    <thead>
                      <tr>
                        <th style={{ width: '8%', textAlign: 'center' }}>해당</th>
                        <th style={{ width: '35%' }}>법정 중대성 기준</th>
                        <th>본 사례 검토 결과 (클릭 시 수정)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {saeItems.map((s, idx) => (
                        <tr key={s.label}>
                          <td style={{ textAlign: 'center' }}>
                            {renderBadge(s.state, () => toggleSaeItem(idx), `${s.label} 해당 여부`)}
                          </td>
                          <td><b>{s.label}</b></td>
                          <td>
                            <input
                              type="text"
                              className="crit-note"
                              aria-label={`${s.label} 근거`}
                              style={{ fontSize: 12, color: 'var(--ink)' }}
                              value={s.note}
                              placeholder="검토 결과 입력…"
                              onChange={(e) => {
                                const nextSae = saeItems.map((item, i) =>
                                  i === idx ? { ...item, note: e.target.value } : item
                                );
                                onUpdateEvalSummary?.({ saeItems: nextSae }, true);
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
        );
};
