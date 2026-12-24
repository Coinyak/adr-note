import { useEffect, useRef } from 'react';
import { QUICK_RULE_CHIPS } from '../../constants/kaers';
import { isImeComposing } from '../modals/settings/settingsUtils';
import type { RuleQuestion } from './useCommonRuleEditor';

function RuleReplaceQuestion({ question }: { question: RuleQuestion }) {
  return (
    <div className="rule-question" role="group" aria-label="어긋나는 규칙 확인">
      <div role="alert">
        <strong>기존 규칙과 어긋납니다. 어느 규칙을 쓸까요?</strong>
        <div>새 규칙: {question.text}</div>
        {question.replaced.map((rule) => <div key={rule}>기존 규칙: {rule}</div>)}
        <p>새 규칙을 쓰면 기존 규칙은 목록에 남지만 적용되지 않습니다.</p>
      </div>
      <div className="rule-question-actions">
        <button type="button" className="btn-xs primary" onClick={question.useNew}>새 규칙 사용</button>
        <button type="button" className="btn-xs" onClick={question.keepOld}>기존 규칙 유지</button>
      </div>
    </div>
  );
}

/** 공통 규칙 입력칸과 예시 버튼. 기존 규칙과 어긋나면 바로 아래에서 묻는다. */
export function CommonRuleInput({ value, onChange, onAdd, placeholder, addLabel, question }: {
  value: string;
  onChange: (value: string) => void;
  onAdd: (text: string) => void;
  placeholder: string;
  addLabel: string;
  question: RuleQuestion | null;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wasAsking = useRef(false);

  useEffect(() => {
    // 답을 고르면 누른 버튼이 사라지므로, 갈 곳을 잃은 초점을 입력칸으로 돌린다.
    if (wasAsking.current && !question && document.activeElement === document.body) inputRef.current?.focus();
    wasAsking.current = Boolean(question);
  }, [question]);

  return (
    <>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          ref={inputRef}
          className="field-inp"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isImeComposing(e)) {
              e.preventDefault();
              onAdd(value);
            }
          }}
        />
        <button type="button" className="btn-primary-sm" onClick={() => onAdd(value)}>{addLabel}</button>
      </div>
      {question && <RuleReplaceQuestion question={question} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        {QUICK_RULE_CHIPS.map((chip) => (
          <button key={chip} type="button" className="custom-rule-chip" onClick={() => onAdd(chip)}>+ {chip}</button>
        ))}
      </div>
    </>
  );
}
