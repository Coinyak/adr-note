import React, { useEffect, useRef, useState } from 'react';
import { previewPhiMaskSafe } from '../services/tauriBridge';
import type { PhiMaskResult } from '../types/adr';
import { previewPhiMaskLocal } from '../utils/phiMask';

export interface PhiConfirmModalProps {
  mode: 'confirm' | 'preview';
  actionLabel?: string;
  providerLabel?: string;
  text: string;
  patientNames: string[];
  initialExtraTerms?: string[];
  onCancel: () => void;
  onConfirm?: (extraMaskTerms: string[]) => void;
}

export const PhiConfirmModal: React.FC<PhiConfirmModalProps> = ({
  mode,
  actionLabel,
  providerLabel,
  text,
  patientNames,
  initialExtraTerms = [],
  onCancel,
  onConfirm,
}) => {
  const [extraTerms, setExtraTerms] = useState<string[]>(initialExtraTerms);
  const [termInput, setTermInput] = useState('');
  const [preview, setPreview] = useState<PhiMaskResult>(() =>
    previewPhiMaskLocal(text, patientNames, initialExtraTerms)
  );
  const [showMaskedText, setShowMaskedText] = useState(true);
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = ++seqRef.current;
    setPreview(previewPhiMaskLocal(text, patientNames, extraTerms));
    void previewPhiMaskSafe({ text, patientNames, extraTerms }).then((res) => {
      if (seq === seqRef.current) setPreview(res);
    });
  }, [text, patientNames, extraTerms]);

  const addExtraTerm = () => {
    const trimmed = termInput.trim();
    if (Array.from(trimmed).length < 2) return;
    if (!extraTerms.includes(trimmed)) {
      setExtraTerms((prev) => [...prev, trimmed]);
    }
    setTermInput('');
  };

  const removeExtraTerm = (term: string) => {
    setExtraTerms((prev) => prev.filter((item) => item !== term));
  };

  const totalCount = preview.items.reduce((sum, item) => sum + item.count, 0);

  return (
    <div
      className="modal-backdrop open"
      style={{ zIndex: 105 }}
      data-testid="phi-confirm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="phi-confirm-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="modal wide">
        <div className="modal-head">
          <h3 id="phi-confirm-modal-title">
            {mode === 'confirm' ? '전송 전 개인정보 마스킹 확인' : '현재 보고서 마스킹 미리보기'}
          </h3>
          <button type="button" className="icon-xs" aria-label="마스킹 확인 창 닫기" onClick={onCancel}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div
            className="cfg-box"
            style={{ background: 'var(--accent-soft)', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>
                외부 AI로 전송되기 전에 로컬에서 아래 개인정보가 가명 토큰으로 자동 치환됩니다.
              </span>
              {(actionLabel || providerLabel) && (
                <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                  {[actionLabel, providerLabel].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
            <span className="provider-badge ok">
              {preview.items.length > 0
                ? `감지 항목 ${preview.items.length}건 · 총 ${totalCount}곳 치환`
                : '감지된 개인정보 패턴이 없습니다.'}
            </span>
          </div>

          <div className="cfg-box">
            <h4>치환 대상 목록</h4>
            {preview.items.length > 0 ? (
              <div style={{ maxHeight: 190, overflowY: 'auto' }}>
                <table className="wide-tbl">
                  <thead>
                    <tr>
                      <th>항목</th>
                      <th>원문 값</th>
                      <th>치환 토큰</th>
                      <th>횟수</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.items.map((item) => (
                      <tr key={item.token}>
                        <td>{item.label}</td>
                        <td><code>{item.original}</code></td>
                        <td><strong>{item.token}</strong></td>
                        <td>{item.count}회</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                감지된 개인정보 패턴이 없습니다. 아래 입력칸에서 병원명·담당자명 등을 추가로 가릴 수 있습니다.
              </div>
            )}
          </div>

          <div className="cfg-box">
            <h4>추가로 가릴 단어</h4>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="text"
                className="field-inp"
                aria-label="추가로 가릴 단어"
                placeholder="예: 병원명, 부서명, 의료진 성명 (2자 이상)"
                value={termInput}
                onChange={(e) => setTermInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !(e.nativeEvent.isComposing || e.keyCode === 229)) {
                    e.preventDefault();
                    addExtraTerm();
                  }
                }}
              />
              <button
                type="button"
                className="btn-primary-sm"
                disabled={Array.from(termInput.trim()).length < 2}
                onClick={addExtraTerm}
              >
                추가
              </button>
            </div>
            {extraTerms.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                {extraTerms.map((term) => (
                  <span
                    key={term}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 8px',
                      borderRadius: 99,
                      background: 'var(--panel)',
                      border: '1px solid var(--border)',
                      fontSize: 11.5,
                    }}
                  >
                    <span>{term}</span>
                    <button
                      type="button"
                      className="icon-xs"
                      aria-label={`${term} 마스킹 제거`}
                      onClick={() => removeExtraTerm(term)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="cfg-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h4 style={{ marginBottom: 0 }}>마스킹된 본문 미리보기</h4>
              <button
                type="button"
                className="btn-xs"
                onClick={() => setShowMaskedText((prev) => !prev)}
              >
                {showMaskedText ? '접기' : '펼치기'}
              </button>
            </div>
            {showMaskedText && (
              <pre
                style={{
                  margin: 0,
                  maxHeight: 180,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontSize: 11.5,
                  lineHeight: 1.55,
                  padding: 10,
                  borderRadius: 7,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--ink)',
                }}
              >
                {preview.maskedText || '미리볼 본문이 없습니다.'}
              </pre>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            {mode === 'confirm' ? (
              <>
                <button type="button" className="btn-xs" onClick={onCancel}>
                  취소
                </button>
                <button
                  type="button"
                  className="btn-primary-sm"
                  onClick={() => onConfirm?.(extraTerms)}
                >
                  마스킹 적용 후 전송
                </button>
              </>
            ) : (
              <button type="button" className="btn-primary-sm" onClick={onCancel}>
                닫기
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
