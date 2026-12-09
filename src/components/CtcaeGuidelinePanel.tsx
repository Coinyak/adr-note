import React from 'react';
import {
  CTCAE_MEDDRA_VERSION,
  CTCAE_OFFICIAL_URL,
  CTCAE_RELEASE_DATE,
  CTCAE_V6_COMMON_ADR_EXAMPLES,
  CTCAE_V6_GENERAL_GRADES,
  CTCAE_V6_KEY_CHANGES,
  CTCAE_VERSION,
  SAE_STATUTORY_CRITERIA,
} from '../constants/ctcaeGuideline';

interface CtcaeGuidelinePanelProps {
  compact?: boolean;
}

export const CtcaeGuidelinePanel: React.FC<CtcaeGuidelinePanelProps> = ({ compact = false }) => (
  <div className={`ctcae-guide-panel${compact ? ' is-compact' : ''}`} data-testid="ctcae-guideline-panel">
    <div className="ctcae-guide-head">
      <div className="ctcae-guide-badges">
        <span className="ctcae-ver-pill">NCI CTCAE {CTCAE_VERSION}</span>
        <span className="ctcae-meta-chip">발표 {CTCAE_RELEASE_DATE}</span>
        <span className="ctcae-meta-chip">{CTCAE_MEDDRA_VERSION} 연계</span>
      </div>
      <a
        href={CTCAE_OFFICIAL_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="ctcae-guide-link"
      >
        NCI CTEP 공식 기준 ↗
      </a>
    </div>

    <div className="ctcae-guide-block">
      <h4>Grade 1–5 일반 중증도 기준 (CTCAE {CTCAE_VERSION})</h4>
      <table className="wide-tbl ctcae-guide-tbl">
        <thead>
          <tr>
            <th style={{ width: '24%' }}>등급</th>
            <th>판정 기준</th>
          </tr>
        </thead>
        <tbody>
          {CTCAE_V6_GENERAL_GRADES.map((row) => (
            <tr key={row.grade}>
              <td>
                <b>{row.label}</b>
                <div className="ctcae-en-sub">{row.englishLabel}</div>
              </td>
              <td>{row.definition}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    <div className="ctcae-guide-block">
      <h4>v5.0 → {CTCAE_VERSION} 주요 변경 요약</h4>
      <ul className="ctcae-change-list">
        {CTCAE_V6_KEY_CHANGES.map((item) => (
          <li key={item.title}>
            <b>{item.title}:</b> {item.detail}
          </li>
        ))}
      </ul>
    </div>

    {!compact && (
      <div className="ctcae-guide-block">
        <h4>다빈도 이상사례 참고 기준 ({CTCAE_VERSION})</h4>
        <div className="tbl-scroll">
          <table className="wide-tbl ctcae-guide-tbl">
            <thead>
              <tr>
                <th>이상사례</th>
                <th>G1</th>
                <th>G2</th>
                <th>G3</th>
                <th>G4</th>
              </tr>
            </thead>
            <tbody>
              {CTCAE_V6_COMMON_ADR_EXAMPLES.map((row) => (
                <tr key={row.term}>
                  <td><b>{row.term}</b></td>
                  <td>{row.g1}</td>
                  <td>{row.g2}</td>
                  <td>{row.g3}</td>
                  <td>{row.g4}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )}

    <div className="ctcae-guide-block">
      <h4>약사법 · 식약처 법정 중대한 이상사례(SAE) 5대 기준</h4>
      <ul className="ctcae-change-list">
        {SAE_STATUTORY_CRITERIA.map((item) => (
          <li key={item.label}>
            <b>{item.label}:</b> {item.detail}
          </li>
        ))}
      </ul>
    </div>
  </div>
);
