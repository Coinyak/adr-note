import { safeMedicalSourceUrl } from '../utils/medicalSources';
import React, { useEffect, useRef, useState } from 'react';
import type {
  ChatChoiceId,
  ChatChoicePrompt,
  ChatFieldJump,
  ChatMessage,
  ChatProposalCardItem,
  ChatScope,
  ChatSendOptions,
  ChatThread,
  LlmConfig,
  ProviderKind,
  ProviderStatus,
  ReasoningEffort,
} from '../types/adr';
import { getVisibleModelsForProvider, PROVIDER_GROUP_META } from '../utils/llmModels';
import { parseInProgressScopeNarrow } from '../domain/chatActions';
import { isLegacyGemini3ProModel, resolveEffectiveProviderConfig } from '../utils/stageEffort';
import { ChatMarkdown } from './ChatMarkdown';
import { ChatResizeHandle } from './ChatResizeHandle';
import { LiveReviewFlow } from './LiveReviewFlow';
import { Mascot, type MascotActivity } from './Mascot';

export interface ChatAttachment {
  label: string;
  textContent?: string;
  imageBase64?: string;
}

interface ChatPaneProps {
  messages: ChatMessage[];
  activity?: MascotActivity;
  activityStartedAt?: number;
  activityLines?: string[];
  activityError?: string;
  onCancel?: () => void;
  onResize?: (width: number) => void;
  threads: ChatThread[];
  activeThreadId: string;
  chatScope: ChatScope;
  setChatScope: (s: ChatScope) => void;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  onSelectLlm: (provider: ProviderKind, model: string) => void;
  onChangeReasoningEffort: (effort: ReasoningEffort) => void;
  onRefreshProviders: () => Promise<void>;
  workspacePath: string;
  composerRef: React.RefObject<HTMLDivElement | null>;
  onSend: (
    text: string,
    attachments: string[],
    imagesBase64?: string[],
    attachedTexts?: string[],
    options?: ChatSendOptions
  ) => void;
  onResolveChoice: (messageId: string, optionId: ChatChoiceId, request: string) => void;
  onJumpToField?: (jump: ChatFieldJump) => void;
  onRetryLiterature?: (messageId: string) => void;
  onApplyProposalCard?: (messageId: string, card: ChatProposalCardItem) => void;
  onUndoChatAction?: (messageId: string) => void;
  onCopyText?: (text: string) => void;
  onNewThread: () => void;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onClose: () => void;
  onOpenWiki: () => void;
  onOpenRules: () => void;
  onOpenLlmSettings: () => void;
}

const MASCOT_ACTIVITIES = {
  answer: { pose: 'thinking', label: '답변 준비 중…' },
  draft: { pose: 'writing', label: '보고서 작업 중…' },
  edit: { pose: 'writing', label: '첨삭 중…' },
  review: { pose: 'thinking', label: '리뷰 중…' },
} as const satisfies Record<MascotActivity, { pose: 'thinking' | 'writing'; label: string }>;

const EFFORT_OPTIONS: Array<{ id: ReasoningEffort; short: string; label: string; desc: string }> = [
  { id: 'auto', short: '자동', label: '자동 (기본)', desc: '질문에 맞춰 조절' },
  { id: 'low', short: '낮음', label: '낮음 (빠르게)', desc: '핵심만 신속 응답' },
  { id: 'medium', short: '보통', label: '보통', desc: '근거와 속도 균형' },
  { id: 'high', short: '높음', label: '높음 (깊게 분석)', desc: '단계별 임상 검토' },
];

interface ChatChoiceCardProps {
  messageId: string;
  prompt: ChatChoicePrompt;
  onResolve: (messageId: string, optionId: ChatChoiceId, request: string) => void;
}

const ChatChoiceCard: React.FC<ChatChoiceCardProps> = ({ messageId, prompt, onResolve }) => {
  const firstChoice = prompt.options.find((option) => option.id !== 'custom')?.id ?? 'summary';
  const [selectedId, setSelectedId] = useState<ChatChoiceId>(firstChoice);
  const [customDraft, setCustomDraft] = useState('');
  const [error, setError] = useState('');
  const customInputRef = useRef<HTMLTextAreaElement | null>(null);
  const resolved = Boolean(prompt.resolvedOptionId);

  useEffect(() => {
    if (selectedId === 'custom' && !resolved) customInputRef.current?.focus();
  }, [resolved, selectedId]);

  const confirm = () => {
    if (resolved) return;
    const option = prompt.options.find((item) => item.id === selectedId);
    if (!option) return;
    const request = selectedId === 'custom' ? customDraft.trim() : option.request?.trim() || '';
    if (!request) {
      setError(selectedId === 'custom' ? '직접 입력할 요청을 먼저 적어 주세요.' : '선택한 요청을 확인해 주세요.');
      if (selectedId === 'custom') customInputRef.current?.focus();
      return;
    }
    setError('');
    onResolve(messageId, selectedId, request);
  };

  return (
    <fieldset
      className={`chat-choice-card ${resolved ? 'resolved' : ''}`}
      aria-label={prompt.question}
      data-testid="chat-choice-card"
      disabled={resolved}
    >
      <div className="chat-choice-list">
        {prompt.options.map((option) => (
          <div key={option.id} className="chat-choice-option-wrap">
            <label className="chat-choice-option">
              <input
                type="radio"
                name={`chat-choice-${messageId}`}
                value={option.id}
                checked={selectedId === option.id}
                onChange={() => {
                  setSelectedId(option.id);
                  setError('');
                }}
                disabled={resolved}
              />
              <span>{option.label}</span>
            </label>
            {option.id === 'custom' && selectedId === 'custom' && !resolved && (
              <textarea
                ref={customInputRef}
                className="chat-choice-custom"
                aria-label="직접 입력 문장"
                value={customDraft}
                rows={3}
                placeholder="예: 시간순으로 정리해서 채팅에만 보여줘."
                onChange={(event) => {
                  setCustomDraft(event.target.value);
                  setError('');
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    confirm();
                  }
                }}
              />
            )}
          </div>
        ))}
      </div>
      {error && <div className="chat-choice-error" role="alert">{error}</div>}
      <div className="chat-choice-footer">
        {resolved ? (
          <span className="chat-choice-resolved">선택됨 · {prompt.options.find((item) => item.id === prompt.resolvedOptionId)?.label}</span>
        ) : (
          <button type="button" className="btn-xs primary" aria-label="선택한 요청 보내기" onClick={confirm}>
            보내기
          </button>
        )}
      </div>
      {resolved && prompt.resolvedRequest && <div className="chat-choice-resolved-request">{prompt.resolvedRequest}</div>}
    </fieldset>
  );
};

function editableMessageContent(message: ChatMessage): { text: string; attachmentLabels: string[] } {
  if (message.attachmentLabels) {
    return { text: message.text, attachmentLabels: message.attachmentLabels };
  }
  const legacy = message.text.match(/^\[((?:파일:|이미지:)[\s\S]+?)\]\s*/);
  if (!legacy) return { text: message.text, attachmentLabels: [] };
  return {
    text: message.text.slice(legacy[0].length),
    attachmentLabels: legacy[1].split(/,\s*(?=(?:파일:|이미지:))/).filter(Boolean),
  };
}

export const ChatPane: React.FC<ChatPaneProps> = ({
  messages,
  activity,
  activityStartedAt,
  activityLines,
  activityError,
  onCancel,
  onResize,
  threads,
  activeThreadId,
  chatScope,
  setChatScope,
  llmConfig,
  providerStatuses,
  onSelectLlm,
  onChangeReasoningEffort,
  onRefreshProviders,
  workspacePath,
  composerRef,
  onSend,
  onResolveChoice,
  onJumpToField,
  onRetryLiterature,
  onApplyProposalCard,
  onUndoChatAction,
  onCopyText,
  onNewThread,
  onSelectThread,
  onDeleteThread,
  onClose,
  onOpenWiki,
  onOpenRules,
  onOpenLlmSettings,
}) => {
  const [pop, setPop] = useState<'model' | 'effort' | 'folder' | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cancelledActivity, setCancelledActivity] = useState<MascotActivity>();
  const [cancellationSerial, setCancellationSerial] = useState(0);
  const cancellationSerialRef = useRef(0);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [expandedMessages, setExpandedMessages] = useState<Record<string, boolean>>({});
  const chatHeadRef = useRef<HTMLDivElement | null>(null);
  const chatMessagesRef = useRef<HTMLDivElement | null>(null);
  const composerWrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const draftBeforeEditRef = useRef('');

  useEffect(() => {
    setAttachments([]);
    setEditingMessageId(null);
  }, [activeThreadId]);

  // 새 메시지가 오면 대화 끝까지 스크롤해 입력창에 가려 보이지 않게 한다.
  useEffect(() => {
    const el = chatMessagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (!pop && !historyOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (pop && composerWrapRef.current && !composerWrapRef.current.contains(e.target as Node)) {
        setPop(null);
      }
      if (historyOpen && chatHeadRef.current && !chatHeadRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPop(null);
        setHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pop, historyOpen]);

  const connectedProviders = providerStatuses.filter((p) => p.available);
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
      : `${PROVIDER_GROUP_META[llmConfig.provider as Exclude<ProviderKind, 'auto'>]?.company ?? llmConfig.provider}${llmConfig.model ? ` · ${llmConfig.model}` : ''}`;

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('파일 읽기 실패'));
      reader.readAsDataURL(file);
    });

  const beginEditing = (message: ChatMessage) => {
    if (message.sender !== 'user' || editingMessageId) return;
    const content = editableMessageContent(message);
    draftBeforeEditRef.current = composerRef.current?.innerHTML ?? '';
    setEditingMessageId(message.id);
    setAttachments([]);
    if (composerRef.current) {
      composerRef.current.textContent = content.text;
      composerRef.current.focus();
      const range = document.createRange();
      range.selectNodeContents(composerRef.current);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  };

  const cancelEditing = () => {
    if (!editingMessageId) return;
    setEditingMessageId(null);
    setAttachments([]);
    if (composerRef.current) {
      composerRef.current.innerHTML = draftBeforeEditRef.current;
      composerRef.current.focus();
    }
  };

  const cancelCurrentWork = () => {
    if (activity) {
      cancellationSerialRef.current += 1;
      setCancelledActivity(activity);
      setCancellationSerial(cancellationSerialRef.current);
    }
    onCancel?.();
  };

  const submit = () => {
    const raw = (composerRef.current?.innerText || composerRef.current?.textContent || '').trim();
    if (activity && !editingMessageId && !parseInProgressScopeNarrow(raw)) return;
    if (!raw && attachments.length === 0) return;
    const labels = attachments.map((a) => a.label);
    const images = attachments.map((a) => a.imageBase64).filter((x): x is string => Boolean(x));
    const texts = attachments.map((a) => a.textContent).filter((x): x is string => Boolean(x));
    onSend(raw, labels, images, texts, editingMessageId ? { editedMessageId: editingMessageId } : undefined);
    if (composerRef.current) composerRef.current.innerHTML = '';
    setAttachments([]);
    setEditingMessageId(null);
  };

  const curEffort = llmConfig.reasoningEffort || 'auto';
  const curEffortMeta = EFFORT_OPTIONS.find((e) => e.id === curEffort) || EFFORT_OPTIONS[0];
  const effectiveModelConfig = resolveEffectiveProviderConfig(llmConfig, providerStatuses);
  const legacyGeminiMedium = curEffort === 'medium'
    && effectiveModelConfig.provider === 'geminiApi'
    && isLegacyGemini3ProModel(effectiveModelConfig.model);
  const pastThreads = threads.filter((t) => t.messages.length > 0);
  const mascot = activity ? MASCOT_ACTIVITIES[activity] : undefined;
  const editingMessage = editingMessageId ? messages.find((message) => message.id === editingMessageId) : undefined;
  const editingAttachments = editingMessage ? editableMessageContent(editingMessage).attachmentLabels : [];

  return (
    <aside className="chat-pane" id="chatPane" aria-label="AI 도우미">
      <div className="chat-head" ref={chatHeadRef}>
        <div className="chat-head-btns">
          <button
            type="button"
            className="icon-xs"
            aria-label="새 대화"
            title="새 대화"
            onClick={() => {
              setHistoryOpen(false);
              onNewThread();
            }}
          >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
          </button>
          <button
            type="button"
            className={`icon-xs ${historyOpen ? 'active' : ''}`}
            aria-label="이전 대화"
            title="이전 대화"
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-xs"
            aria-label="AI 도우미 접기"
            title="접기"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {historyOpen && (
          <div className="chat-history-pop" data-testid="chat-history-popover">
            <div className="chat-history-head">
              <span>이전 대화</span>
              <button type="button" className="icon-xs" aria-label="이전 대화 닫기" onClick={() => setHistoryOpen(false)}>✕</button>
            </div>
            {pastThreads.length === 0 ? (
              <div className="llm-empty" style={{ padding: '12px 8px' }}>이전 대화가 없습니다.</div>
            ) : (
              <div className="chat-history-list">
                {pastThreads.map((t) => (
                  <div key={t.id} className={`history-row ${t.id === activeThreadId ? 'active' : ''}`}>
                    <button
                      type="button"
                      className="history-row-open"
                      onClick={() => {
                        onSelectThread(t.id);
                        setHistoryOpen(false);
                      }}
                    >
                      <span className="history-row-title">{t.title}</span>
                      <span className="history-row-meta">{t.updatedAt} · {t.messages.length}건</span>
                    </button>
                    <button
                      type="button"
                      className="doc-card-del"
                      aria-label={`${t.title} 삭제`}
                      title="대화 삭제"
                      onClick={() => onDeleteThread(t.id)}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="chat-messages" ref={chatMessagesRef}>
        {messages.map((m) => {
          const content = m.sender === 'user' ? editableMessageContent(m) : null;
          const userRawText = content?.text ?? '';
          const userLines = userRawText.split(/\r?\n/);
          const isLongUserPaste = m.sender === 'user' && (userRawText.length > 220 || userLines.length >= 5);
          const isExpanded = Boolean(expandedMessages[m.id]);
          const shownUserText = isLongUserPaste && !isExpanded
            ? `${userLines.slice(0, 3).join('\n').slice(0, 180)}…`
            : userRawText;
          return (
            <div key={m.id} className={`msg ${m.sender}`}>
              <div className="msg-bubble">
                {content && content.attachmentLabels.length > 0 && (
                  <div className="msg-attachments">
                    {content.attachmentLabels.map((label) => <span key={label}>{label}</span>)}
                  </div>
                )}
                {m.sender === 'ai' ? (
                  <ChatMarkdown text={m.text} />
                ) : (
                  <>
                    <div className="msg-user-text">{shownUserText}</div>
                    {isLongUserPaste && (
                      <button
                        type="button"
                        className="msg-collapse-btn"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedMessages((prev) => ({ ...prev, [m.id]: !isExpanded }))}
                      >
                        {isExpanded ? '접기' : '원문 전체 보기'}
                      </button>
                    )}
                  </>
                )}
                {m.sender === 'ai' && m.medicalSources && (
                  <div role="region" aria-label="의학 출처 확인">
                    <strong>출처 확인</strong>
                    <div>안내 링크와 성분 문헌은 답변의 각 주장이나 제품 동일성을 확인한 근거가 아닙니다.</div>
                    <ul>{m.medicalSources.map((source, index) => {
                      const url = safeMedicalSourceUrl(source.url);
                      return <li key={index}>{url
                        ? <a href={url} target="_blank" rel="noopener noreferrer">{source.label}</a>
                        : source.label}</li>;
                    })}</ul>
                  </div>
                )}
                {m.choicePrompt && (
                  <ChatChoiceCard messageId={m.id} prompt={m.choicePrompt} onResolve={onResolveChoice} />
                )}
                {m.sender === 'ai' && m.proposalCards && m.proposalCards.length > 0 && (
                  <div className="chat-proposal-cards" role="region" aria-label="생성된 제안 카드">
                    {m.proposalCards.map((card) => (
                      <div
                        key={card.targetId}
                        className={`chat-proposal-card${card.applied ? ' applied' : ''}`}
                      >
                        <div className="chat-proposal-card-body">
                          <div className="chat-proposal-card-title">
                            [{card.order}] {card.title}
                          </div>
                          {card.detail && (
                            <div className="chat-proposal-card-desc">{card.detail}</div>
                          )}
                        </div>
                        {onApplyProposalCard && (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={Boolean(card.applied)}
                            aria-label={`제안 ${card.order} 적용: ${card.title}`}
                            onClick={() => onApplyProposalCard(m.id, card)}
                          >
                            {card.applied ? '적용됨' : '적용'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {m.sender === 'ai' &&
                  m.literatureRetry &&
                  !m.literatureRetry.resolved &&
                  m.literatureRetry.failedTargets.length > 0 &&
                  onRetryLiterature && (
                  <div className="chat-retry-bar" role="region" aria-label="문헌 일부 조회 실패">
                    <span>
                      조회 실패: {m.literatureRetry.failedTargets.map((item) => item.displayDrug).join(', ')}
                    </span>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => onRetryLiterature(m.id)}
                    >
                      실패한 조회만 재시도
                    </button>
                  </div>
                )}
                {m.sender === 'ai' && m.undoAction && !m.undoAction.reverted && onUndoChatAction && (
                  <div className="chat-undo-bar">
                    <span>‘{m.undoAction.label}’ 반영됨</span>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => onUndoChatAction(m.id)}
                    >
                      되돌리기
                    </button>
                  </div>
                )}
                {m.sender === 'ai' && m.fieldJumps && m.fieldJumps.length > 0 && onJumpToField && (
                  <div className="msg-field-jumps" style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                    {m.fieldJumps.map((jump) => (
                      <button
                        key={`${jump.targetAriaLabel}:${jump.label}`}
                        type="button"
                        className="btn-xs"
                        aria-label={`${jump.label} 칸으로 이동`}
                        onClick={() => onJumpToField(jump)}
                      >
                        {jump.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="msg-meta-row">
                <div className="msg-meta">{m.meta === '규칙' ? <button type="button" className="btn-xs" onClick={onOpenRules}>규칙</button> : m.meta}</div>
                {m.sender === 'ai' && m.text.trim() && onCopyText && (
                  <button
                    type="button"
                    className="msg-copy-btn"
                    aria-label="응답 복사"
                    onClick={() => onCopyText(m.text)}
                  >
                    복사
                  </button>
                )}
              </div>
              {m.sender === 'user' && (
                <button
                  type="button"
                  className="msg-edit-btn"
                  aria-label={`${m.text || '첨부 메시지'} 수정해서 다시 요청`}
                  disabled={Boolean(editingMessageId)}
                  onClick={() => beginEditing(m)}
                >
                  수정해서 다시 요청
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="chat-mascot-dock">
        <Mascot pose={mascot?.pose ?? 'idle'} className="chat-state-mascot" />
        <LiveReviewFlow
          activity={activity}
          activityLines={activityLines}
          activityStartedAt={activityStartedAt}
          label={mascot?.label}
          cancelledActivity={cancelledActivity}
          cancellationSerial={cancellationSerial}
          latestMessage={messages[messages.length - 1]}
          errorMessage={activityError}
          contextKey={activeThreadId}
        />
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
                submit();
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

          <div className="composer-scope-row" role="group" aria-label="채팅 실행 모드">
            <button
              type="button"
              className={`scope-pill scope-pill-ask ${chatScope === 'ask' ? 'active' : ''}`}
              aria-pressed={chatScope === 'ask'}
              title="문서를 수정하지 않고 질문·설명만 받습니다"
              onClick={() => setChatScope('ask')}
            >
              <svg className="scope-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9.5" />
                <path d="M9.5 9.25a2.6 2.6 0 0 1 5 1c0 1.6-2.5 2.1-2.5 3.6" />
                <circle cx="12" cy="17.2" r="0.7" fill="currentColor" stroke="none" />
              </svg>
              <span>질문</span>
            </button>
            <span className="scope-divider" aria-hidden="true" />
            <span className="scope-label">실행</span>
            {(['write', 'edit', 'review'] as Exclude<ChatScope, 'ask'>[]).map((sc) => (
              <button
                key={sc}
                type="button"
                className={`scope-pill ${chatScope === sc ? 'active' : ''}`}
                aria-pressed={chatScope === sc}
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
            {activity && !editingMessageId ? (
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                <button type="button" className="send-btn stop-btn" onClick={cancelCurrentWork} aria-label="작업 중단" title="작업 중단"><span aria-hidden="true">■</span></button>
                <button type="button" className="send-btn" onClick={submit} aria-label="보내기" title={chatScope === 'ask' ? '질문 보내기' : chatScope === 'write' ? '초안 작성' : chatScope === 'edit' ? '첨삭까지 실행' : '리뷰까지 실행'}>↑</button>
              </div>
            ) : (
              <button type="button" className="send-btn" onClick={submit} aria-label="보내기" title={chatScope === 'ask' ? '질문 보내기' : chatScope === 'write' ? '초안 작성' : chatScope === 'edit' ? '첨삭까지 실행' : '리뷰까지 실행'}>↑</button>
            )}
          </div>
        </div>
      </div>
      {onResize && <ChatResizeHandle onResize={onResize} />}
    </aside>
  );
};
