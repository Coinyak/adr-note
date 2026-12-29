import React from 'react';
import { parseInProgressScopeNarrow } from '../../domain/chatActions';
import type { ChatScope, LlmConfig, ProviderKind, ProviderStatus, ReasoningEffort } from '../../types/adr';
import { getCustomModelsForProvider, getVisibleModelsForProvider, isSelectedModelDecisionOnly, isSelectedModelUnavailable, PROVIDER_GROUP_META } from '../../utils/llmModels';
import { formatDecisionOnlyModelError } from '../../utils/ollamaModels';
import { isLegacyGemini3ProModel, resolveEffectiveProviderConfig } from '../../utils/stageEffort';

export interface ChatAttachment {
  label: string;
  textContent?: string;
  imageBase64?: string;
}

const EFFORT_OPTIONS: Array<{ id: ReasoningEffort; short: string; label: string; desc: string }> = [
  { id: 'auto', short: '자동', label: '자동 (기본)', desc: '질문에 맞춰 조절' },
  { id: 'low', short: '낮음', label: '낮음 (빠르게)', desc: '핵심만 신속 응답' },
  { id: 'medium', short: '보통', label: '보통', desc: '근거와 속도 균형' },
  { id: 'high', short: '높음', label: '높음 (깊게 분석)', desc: '단계별 임상 검토' },
];

interface ChatComposerProps {
  composerRef: React.RefObject<HTMLDivElement | null>;
  composerWrapRef: React.RefObject<HTMLDivElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  pop: 'model' | 'effort' | 'folder' | null;
  setPop: React.Dispatch<React.SetStateAction<'model' | 'effort' | 'folder' | null>>;
  chatScope: ChatScope;
  setChatScope: (scope: ChatScope) => void;
  attachments: ChatAttachment[];
  setAttachments: React.Dispatch<React.SetStateAction<ChatAttachment[]>>;
  editingMessageId: string | null;
  editingAttachments: string[];
  cancelEditing: () => void;
  activity?: string;
  cancelCurrentWork: () => void;
  submit: () => void;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  onSelectLlm: (provider: ProviderKind, model: string) => void;
  onChangeReasoningEffort: (effort: ReasoningEffort) => void;
  onRefreshProviders: () => Promise<void>;
  onOpenLlmSettings: () => void;
  onOpenWiki: () => void;
  workspacePath: string;
  structuredContext?: import('../../types/adr').ChatStructuredContext;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  composerRef, composerWrapRef, fileInputRef, imageInputRef, pop, setPop, chatScope, setChatScope,
  attachments, setAttachments, editingMessageId, editingAttachments, cancelEditing, activity,
  cancelCurrentWork, submit, llmConfig, providerStatuses, onSelectLlm, onChangeReasoningEffort,
  onRefreshProviders, onOpenLlmSettings, onOpenWiki, workspacePath, structuredContext,
}) => {
  const lastExecRef = React.useRef<Exclude<ChatScope, 'ask'>>('edit');
  const [draftText, setDraftText] = React.useState('');
  const syncDraftText = React.useCallback(() => {
    setDraftText((composerRef.current?.textContent ?? '').trim());
  }, [composerRef]);
  React.useEffect(() => {
    if (chatScope !== 'ask') lastExecRef.current = chatScope;
  }, [chatScope]);
  React.useEffect(() => {
    syncDraftText();
  }, [activity, editingMessageId, syncDraftText]);
  const handleSubmit = () => {
    submit();
    syncDraftText();
  };
  const canSubmitWhileBusy =
    Boolean(editingMessageId) ||
    (attachments.length === 0 && Boolean(parseInProgressScopeNarrow(draftText)));
  const showStop = Boolean(activity) && !canSubmitWhileBusy;
  const connectedProviders = providerStatuses.filter((p) => p.available);
  const activeProviderStatus = connectedProviders.find((p) => p.id === llmConfig.provider);
  const selectedModelDecisionOnly = isSelectedModelDecisionOnly(llmConfig.provider, llmConfig.model);
  const selectedModelUnavailable = !selectedModelDecisionOnly && isSelectedModelUnavailable(
    activeProviderStatus,
    llmConfig.model,
    getCustomModelsForProvider(llmConfig, activeProviderStatus?.id || ''),
  );
  const firstConnected = connectedProviders[0];
  const firstCompany = firstConnected
    ? PROVIDER_GROUP_META[firstConnected.id as Exclude<ProviderKind, 'auto'>]?.company ?? firstConnected.label
    : '';
  const firstVisibleModel = firstConnected ? getVisibleModelsForProvider(firstConnected, llmConfig)[0] : undefined;
  const autoDefaultLabel = firstConnected
    ? `자동 · ${firstCompany}${firstVisibleModel ? ` · ${firstVisibleModel}` : ''}`
    : '자동';
  const triggerLabel =
    llmConfig.provider === 'auto'
      ? connectedProviders.length > 0
        ? autoDefaultLabel
        : 'AI 연결 필요'
      : `${PROVIDER_GROUP_META[llmConfig.provider as Exclude<ProviderKind, 'auto'>]?.company ?? llmConfig.provider}${llmConfig.model ? ` · ${llmConfig.model}${selectedModelDecisionOnly ? ' (채팅 불가)' : ''}` : ''}`;
  const curEffort = llmConfig.reasoningEffort || 'auto';
  const curEffortMeta = EFFORT_OPTIONS.find((e) => e.id === curEffort) || EFFORT_OPTIONS[0];
  const effectiveModelConfig = resolveEffectiveProviderConfig(llmConfig, providerStatuses);
  const legacyGeminiMedium = curEffort === 'medium'
    && effectiveModelConfig.provider === 'geminiApi'
    && isLegacyGemini3ProModel(effectiveModelConfig.model);
  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('파일 읽기 실패'));
      reader.readAsDataURL(file);
    });
  return (
      <div className="chat-composer-wrap" ref={composerWrapRef}>
        {pop === 'model' && (
          <div className="mini-pop llm-pop open" data-testid="llm-model-popover">
            <div className="llm-pop-scroll">
              {connectedProviders.length > 0 ? (
                <>
                  {selectedModelDecisionOnly && (
                    <div className="llm-unavailable-warn" role="alert" style={{ fontSize: 11, color: 'var(--red)', padding: '6px 8px', marginBottom: 4, background: 'var(--red-bg)', borderRadius: 6 }}>
                      {formatDecisionOnlyModelError(llmConfig.model)}
                    </div>
                  )}
                  {selectedModelUnavailable && (
                    <div className="llm-unavailable-warn" role="alert" style={{ fontSize: 11, color: 'var(--red)', padding: '6px 8px', marginBottom: 4, background: 'var(--red-bg)', borderRadius: 6 }}>
                      선택한 모델({llmConfig.model})을 현재 서버에서 찾을 수 없습니다. 아래 사용 가능한 모델로 변경하세요.
                    </div>
                  )}
                  <button
                    type="button"
                    className={`llm-auto-row ${llmConfig.provider === 'auto' ? 'active' : ''}`}
                    onClick={() => {
                      onSelectLlm('auto', '');
                      setPop(null);
                    }}
                  >
                    <span>{autoDefaultLabel}</span>
                    <span>{llmConfig.provider === 'auto' ? '✓' : ''}</span>
                  </button>
                  <div className="llm-divider" />
                  {connectedProviders.map((p) => {
                    const meta = PROVIDER_GROUP_META[p.id as Exclude<ProviderKind, 'auto'>];
                    const models = getVisibleModelsForProvider(p, llmConfig);
                    const hasExplicitFilter = Boolean(
                      llmConfig.visibleModels &&
                        Object.prototype.hasOwnProperty.call(llmConfig.visibleModels, p.id)
                    );
                    const isDefaultActive = llmConfig.provider === p.id && !llmConfig.model;
                    return (
                      <div key={p.id} className="llm-group">
                        <div className="llm-group-head">
                          <span>{meta?.company ?? p.label}</span>
                          {meta?.badge && <span className="llm-group-badge">{meta.badge}</span>}
                        </div>
                        {(!hasExplicitFilter || models.length === 0) && (
                          <button
                            type="button"
                            className={`llm-model-row ${isDefaultActive ? 'active' : ''}`}
                            onClick={() => {
                              onSelectLlm(p.id as ProviderKind, '');
                              setPop(null);
                            }}
                          >
                            <span>기본 모델{models[0] ? ` · ${models[0]}` : ''}</span>
                            <span>{isDefaultActive ? '✓' : ''}</span>
                          </button>
                        )}
                        {models.map((m) => {
                          const isActive = llmConfig.provider === p.id && llmConfig.model === m;
                          return (
                            <button
                              key={m}
                              type="button"
                              className={`llm-model-row ${isActive ? 'active' : ''}`}
                              onClick={() => {
                                onSelectLlm(p.id as ProviderKind, m);
                                setPop(null);
                              }}
                            >
                              <span>{m}</span>
                              <span>{isActive ? '✓' : ''}</span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </>
              ) : (
                <div className="llm-empty">
                  연결된 AI가 없습니다.
                  <br />
                  아래 모델 관리에서 구독 CLI, Ollama 또는 API 키를 연결하세요.
                </div>
              )}
            </div>
            <div className="llm-pop-footer">
              <button
                type="button"
                className="llm-manage-btn"
                onClick={() => {
                  setPop(null);
                  onOpenLlmSettings();
                }}
              >
                <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
                <span>모델 관리…</span>
              </button>
              <button
                type="button"
                className="icon-xs"
                aria-label="모델 선택 닫기"
                title="닫기"
                onClick={() => setPop(null)}
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {pop === 'effort' && (
          <div className="mini-pop llm-pop open" data-testid="effort-popover">
            <div className="llm-pop-scroll">
              <div className="llm-group-head">추론 강도</div>
              {EFFORT_OPTIONS.map((opt) => {
                const active = curEffort === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`llm-model-row ${active ? 'active' : ''}`}
                    style={{ paddingLeft: 10 }}
                    onClick={() => {
                      onChangeReasoningEffort(opt.id);
                      setPop(null);
                    }}
                  >
                    <span>
                      <b>{opt.label}</b>{' '}
                      <span style={{ color: 'var(--ink-muted)', fontSize: 10.5 }}>· {opt.desc}</span>
                    </span>
                    <span>{active ? '✓' : ''}</span>
                  </button>
                );
              })}
              {legacyGeminiMedium && (
                <div
                  data-testid="gemini-medium-note"
                  style={{
                    padding: '7px 10px',
                    fontSize: 10.5,
                    lineHeight: 1.5,
                    color: 'var(--ink-muted)',
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  선택한 Gemini 3 Pro(구형 ID)는 보통(medium)을 높음(high)으로 전송합니다. Gemini 3.1 Pro는 medium을 그대로 사용합니다.
                </div>
              )}
            </div>
          </div>
        )}

        {pop === 'folder' && (
          <div className="mini-pop open">
            <h5>작업 폴더</h5>
            <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginBottom: 6 }}>
              경로: <code>{workspacePath}</code>
            </div>
            <button type="button" className="btn-xs primary" onClick={() => { setPop(null); onOpenWiki(); }}>
              참고자료 관리
            </button>
          </div>
        )}

        {editingMessageId && (
          <div className="chat-edit-banner" role="region" aria-label="메시지 편집">
            <div>
              <strong>메시지를 수정해 새 대화 버전으로 보냅니다.</strong>
              {editingAttachments.length > 0 && (
                <p>
                  첨부 이름: {editingAttachments.join(', ')}. 파일 내용은 저장되지 않았어요. 다시 첨부하거나 첨부 없이 요청해 주세요.
                </p>
              )}
            </div>
            <button type="button" className="btn-xs" aria-label="편집 취소" onClick={cancelEditing}>취소</button>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="chat-attachments">
            {attachments.map((att, idx) => (
              <span key={idx} className="att-chip">
                <span>{att.label}</span>
                <button type="button" onClick={() => setAttachments(attachments.filter((_, i) => i !== idx))}>×</button>
              </span>
            ))}
          </div>
        )}

        {structuredContext && (
          <div className="composer-context-summary" aria-label="AI에 전달할 현재 맥락">
            <span className="composer-context-line">
              AI에 전달할 맥락:{' '}
              {[
                structuredContext.selection?.text
                  ? `선택 영역 ${structuredContext.selection.text.length}자`
                  : '',
                structuredContext.lastAppliedChange ? '직전 AI 수정' : '',
                structuredContext.mentionedDrugs.length > 0
                  ? `언급 약물 ${structuredContext.mentionedDrugs.length}`
                  : '',
                structuredContext.mentionedConditions.length > 0
                  ? `언급 조건 ${structuredContext.mentionedConditions.length}`
                  : '',
              ].filter(Boolean).join(' · ') || '없음'}
            </span>
            {structuredContext?.selection?.text && (
              <details>
                <summary>선택한 문장 보기</summary>
                <p>{structuredContext.selection.text}</p>
              </details>
            )}
            {structuredContext?.lastAppliedChange && (
              <details>
                <summary>직전 AI 수정 · {structuredContext.lastAppliedChange.label}</summary>
                <p>{structuredContext.lastAppliedChange.summaryBefore} → {structuredContext.lastAppliedChange.summaryAfter}</p>
              </details>
            )}
          </div>
        )}

        <div
          className={`composer-box${chatScope === 'ask' ? ' is-ask-mode' : ''}`}
          title="입력창 — 여백을 눌러도 입력 위치로 이동합니다"
          onMouseDown={(e) => {
            const target = e.target as HTMLElement;
            if (
              !target.closest('button, input, select, textarea, .composer-ed') &&
              !target.isContentEditable
            ) {
              e.preventDefault();
              composerRef.current?.focus();
            }
          }}
        >
          <div
            ref={composerRef}
            id="chatInput"
            className="composer-ed"
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            data-placeholder={
              chatScope === 'ask'
                ? '문서를 수정하지 않고 질문·설명만 받습니다…'
                : '메시지나 EMR 내용을 입력하세요…'
            }
            onInput={syncDraftText}
            onPaste={async (e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              const files: File[] = [];
              for (const item of Array.from(items)) {
                if (item.type.startsWith('image/')) {
                  const file = item.getAsFile();
                  if (file) files.push(file);
                }
              }
              if (files.length === 0) return;
              e.preventDefault();
              const encoded = await Promise.all(
                files.map(async (file) => ({
                  label: `이미지: ${file.name || 'clipboard.png'}`,
                  imageBase64: await readFileAsDataUrl(file),
                }))
              );
              setAttachments((prev) => [...prev, ...encoded]);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                handleSubmit();
              }
            }}
          />

          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.csv,.json,.xml,.asc"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const isText = /\.(txt|md|csv|json|xml|asc)$/i.test(file.name);
              const textContent = isText ? await file.text() : undefined;
              setAttachments((prev) => [
                ...prev,
                {
                  label: `파일: ${file.name}`,
                  textContent: textContent ? `[첨부 파일: ${file.name}]\n${textContent}` : undefined,
                },
              ]);
              e.target.value = '';
            }}
          />
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const dataUrl = await readFileAsDataUrl(file);
              setAttachments((prev) => [...prev, { label: `이미지: ${file.name}`, imageBase64: dataUrl }]);
              e.target.value = '';
            }}
          />

          <div className="composer-scope-row" role="group" aria-label="채팅 실행 모드">
            <div className="mode-head-row">
              <div className="mode-toggle" role="presentation">
                <button
                  type="button"
                  className={`mode-seg mode-seg-ask ${chatScope === 'ask' ? 'active' : ''}`}
                  aria-pressed={chatScope === 'ask'}
                  title="문서를 수정하지 않고 질문·설명만 받습니다"
                  onClick={() => setChatScope('ask')}
                >
                  질문
                </button>
                <button
                  type="button"
                  className={`mode-seg mode-seg-run ${chatScope !== 'ask' ? 'active' : ''}`}
                  aria-pressed={chatScope !== 'ask'}
                  title="문서 작성·교정·리뷰를 실행합니다"
                  onClick={() => { if (chatScope === 'ask') setChatScope(lastExecRef.current); }}
                >
                  실행
                </button>
              </div>
              {chatScope === 'ask' && <span className="mode-ask-hint">문서 수정 없이 답변만</span>}
            </div>
            {chatScope !== 'ask' && (
              <div className="scope-range-track">
                {(['write', 'edit', 'review'] as Exclude<ChatScope, 'ask'>[]).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    className={`scope-pill ${chatScope === sc ? 'active' : ''}`}
                    aria-pressed={chatScope === sc}
                    onClick={() => setChatScope(sc)}
                  >
                    {sc === 'write' ? '쓰기' : sc === 'edit' ? '교정' : '리뷰'}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="composer-bar">
            <div className="composer-tools">
              <button
                type="button"
                className="cmp-btn llm-trigger"
                aria-label="모델 선택 열기"
                title={triggerLabel}
                onClick={() => {
                  const next = pop === 'model' ? null : 'model';
                  setPop(next);
                  if (next === 'model') onRefreshProviders().catch(() => {});
                }}
              >
                <span>{triggerLabel}</span>
                <span>▾</span>
              </button>
              <button
                type="button"
                className="cmp-btn effort-trigger"
                aria-label="추론 강도 선택"
                title={`추론 강도: ${curEffortMeta.label}`}
                onClick={() => setPop(pop === 'effort' ? null : 'effort')}
              >
                <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="4" y1="21" x2="4" y2="14" />
                  <line x1="4" y1="10" x2="4" y2="3" />
                  <line x1="12" y1="21" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12" y2="3" />
                  <line x1="20" y1="21" x2="20" y2="16" />
                  <line x1="20" y1="12" x2="20" y2="3" />
                  <line x1="1" y1="14" x2="7" y2="14" />
                  <line x1="9" y1="8" x2="15" y2="8" />
                  <line x1="17" y1="16" x2="23" y2="16" />
                </svg>
                <span>{curEffortMeta.short}</span>
              </button>
              <button
                type="button"
                className="cmp-icon-btn"
                aria-label="파일 첨부"
                title="파일 첨부"
                onClick={() => fileInputRef.current?.click()}
              >
                <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
              <button
                type="button"
                className="cmp-icon-btn"
                aria-label="이미지 첨부"
                title="이미지 첨부"
                onClick={() => imageInputRef.current?.click()}
              >
                <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <polyline points="21 15 16 10 5 21" />
                </svg>
              </button>
              <button
                type="button"
                className={`cmp-icon-btn ${pop === 'folder' ? 'active' : ''}`}
                aria-label="작업 폴더"
                title="작업 폴더"
                onClick={() => setPop(pop === 'folder' ? null : 'folder')}
              >
                <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
              </button>
            </div>
            {showStop ? (
              <button
                type="button"
                className="send-btn stop-btn"
                onClick={cancelCurrentWork}
                aria-label="작업 중단"
                title="작업 중단"
              >
                <span aria-hidden="true">■</span>
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                onClick={handleSubmit}
                aria-label="보내기"
                title={chatScope === 'ask' ? '질문 보내기' : chatScope === 'write' ? '초안 작성' : chatScope === 'edit' ? '교정 실행' : '리뷰 실행'}
              >
                ↑
              </button>
            )}
          </div>
        </div>
      </div>
  );
};
