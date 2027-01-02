import React from 'react';
import { WHO_OFFICIAL_CATS } from '../../constants/kaers';
import type { AdrCase, EvalCheckState, EvalTab } from '../../types/adr';
import {
  buildDefaultCtcaeGrades,
  buildDefaultSaeItems,
  buildDefaultWhoChecks,
  cycleCheckState,
  extractWhoKey,
  formatWhoLabelFromKey,
  normalizeWhoSelectValue,
  WHO_SELECT_OPTIONS,
} from '../../domain/evalChecklist';
import type { ChecklistAnswerConflict } from '../../domain/clinicalFactAuthority';
import {
  checklistSlot,
  findUniqueEditablePair,
  resolveChecklistPresentation,
  type ChecklistEditTarget,
  type ChecklistItemEditMeta,
  type ChecklistScale,
} from '../../workspace/whoChoice';
import { gradeText } from '../../domain/gradeStatus';
import { EvaluationChecklistTab } from './EvaluationChecklistTab';
import { EvaluationCtcaeTab } from './EvaluationCtcaeTab';
import { WrittenTableFacts } from './WrittenTableFacts';

interface EvaluationModalProps {
  curCase: AdrCase;
  evalTab: EvalTab;
  setEvalTab: (tab: EvalTab) => void;
  onUpdateEvalSummary?: (patch: Partial<AdrCase['evalSummary']>, silent?: boolean, meta?: ChecklistItemEditMeta) => void;
  onToast?: (msg: string) => void;
  onClose: () => void;
}

export const EvaluationModal: React.FC<EvaluationModalProps> = ({
  curCase, evalTab, setEvalTab, onUpdateEvalSummary, onClose,
}) => {
const [targetOverrides, setTargetOverrides] = React.useState<
          Partial<Record<ChecklistScale, { caseId: string; target: ChecklistEditTarget }>>
        >({});
        const whoChecks = curCase.evalSummary.whoChecks || buildDefaultWhoChecks(curCase);
        const activeOverride = (scale: ChecklistScale): ChecklistEditTarget | undefined => {
          const saved = targetOverrides[scale];
          if (!saved || saved.caseId !== curCase.id) return undefined;
          return saved.target;
        };
        const selected = evalTab === 'kor' || evalTab === 'naranjo' ? activeOverride(evalTab) : undefined;
        const targetMissing = selected?.kind === 'pair' &&
          !findUniqueEditablePair(curCase.evalSummary.pairEvals, selected.pairKey);
        const pinTarget = (scale: ChecklistScale, target: ChecklistEditTarget) => {
          setTargetOverrides((prev) => ({
            ...prev,
            [scale]: { caseId: curCase.id, target },
          }));
        };
        const korPresentation = resolveChecklistPresentation(curCase, 'kor', activeOverride('kor'));
        const naranjoPresentation = resolveChecklistPresentation(curCase, 'naranjo', activeOverride('naranjo'));
        const targetScopeKeyOf = (target: ChecklistEditTarget) => (
          target.kind === 'pair' ? `${curCase.id}:pair:${target.pairKey}` : `${curCase.id}:case`
        );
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

        const toggleScoreItem = (kind: ChecklistScale, idx: number) => {
          const presentation = kind === 'kor' ? korPresentation : naranjoPresentation;
          const target = presentation.items[idx];
          const slot = target ? checklistSlot(target.label, kind) : null;
          if (!target || slot === null) return;
          pinTarget(kind, presentation.target);
          const nextState = cycleCheckState(target.state);
          const nextScore =
            nextState === 'ok'
              ? (target.okScore ?? 1)
              : nextState === 'no'
                ? (target.noScore ?? 0)
                : 0;
          onUpdateEvalSummary?.({}, false, {
            caseId: curCase.id,
            target: presentation.target,
            editedSlots: [slot],
            action: { kind: 'badge', scale: kind, slot, state: nextState, score: nextScore },
          });
        };

        const updateScoreNote = (kind: ChecklistScale, idx: number, note: string) => {
          const presentation = kind === 'kor' ? korPresentation : naranjoPresentation;
          const target = presentation.items[idx];
          const slot = target ? checklistSlot(target.label, kind) : null;
          if (!target || slot === null) return;
          pinTarget(kind, presentation.target);
          onUpdateEvalSummary?.({}, true, {
            caseId: curCase.id,
            target: presentation.target,
            editedSlots: [slot],
            action: { kind: 'note', scale: kind, slot, note },
          });
        };

        const resolveAnswerConflict = (
          kind: ChecklistScale,
          slot: number,
          mode: 'apply_answer' | 'keep_independent',
          conflict: ChecklistAnswerConflict,
        ) => {
          const presentation = kind === 'kor' ? korPresentation : naranjoPresentation;
          const currentItem = presentation.items.find((item) => checklistSlot(item.label, kind) === slot);
          pinTarget(kind, presentation.target);
          const state = mode === 'apply_answer'
            ? conflict.correctionState
            : (conflict.keepState ?? currentItem?.state ?? 'na');
          const score = mode === 'apply_answer'
            ? conflict.correctionScore
            : (conflict.keepScore ?? currentItem?.score ?? 0);
          const note = mode === 'apply_answer'
            ? conflict.correctionNote
            : (conflict.keepNote ?? currentItem?.note ?? '');
          onUpdateEvalSummary?.({}, false, {
            caseId: curCase.id,
            target: presentation.target,
            editedSlots: [slot],
            action: { kind: 'answer_conflict', scale: kind, slot, state, score, note },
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
                {(() => {
                  if (targetMissing) return null;
                  const resetConfig = evalTab === 'who'
                    ? {
                      label: '↺ WHO-UMC 복원',
                      ariaLabel: 'WHO-UMC 초기 판정 복원',
                      onClick: () => onUpdateEvalSummary?.(
                        { whoLockedFor: undefined, whoChecks: undefined },
                        false,
                        { caseId: curCase.id, toastMessage: 'WHO-UMC 판정을 초기 상태로 복원했습니다.' },
                      ),
                    }
                    : evalTab === 'kor'
                      ? {
                        label: '↺ 한국형 복원',
                        ariaLabel: '한국형 초기 판정 복원',
                        onClick: () => {
                          pinTarget('kor', korPresentation.target);
                          onUpdateEvalSummary?.(
                            {},
                            false,
                            {
                              caseId: curCase.id,
                              target: korPresentation.target,
                              resetScale: 'kor',
                              action: { kind: 'reset', scale: 'kor' },
                              toastMessage: `${korPresentation.targetLabel} 한국형 v2.0 판정을 복원했습니다.`,
                            },
                          );
                        },
                      }
                      : evalTab === 'naranjo'
                        ? {
                          label: '↺ 나란조 복원',
                          ariaLabel: '나란조 초기 판정 복원',
                          onClick: () => {
                            pinTarget('naranjo', naranjoPresentation.target);
                            onUpdateEvalSummary?.(
                              {},
                              false,
                              {
                                caseId: curCase.id,
                                target: naranjoPresentation.target,
                                resetScale: 'naranjo',
                                action: { kind: 'reset', scale: 'naranjo' },
                                toastMessage: `${naranjoPresentation.targetLabel} 나란조 판정을 복원했습니다.`,
                              },
                            );
                          },
                        }
                        : {
                          label: '↺ CTCAE · SAE 복원',
                          ariaLabel: 'CTCAE · SAE 초기 판정 복원',
                          onClick: () => onUpdateEvalSummary?.(
                            { ctcaeGrades: undefined, saeItems: undefined },
                            false,
                            { caseId: curCase.id, toastMessage: 'CTCAE · SAE 체크리스트를 초기 상태로 복원했습니다.' },
                          ),
                        };
                  return (
                    <button
                      type="button"
                      className="btn-xs"
                      aria-label={resetConfig.ariaLabel}
                      onClick={resetConfig.onClick}
                    >
                      {resetConfig.label}
                    </button>
                  );
                })()}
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
                            현재 판정: {gradeText(curCase.evalSummary.who, curCase.evalSummary.aiReview)}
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
                if (targetMissing) return <p>편집 대상이 표에서 사라졌거나 구분되지 않습니다. 평가창을 다시 열어 주세요.</p>;
                const presentation = evalTab === 'kor' ? korPresentation : naranjoPresentation;
                return (
                  <EvaluationChecklistTab
                    curCase={curCase}
                    evalTab={evalTab}
                    items={presentation.items}
                    summary={gradeText(presentation.summary, curCase.evalSummary.aiReview)}
                    target={presentation.target}
                    targetPair={presentation.targetPair}
                    targetScopeKey={targetScopeKeyOf(presentation.target)}
                    targetLabel={presentation.targetLabel}
                    canSwitchScope={presentation.canSwitchScope}
                    switchPair={presentation.switchPair}
                    onSelectTarget={(nextTarget) => pinTarget(evalTab, nextTarget)}
                    canEdit={Boolean(onUpdateEvalSummary)}
                    renderBadge={renderBadge}
                    onToggleScoreItem={toggleScoreItem}
                    onUpdateScoreNote={updateScoreNote}
                    onResolveAnswerConflict={resolveAnswerConflict}
                  />
                );
              })()}

              {evalTab === 'ctcae' && (
                <EvaluationCtcaeTab
                  curCase={curCase}
                  ctcaeGrades={ctcaeGrades}
                  saeItems={saeItems}
                  renderBadge={renderBadge}
                  onUpdateEvalSummary={onUpdateEvalSummary}
                />
              )}
            </div>
          </div>
        );
};
