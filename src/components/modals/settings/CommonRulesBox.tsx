import { excludedCustomRuleIds } from '../../../domain/governance/ruleReplacement';
import type { ReportConfig } from '../../../types/adr';
import { CommonRuleInput } from '../../rules/CommonRuleInput';
import type { EvaluationSettingsState } from './useEvaluationSettingsState';

/** 모든 보고서에 쓰는 공통 규칙을 넣고 고치는 상자. 저장과 질문은 state.commonRules가 맡는다. */
export function CommonRulesBox({ state, reportConfig, onToast }: {
  state: EvaluationSettingsState;
  reportConfig: ReportConfig;
  onToast: (message: string) => void;
}) {
  const { commonRules } = state;
  const excludedIds = excludedCustomRuleIds(reportConfig);
  const closeEditor = () => {
    state.setEditingRuleId(null);
    state.setEditingRuleText('');
  };
  return (
    <div className="cfg-box" style={{ background: 'var(--accent-soft)' }}>
      <h4>공통 작성 규칙</h4>
      <p style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.5, margin: '0 0 6px' }}>
        평가 방식과 상관없이 모든 보고서에 적용됩니다.
      </p>
      <CommonRuleInput
        value={state.ruleInput}
        onChange={state.setRuleInput}
        onAdd={state.addCustomRule}
        placeholder="예: 검토의견에 WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라"
        addLabel="+ 규칙 추가"
        question={commonRules.question}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {reportConfig.customRules.map((rule) => {
          const status = !rule.enabled ? '대기' : excludedIds.has(rule.id) ? '제외됨' : '적용중';
          return (
            <div key={rule.id} className="custom-rule-row">
              <input
                type="checkbox"
                checked={rule.enabled}
                onChange={(e) => commonRules.setEnabled(rule, e.target.checked)}
              />
              {state.editingRuleId === rule.id ? (
                <>
                  <input
                    ref={state.ruleEditInputRef}
                    className="field-inp custom-rule-text"
                    aria-label="작성 규칙 수정"
                    value={state.editingRuleText}
                    onChange={(e) => state.setEditingRuleText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-xs primary"
                    aria-label="규칙 수정 저장"
                    disabled={!state.editingRuleText.trim()}
                    onClick={() => commonRules.edit(rule, state.editingRuleText.trim(), {
                      onSaved: () => {
                        closeEditor();
                        onToast('작성 규칙을 수정했습니다.');
                      },
                      onKept: () => state.ruleEditInputRef.current?.focus(),
                    })}
                  >
                    저장
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    aria-label="규칙 수정 취소"
                    onClick={() => {
                      commonRules.dismissQuestion();
                      closeEditor();
                    }}
                  >
                    취소
                  </button>
                </>
              ) : (
                <>
                  <span className="custom-rule-text">{rule.text}</span>
                  <button
                    ref={(element) => { state.ruleEditButtonRefs.current.set(rule.id, element); }}
                    type="button"
                    className="btn-xs"
                    aria-label={`${rule.text} 수정`}
                    onClick={() => {
                      state.ruleEditReturnFocusRef.current = rule.id;
                      state.setEditingRuleId(rule.id);
                      state.setEditingRuleText(rule.text);
                    }}
                  >
                    수정
                  </button>
                </>
              )}
              <span className={`lit-role-tag ${status === '적용중' ? '' : 'concom'}`}>{status}</span>
              <button type="button" className="tbl-del-btn" onClick={() => commonRules.remove(rule)}>×</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
