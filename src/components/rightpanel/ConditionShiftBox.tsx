import React from 'react';
import type { AdrCase } from '../../types/adr';
import { resolveConditionsForDisplay } from '../../domain/conditionDisplay';
import { deriveCaseFactsWithSources } from '../../workspace/scopedFactAuthority';

/** 판단 기준별 변동 조건 박스. 현재 화면의 대표 WHO-UMC 등급과 일치하도록 표시한다. */
export const ConditionShiftBox: React.FC<{ curCase: AdrCase }> = ({ curCase }) => {
  const conditions = (curCase.evalSummary.conditions?.length ?? 0) > 0
    ? resolveConditionsForDisplay(curCase, deriveCaseFactsWithSources(curCase)?.facts ?? null)
    : [];
  if (conditions.length === 0) return null;
  return (
    <div className="cond-box">
      <div className="cond-title">판단 기준별 변동 조건 ({conditions.length}건)</div>
      <div className="cond-list">
        {conditions.map((cd) => (
          <div key={cd.term} className="cond-item">
            <div className="cond-trigger">
              <span className="term-tip" title={cd.tip}>{cd.term}</span>
              <span className="cond-trigger-suffix"> 적용 시</span>
            </div>
            <div className="cond-result">→ <b>{cd.result}</b></div>
            {cd.tip && <div className="cond-tip-text">{cd.tip}</div>}
          </div>
        ))}
      </div>
    </div>
  );
};
