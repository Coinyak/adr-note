import React from 'react';

export function WrappedCellInput(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  return (
    <span className="cell-wrap" data-value={props.value || props.placeholder || ''}>
      <textarea {...props} rows={1} />
    </span>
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
