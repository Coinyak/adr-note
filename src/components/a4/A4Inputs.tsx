import React from 'react';

export function WrappedCellInput(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  return (
    <span className="cell-wrap" data-value={props.value || props.placeholder || ''}>
      <textarea {...props} rows={1} />
    </span>
  );
}

export function WrappedCellSelect(props: React.SelectHTMLAttributes<HTMLSelectElement> & { value: string }) {
  return (
    <span className="cell-select-wrap">
      <span className="cell-select-text" aria-hidden="true">{props.value}</span>
      <select {...props} />
    </span>
  );
}
