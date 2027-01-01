import React from 'react';
import {
  CTCAE_MEDDRA_VERSION,
  CTCAE_VERSION,
  extractCtcaeGradeNumber,
} from '../../constants/ctcaeGuideline';
import type { AdrCase, CtcaeGradeCheck, EvalCheckState, SaeCriterionCheck } from '../../types/adr';
import type { ChecklistItemEditMeta } from '../../workspace/whoChoice';
import { CtcaeGuidelinePanel } from '../CtcaeGuidelinePanel';

interface EvaluationCtcaeTabProps {
  curCase: AdrCase;
  ctcaeGrades: CtcaeGradeCheck[];
  saeItems: SaeCriterionCheck[];
  renderBadge: (state: EvalCheckState, onClick: () => void, ariaLabel: string) => React.ReactNode;
  onUpdateEvalSummary?: (patch: Partial<AdrCase['evalSummary']>, silent?: boolean, meta?: ChecklistItemEditMeta) => void;
}

export const EvaluationCtcaeTab: React.FC<EvaluationCtcaeTabProps> = ({
  curCase,
  ctcaeGrades,
  saeItems,
  renderBadge,
  onUpdateEvalSummary,
}) => {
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
    const nextSae = saeItems.map((s, i) => (
      i === idx ? { ...s, state: (s.state === 'ok' ? 'no' : 'ok') as EvalCheckState } : s
    ));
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
                    const nextGrades = ctcaeGrades.map((item, i) => (
                      i === idx ? { ...item, note: e.target.value } : item
                    ));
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
                    const nextSae = saeItems.map((item, i) => (
                      i === idx ? { ...item, note: e.target.value } : item
                    ));
                    onUpdateEvalSummary?.({ saeItems: nextSae }, true);
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
};
