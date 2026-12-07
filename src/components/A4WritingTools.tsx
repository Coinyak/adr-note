import { useEffect, useId, useRef, useState } from 'react';
import type { WritingSettings } from '../types/adr';
import {
  WRITING_FORMAT_LABELS,
  WRITING_LENGTH_LABELS,
  WRITING_EXTRACT_TOGGLE_LABELS,
  type WritingDraftResult,
} from '../utils/a4Writing';
import { buildEmrExtract, parseOutpatientVisits } from '../utils/emrExtract';

interface A4WritingToolsProps {
  body: string;
  rawEmr?: string;
  settings: WritingSettings;
  onSave: (settings: WritingSettings) => void;
  onGenerate: (body: string, memo: string, signal: AbortSignal) => Promise<WritingDraftResult>;
  onApply: (body: string, draft: string) => boolean;
}

export function A4WritingTools({ body, rawEmr = '', settings, onSave, onGenerate, onApply }: A4WritingToolsProps) {
  const panelId = useId();
  const [panel, setPanel] = useState<'settings' | 'writing' | null>(null);
  const [settingsDraft, setSettingsDraft] = useState(settings);
  const [memo, setMemo] = useState('');
  const [preview, setPreview] = useState<{ body: string; rawEmr: string; text: string } | null>(null);
  const [extractPreview, setExtractPreview] = useState('');
  const [extractMessage, setExtractMessage] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const stalePreview = preview !== null && (preview.body !== body || preview.rawEmr !== rawEmr);

  useEffect(() => () => requestRef.current?.abort(), []);

  const cancelWriting = () => {
    requestRef.current?.abort();
    requestRef.current = null;
    setBusy(false);
  };

  const openPanel = (next: typeof panel) => {
    cancelWriting();
    setPreview(null);
    setMessage('');
    setExtractPreview('');
    setExtractMessage('');
    setMemo('');
    setPanel(next === panel ? null : next);
    if (next === 'settings') setSettingsDraft(settings);
  };

  const generateDraft = async () => {
    if (requestRef.current || (!body.trim() && !memo.trim())) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy(true);
    setPreview(null);
    setMessage('');

    try {
      const result = await onGenerate(body, memo, controller.signal);
      if (controller.signal.aborted) return;
      if (result.ok) {
        setPreview({ body, rawEmr, text: result.text });
      } else {
        setMessage(result.message);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(error instanceof Error ? error.message : '초안을 작성하지 못했습니다.');
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <div className="a4-writing-tools">
      <div className="a4-writing-actions">
        <button type="button" className="btn-xs" aria-controls={panelId}
          aria-expanded={panel === 'settings'} onClick={() => openPanel('settings')}>
          쓰기 설정
        </button>
        <button type="button" className="btn-xs primary" aria-controls={panelId}
          aria-expanded={panel === 'writing'} onClick={() => openPanel('writing')}>
          AI 작성
        </button>
      </div>

      {panel === 'settings' && (
        <section className="a4-writing-panel" id={panelId} aria-label="쓰기 설정">
          <h3>쓰기 설정</h3>
          <div className="a4-writing-fields">
            <label>
              글 구성
              <select className="field-inp" value={settingsDraft.format}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, format: event.target.value as WritingSettings['format'] })}>
                {Object.entries(WRITING_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              분량
              <select className="field-inp" value={settingsDraft.length}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, length: event.target.value as WritingSettings['length'] })}>
                {Object.entries(WRITING_LENGTH_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          {settingsDraft.format === 'emr_extract' && (
            <fieldset className="a4-writing-extract">
              <legend>EMR 발췌·정리 옵션</legend>
              {(Object.keys(WRITING_EXTRACT_TOGGLE_LABELS) as Array<keyof typeof WRITING_EXTRACT_TOGGLE_LABELS>).map((key) => (
                <label key={key} className="a4-writing-check">
                  <input type="checkbox"
                    checked={settingsDraft.emrExtract?.[key] !== false}
                    onChange={(event) => setSettingsDraft({
                      ...settingsDraft,
                      emrExtract: {
                        mergeVisits: settingsDraft.emrExtract?.mergeVisits !== false,
                        removeNoise: settingsDraft.emrExtract?.removeNoise !== false,
                        preserveLabTables: settingsDraft.emrExtract?.preserveLabTables !== false,
                        attachOrders: settingsDraft.emrExtract?.attachOrders !== false,
                        [key]: event.target.checked,
                      },
                    })} />
                  {WRITING_EXTRACT_TOGGLE_LABELS[key]}
                </label>
              ))}
              <button type="button" className="btn-xs" onClick={() => {
                const source = [body, rawEmr].find((text) => parseOutpatientVisits(text).length > 0) || '';
                if (!source) {
                  setExtractPreview('');
                  setExtractMessage('현재 본문이나 EMR 원문에서 외래경과 머리글을 찾지 못했습니다.');
                  return;
                }
                const extracted = buildEmrExtract(source, settingsDraft.emrExtract);
                setExtractPreview(extracted.text);
                setExtractMessage(extracted.text ? `방문 ${extracted.visitCount}건 · 검사 표 ${extracted.labTableCount}개 · 오더 ${extracted.orderCount}건` : '발췌할 내용이 없습니다.');
              }}>발췌 미리보기</button>
              {extractMessage && <p className="a4-writing-note" role="status">{extractMessage}</p>}
              {extractPreview && <pre className="a4-writing-preview a4-writing-extract-preview">{extractPreview}</pre>}
            </fieldset>
          )}
          <label>
            추가 지시
            <textarea className="field-inp" rows={2} value={settingsDraft.instructions}
              onChange={(event) => setSettingsDraft({ ...settingsDraft, instructions: event.target.value })} />
          </label>
          <p className="a4-writing-note">저장한 설정은 다음 AI 작성에도 사용합니다.</p>
          <div className="a4-writing-actions">
            <button type="button" className="btn-xs primary" onClick={() => {
              onSave(settingsDraft);
              openPanel(null);
            }}>저장</button>
            <button type="button" className="btn-xs" onClick={() => openPanel(null)}>취소</button>
          </div>
        </section>
      )}

      {panel === 'writing' && (
        <section className="a4-writing-panel" id={panelId} aria-label="AI 작성">
          <h3>AI 작성</h3>
          <p className="a4-writing-note">현재 A4 본문과 메모를 바탕으로 초안을 만듭니다.</p>
          <label>
            추가 메모 (선택)
            <textarea className="field-inp" rows={2} value={memo} disabled={busy}
              placeholder="이번 초안에 참고할 내용"
              onChange={(event) => {
                setMemo(event.target.value);
                setPreview(null);
                setMessage('');
              }} />
          </label>
          {busy && <p className="a4-writing-note" role="status">초안을 작성하는 중입니다.</p>}
          {message && <p className="a4-writing-note" role="alert">{message}</p>}
          {preview && (
            <div>
              <h3>AI 초안 미리보기</h3>
              <p className="a4-writing-preview">{preview.text}</p>
              {stalePreview && <p role="status" className="a4-writing-note">본문이 바뀌었습니다. 초안을 다시 만들어 주세요.</p>}
            </div>
          )}
          <div className="a4-writing-actions">
            <button type="button" className={preview ? 'btn-xs' : 'btn-xs primary'}
              disabled={busy || (!body.trim() && !memo.trim())} onClick={() => { void generateDraft(); }}>
              {preview ? '다시 만들기' : '초안 만들기'}
            </button>
            {preview && (
              <button type="button" className="btn-xs primary" disabled={stalePreview}
                onClick={() => {
                  if (onApply(preview.body, preview.text)) {
                    openPanel(null);
                  } else {
                    setMessage('본문이 바뀌었습니다. 초안을 다시 만들어 주세요.');
                  }
                }}>
                본문에 적용
              </button>
            )}
            <button type="button" className="btn-xs" onClick={busy ? cancelWriting : () => openPanel(null)}>
              {busy ? '작성 취소' : '닫기'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
