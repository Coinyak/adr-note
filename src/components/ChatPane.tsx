import React, { useEffect, useRef, useState } from 'react';
import type { ChatScope, LlmConfig, ProviderKind, ProviderStatus } from '../types/adr';
import { ChatMarkdown } from './ChatMarkdown';

interface ChatMessage {
  id: string;
  sender: 'user' | 'ai';
  text: string;
  meta: string;
}

export interface ChatAttachment {
  label: string;
  textContent?: string;
  imageBase64?: string;
}

interface ChatPaneProps {
  messages: ChatMessage[];
  chatScope: ChatScope;
  setChatScope: (s: ChatScope) => void;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  onSelectLlm: (provider: ProviderKind, model: string) => void;
  onRefreshProviders: () => Promise<void>;
  workspacePath: string;
  composerRef: React.RefObject<HTMLDivElement | null>;
  onSend: (text: string, attachments: string[], imagesBase64?: string[], attachedTexts?: string[]) => void;
  onReset: () => void;
  onClose: () => void;
  onOpenWiki: () => void;
  onOpenLlmSettings: () => void;
}

const PROVIDER_GROUP_META: Record<Exclude<ProviderKind, 'auto'>, { company: string; badge: string }> = {
  codexCli: { company: 'Codex', badge: '구독' },
  claudeCli: { company: 'Claude', badge: '구독' },
  geminiCli: { company: 'Gemini', badge: '구독' },
  ollamaLocal: { company: 'Ollama', badge: '로컬' },
  ollamaCloud: { company: 'Ollama Cloud', badge: '클라우드' },
  openAiApi: { company: 'OpenAI', badge: 'API' },
  anthropicApi: { company: 'Anthropic', badge: 'API' },
  geminiApi: { company: 'Google Gemini', badge: 'API' },
  openRouterApi: { company: 'OpenRouter', badge: 'API' },
  customOpenAi: { company: '사내 API', badge: '커스텀' },
};

export const ChatPane: React.FC<ChatPaneProps> = ({
  messages,
  chatScope,
  setChatScope,
  llmConfig,
  providerStatuses,
  onSelectLlm,
  onRefreshProviders,
  workspacePath,
  composerRef,
  onSend,
  onReset,
  onClose,
  onOpenWiki,
  onOpenLlmSettings,
}) => {
  const [pop, setPop] = useState<'model' | 'folder' | null>(null);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const composerWrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!pop) return;
    const onMouseDown = (e: MouseEvent) => {
      if (composerWrapRef.current && !composerWrapRef.current.contains(e.target as Node)) {
        setPop(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPop(null);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pop]);

  const connectedProviders = providerStatuses.filter((p) => p.available);
  const firstConnected = connectedProviders[0];
  const firstCompany = firstConnected
    ? PROVIDER_GROUP_META[firstConnected.id as Exclude<ProviderKind, 'auto'>]?.company ?? firstConnected.label
    : '';
  const autoDefaultLabel = firstConnected
    ? `자동 · ${firstCompany}${firstConnected.models[0] ? ` · ${firstConnected.models[0]}` : ''}`
    : '자동';
  const triggerLabel =
    llmConfig.provider === 'auto'
      ? connectedProviders.length > 0
        ? autoDefaultLabel
        : 'AI 연결 필요'
      : `${PROVIDER_GROUP_META[llmConfig.provider].company}${llmConfig.model ? ` · ${llmConfig.model}` : ''}`;

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('파일 읽기 실패'));
      reader.readAsDataURL(file);
    });

  const submit = () => {
    const raw = (composerRef.current?.innerText ?? composerRef.current?.textContent ?? '').trim();
    if (!raw && attachments.length === 0) return;
    const labels = attachments.map((a) => a.label);
    const images = attachments.map((a) => a.imageBase64).filter((x): x is string => Boolean(x));
    const texts = attachments.map((a) => a.textContent).filter((x): x is string => Boolean(x));
    onSend(raw, labels, images, texts);
    if (composerRef.current) composerRef.current.innerHTML = '';
    setAttachments([]);
  };

  return (
    <aside className="chat-pane">
      <div className="chat-head">
        <div className="chat-head-title">
          <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
          AI 도우미
        </div>
        <div className="chat-head-btns">
          <button type="button" className="btn-xs" title="AI 연결 · API 키 설정" onClick={onOpenLlmSettings}>AI 연결</button>
          <button type="button" className="icon-xs" title="새 대화" onClick={onReset}>+</button>
          <button type="button" className="icon-xs" title="AI 도우미 접기" onClick={onClose}>✕</button>
        </div>
      </div>

      <div className="chat-messages">
        {messages.length === 0 && (
          <div className="chat-welcome">
            <h4>무엇을 도와드릴까요?</h4>
            <p>질문하거나 EMR 기록·이미지(Ctrl+V)를 붙여넣으세요.</p>
            <div className="quick-prompts">
              <button type="button" className="quick-pill" onClick={() => { setChatScope('write'); onSend('EMR 정리해 초안 작성', []); }}>
                EMR 정리해 초안 작성
              </button>
              <button type="button" className="quick-pill" onClick={() => { setChatScope('edit'); onSend('맞춤법·의학용어 첨삭', []); }}>
                맞춤법·의학용어 첨삭
              </button>
              <button type="button" className="quick-pill" onClick={() => { setChatScope('review'); onSend('인과성·문헌 리뷰까지', []); }}>
                인과성·문헌 리뷰까지
              </button>
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.sender}`}>
            <div className="msg-bubble">
              {m.sender === 'ai' ? <ChatMarkdown text={m.text} /> : m.text}
            </div>
            <div className="msg-meta">{m.meta}</div>
          </div>
        ))}
      </div>

      <div className="chat-composer-wrap" ref={composerWrapRef}>
        {pop === 'model' && (
          <div className="mini-pop llm-pop open" data-testid="llm-model-popover">
            <div className="llm-pop-scroll">
              {connectedProviders.length > 0 ? (
                <>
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
                    const models = Array.from(new Set(p.models));
                    const isDefaultActive = llmConfig.provider === p.id && !llmConfig.model;
                    return (
                      <div key={p.id} className="llm-group">
                        <div className="llm-group-head">
                          <span>{meta?.company ?? p.label}</span>
                          {meta?.badge && <span className="llm-group-badge">{meta.badge}</span>}
                        </div>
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

        <div className="composer-box">
          <div
            ref={composerRef}
            id="chatInput"
            className="composer-ed"
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            data-placeholder="메시지나 EMR 내용을 입력하세요…"
            onPaste={async (e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              for (const item of Array.from(items)) {
                if (item.type.startsWith('image/')) {
                  e.preventDefault();
                  const file = item.getAsFile();
                  if (file) {
                    const dataUrl = await readFileAsDataUrl(file);
                    setAttachments((prev) => [
                      ...prev,
                      { label: `이미지: ${file.name || 'clipboard.png'}`, imageBase64: dataUrl },
                    ]);
                  }
                }
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                submit();
              }
            }}
          />

          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.csv,.json,.xml,.asc,.pdf"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const isText = /\.(txt|md|csv|json|xml|asc)$/i.test(file.name);
              const textContent = isText ? (await file.text()).slice(0, 12000) : undefined;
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

          <div className="composer-scope-row">
            <span className="scope-label">실행:</span>
            {(['write', 'edit', 'review'] as ChatScope[]).map((sc) => (
              <button
                key={sc}
                type="button"
                className={`scope-pill ${chatScope === sc ? 'active' : ''}`}
                onClick={() => setChatScope(sc)}
              >
                {sc === 'write' ? '쓰기만' : sc === 'edit' ? '첨삭까지' : '리뷰까지 한 번에'}
              </button>
            ))}
          </div>

          <div className="composer-bar">
            <div className="composer-tools">
              <button
                type="button"
                className="cmp-btn llm-trigger"
                aria-label="모델 선택 열기"
                onClick={() => {
                  const next = pop === 'model' ? null : 'model';
                  setPop(next);
                  if (next === 'model') onRefreshProviders().catch(() => {});
                }}
              >
                <span>{triggerLabel}</span>
                <span>▾</span>
              </button>
              <button type="button" className="cmp-btn" onClick={() => fileInputRef.current?.click()}>
                파일
              </button>
              <button type="button" className="cmp-btn" onClick={() => imageInputRef.current?.click()}>
                이미지
              </button>
              <button type="button" className="cmp-btn" onClick={() => setPop(pop === 'folder' ? null : 'folder')}>
                폴더
              </button>
            </div>
            <button type="button" className="send-btn" onClick={submit} title="보내기">↑</button>
          </div>
        </div>
      </div>
    </aside>
  );
};
