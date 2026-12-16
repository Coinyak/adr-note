import React, { useEffect, useRef, useState } from 'react';

import { previewPhiMaskSafe } from '../services/tauri/ai';
import type { PhiMaskResult, StructuredPhiTerm } from '../types/adr';
import { getCanvas2dContext } from '../utils/aiEffects';
import { previewPhiMaskLocal } from '../utils/phiMask';

export interface RedactRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ImageRedactor: React.FC<{
  index: number;
  src: string;
  rects: RedactRect[];
  onChangeRects: (next: RedactRect[]) => void;
  onImageLoaded: (img: HTMLImageElement | null) => void;
}> = ({ index, src, rects, onChangeRects, onImageLoaded }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const [draftRect, setDraftRect] = useState<RedactRect | null>(null);
  const [loaded, setLoaded] = useState(false);

  const drawCanvas = (activeDraft: RedactRect | null) => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !img.naturalWidth || !img.naturalHeight) return;
    const maxW = 460;
    const scale = Math.min(1, maxW / img.naturalWidth);
    const width = Math.max(120, Math.round(img.naturalWidth * scale));
    const height = Math.max(80, Math.round(img.naturalHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = getCanvas2dContext(canvas);
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    ctx.fillStyle = '#000000';
    for (const r of rects) {
      ctx.fillRect(r.x * width, r.y * height, r.w * width, r.h * height);
    }
    if (activeDraft) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(activeDraft.x * width, activeDraft.y * height, activeDraft.w * width, activeDraft.h * height);
      ctx.strokeStyle = '#ff4d4f';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(activeDraft.x * width, activeDraft.y * height, activeDraft.w * width, activeDraft.h * height);
    }
  };

  useEffect(() => {
    if (loaded) drawCanvas(draftRect);
  });

  const normalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
  };

  const buildRect = (a: { x: number; y: number }, b: { x: number; y: number }): RedactRect => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  });

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 8,
        borderRadius: 7,
        border: '1px solid var(--border)',
        background: 'var(--surface)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 11.5, fontWeight: 700 }}>
          첨부 이미지 {index + 1} {rects.length > 0 ? `(가림 영역 ${rects.length}곳)` : '(가림 없음)'}
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn-xs"
            disabled={rects.length === 0}
            onClick={() => onChangeRects(rects.slice(0, -1))}
          >
            가림 되돌리기
          </button>
          <button
            type="button"
            className="btn-xs"
            disabled={rects.length === 0}
            onClick={() => onChangeRects([])}
          >
            가림 초기화
          </button>
        </div>
      </div>
      <img
        ref={imgRef}
        src={src}
        alt={`첨부 이미지 ${index + 1}`}
        style={loaded ? { display: 'none' } : { maxWidth: '100%', maxHeight: 200, objectFit: 'contain' }}
        onLoad={() => {
          setLoaded(true);
          onImageLoaded(imgRef.current);
        }}
      />
      <canvas
        ref={canvasRef}
        aria-label={`첨부 이미지 ${index + 1} 개인정보 가리기`}
        style={{
          maxWidth: '100%',
          cursor: 'crosshair',
          touchAction: 'none',
          borderRadius: 4,
          border: '1px dashed var(--border)',
          display: loaded ? 'block' : 'none',
        }}
        onPointerDown={(e) => {
          const pt = normalizedPoint(e);
          dragStartRef.current = pt;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDraftRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
        }}
        onPointerMove={(e) => {
          if (!dragStartRef.current) return;
          setDraftRect(buildRect(dragStartRef.current, normalizedPoint(e)));
        }}
        onPointerUp={(e) => {
          if (!dragStartRef.current) return;
          const next = buildRect(dragStartRef.current, normalizedPoint(e));
          dragStartRef.current = null;
          setDraftRect(null);
          if (next.w >= 0.01 && next.h >= 0.01) {
            onChangeRects([...rects, next]);
          }
        }}
        onPointerCancel={() => {
          dragStartRef.current = null;
          setDraftRect(null);
        }}
      />
    </div>
  );
};

export interface PhiConfirmModalProps {
  mode: 'confirm' | 'preview';
  actionLabel?: string;
  providerLabel?: string;
  text: string;
  patientNames: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  initialExtraTerms?: string[];
  imagesBase64?: string[];
  caseId?: string;
  onCancel: () => void;
  onConfirm?: (extraMaskTerms: string[], imagesBase64?: string[]) => void;
}

const EMPTY_STRINGS: string[] = [];
const EMPTY_TERMS: StructuredPhiTerm[] = [];

export const PhiConfirmModal: React.FC<PhiConfirmModalProps> = ({
  mode,
  actionLabel,
  providerLabel,
  text,
  patientNames,
  structuredMaskTerms = EMPTY_TERMS,
  initialExtraTerms = EMPTY_STRINGS,
  imagesBase64 = EMPTY_STRINGS,
  caseId,
  onCancel,
  onConfirm,
}) => {
  const [extraTerms, setExtraTerms] = useState<string[]>(initialExtraTerms);
  const [termInput, setTermInput] = useState('');
  const [preview, setPreview] = useState<PhiMaskResult>(() =>
    previewPhiMaskLocal(text, patientNames, initialExtraTerms, structuredMaskTerms)
  );
  const [showMaskedText, setShowMaskedText] = useState(true);
  const [rectsByImage, setRectsByImage] = useState<Record<number, RedactRect[]>>({});
  const [exportError, setExportError] = useState<string | null>(null);
  const imageElsRef = useRef<Record<number, HTMLImageElement | null>>({});
  const seqRef = useRef(0);

  const imagesSignature = imagesBase64
    .map((src) => `${src.length}:${src}`)
    .join('|');
  const requestSignature = `${mode}\0${actionLabel ?? ''}\0${providerLabel ?? ''}\0${text}\0${imagesSignature}`;

  useEffect(() => {
    setRectsByImage((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    setExtraTerms(initialExtraTerms);
    setExportError(null);
    imageElsRef.current = {};
  }, [requestSignature, initialExtraTerms]);

  useEffect(() => {
    let active = true;
    const seq = ++seqRef.current;
    setPreview(previewPhiMaskLocal(text, patientNames, extraTerms, structuredMaskTerms));
    void previewPhiMaskSafe({ text, patientNames, extraTerms, structuredTerms: structuredMaskTerms, caseId }).then((res) => {
      if (active && seq === seqRef.current) setPreview(res);
    });
    return () => {
      active = false;
    };
  }, [text, patientNames, extraTerms, structuredMaskTerms, caseId]);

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
  const hasImages = imagesBase64.length > 0;

  const exportConfirmedImages = (): { ok: true; images?: string[] } | { ok: false } => {
    if (!hasImages) return { ok: true, images: undefined };
    const exported: string[] = [];
    for (let idx = 0; idx < imagesBase64.length; idx += 1) {
      const src = imagesBase64[idx];
      const rects = rectsByImage[idx] || [];
      if (!rects.length) {
        exported.push(src);
        continue;
      }
      const img = imageElsRef.current[idx];
      if (!img || !img.naturalWidth || !img.naturalHeight) {
        return { ok: false };
      }
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = getCanvas2dContext(canvas);
      if (!ctx) {
        return { ok: false };
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000000';
      for (const r of rects) {
        ctx.fillRect(
          Math.round(r.x * canvas.width),
          Math.round(r.y * canvas.height),
          Math.max(1, Math.round(r.w * canvas.width)),
          Math.max(1, Math.round(r.h * canvas.height))
        );
      }
      exported.push(canvas.toDataURL('image/png'));
    }
    return { ok: true, images: exported };
  };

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

          {hasImages && (
            <div className="cfg-box">
              <h4>첨부 이미지 개인정보 확인 · 직접 가리기</h4>
              <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                이미지는 텍스트처럼 자동 마스킹되지 않습니다. 환자 성명·등록번호 등 식별정보가 보이면 이미지 위를 드래그해 검정 박스로 가린 뒤 전송하세요.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {imagesBase64.map((src, idx) => (
                  <ImageRedactor
                    key={`${idx}_${src}`}
                    index={idx}
                    src={src}
                    rects={rectsByImage[idx] || []}
                    onChangeRects={(next) => {
                      setExportError(null);
                      setRectsByImage((prev) => ({ ...prev, [idx]: next }));
                    }}
                    onImageLoaded={(img) => { imageElsRef.current[idx] = img; }}
                  />
                ))}
              </div>
            </div>
          )}

          {exportError && (
            <div
              role="alert"
              style={{
                fontSize: 11.5,
                color: 'var(--danger, #b91c1c)',
                background: 'var(--danger-soft, rgba(185, 28, 28, 0.08))',
                border: '1px solid var(--danger, #b91c1c)',
                borderRadius: 6,
                padding: '7px 10px',
              }}
            >
              {exportError}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            {mode === 'confirm' ? (
              <>
                <button type="button" className="btn-xs" onClick={onCancel}>
                  취소
                </button>
                <button
                  type="button"
                  className="btn-primary-sm"
                  onClick={() => {
                    const result = exportConfirmedImages();
                    if (!result.ok) {
                      setExportError('가린 영역을 이미지에 적용하지 못해 전송을 중단했습니다. 이미지 로드 후 다시 시도하거나 취소해 주세요.');
                      return;
                    }
                    setExportError(null);
                    onConfirm?.(extraTerms, result.images);
                  }}
                >
                  {hasImages ? '이미지 확인 · 마스킹 적용 후 전송' : '마스킹 적용 후 전송'}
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
