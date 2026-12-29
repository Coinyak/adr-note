import React, { useState } from 'react';
import { sameAsLlt } from '../../utils/lltNames';

export function WrappedCellInput(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  return (
    <span className="cell-wrap" data-value={props.value || props.placeholder || ''}>
      <textarea {...props} rows={1} />
    </span>
  );
}

/**
 * 공식 한글 LLT명과 코드를 함께 보여 주는 칸. 적힌 말과 이름이 같으면 `고혈압(10020772)` 한 줄로 보이고, 누르면 적힌 말만 남아 고칠 수 있다.
 * 이름이 다르면 적힌 말 아래에 `구역(10028813)`처럼 따로 적는다.
 */
export function LltCellInput({ value, llt, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string; llt: string }) {
  const [editing, setEditing] = useState(false);
  const same = Boolean(llt) && sameAsLlt(value, llt);
  return (
    <>
      <WrappedCellInput {...props} value={same && !editing ? llt : value} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} />
      {llt && !same && <div className="meddra-sub-code">{llt}</div>}
    </>
  );
}

/** 선택지 밖의 값(AI가 쓴 문구)은 그대로 고른 상태로 보여 준다. 선택지를 고르면 바뀐다. */
export function WrappedCellSelect({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { value: string }) {
  const listed = React.Children.toArray(children).some((child) => React.isValidElement<{ value?: string }>(child) && child.props.value === props.value);
  return (
    <span className="cell-select-wrap">
      <span className="cell-select-text" aria-hidden="true">{props.value}</span>
      <select {...props}>
        {children}
        {props.value && !listed && <option value={props.value}>{props.value}</option>}
      </select>
    </span>
  );
}
