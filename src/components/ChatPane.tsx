import React, { useEffect, useRef, useState } from 'react';
import type {
  ChatChoiceId,
  ChatFieldJump,
  ChatMessage,
  ChatProposalCardItem,
  ChatScope,
  ChatSendOptions,
  ChatStructuredContext,
  ChatThread,
  LlmConfig,
  ProviderKind,
  ProviderStatus,
  ReasoningEffort,
} from '../types/adr';
import { parseInProgressScopeNarrow } from '../domain/chatActions';
import { editableMessageContent } from './chat/editableMessage';
import { ChatMessageList } from './chat/ChatMessageList';
import { ChatComposer, type ChatAttachment } from './chat/ChatComposer';
import { ChatResizeHandle } from './ChatResizeHandle';
import { LiveReviewFlow } from './LiveReviewFlow';
import { Mascot, type MascotActivity } from './Mascot';

interface ChatPaneProps {
  messages: ChatMessage[];
  activity?: MascotActivity;
  activityStartedAt?: number;
  activityLines?: string[];
  completedWork?: import('../workspace/ai/useMascotWorkState').CompletedMascotWork;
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
  onOpenSpan?: (spanId: string) => void;
  onPromoteRepullSpan?: (messageId: string, hit: import('../types/emrIndex').EmrSpanSearchHit) => void | Promise<void>;
  onNewThread: () => void;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onClose: () => void;
  onOpenWiki: () => void;
  onOpenRules: () => void;
  onOpenLlmSettings: () => void;
  structuredContextRef?: React.MutableRefObject<ChatStructuredContext>;
}

const MASCOT_ACTIVITIES = {
  answer: { pose: 'thinking', label: '답변 준비 중…' },
  draft: { pose: 'writing', label: '보고서 작업 중…' },
  edit: { pose: 'writing', label: '첨삭 중…' },
  review: { pose: 'thinking', label: '리뷰 중…' },
} as const satisfies Record<MascotActivity, { pose: 'thinking' | 'writing'; label: string }>;



export type { ChatAttachment };

export const ChatPane: React.FC<ChatPaneProps> = ({
  messages,
  activity,
  activityStartedAt,
  activityLines,
  completedWork,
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
  onOpenSpan,
  onPromoteRepullSpan,
  onNewThread,
  onSelectThread,
  onDeleteThread,
  onClose,
  onOpenWiki,
  onOpenRules,
  onOpenLlmSettings,
  structuredContextRef,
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

  const beginEditing = (message: ChatMessage) => {
    if (message.sender !== 'user' || editingMessageId) return;
    const content = editableMessageContent(message);
    draftBeforeEditRef.current = composerRef.current?.innerHTML ?? '';
    setEditingMessageId(message.id);
    setAttachments([]);
    if (composerRef.current) {
      composerRef.current.textContent = content.text;
      composerRef.current.focus();
      composerRef.current.dispatchEvent(new Event('input', { bubbles: true }));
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
      composerRef.current.dispatchEvent(new Event('input', { bubbles: true }));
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
    if (activity && !editingMessageId && !(attachments.length === 0 && parseInProgressScopeNarrow(raw))) return;
    if (!raw && attachments.length === 0) return;
    const labels = attachments.map((a) => a.label);
    const images = attachments.map((a) => a.imageBase64).filter((x): x is string => Boolean(x));
    const texts = attachments.map((a) => a.textContent).filter((x): x is string => Boolean(x));
    onSend(raw, labels, images, texts, {
      ...(editingMessageId ? { editedMessageId: editingMessageId } : {}),
      ...(structuredContextRef?.current ? { structuredContext: structuredContextRef.current } : {}),
    });
    if (composerRef.current) composerRef.current.innerHTML = '';
    setAttachments([]);
    setEditingMessageId(null);
  };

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

      <ChatMessageList
        messages={messages}
        messagesRef={chatMessagesRef}
        expandedMessages={expandedMessages}
        setExpandedMessages={setExpandedMessages}
        editingMessageId={editingMessageId}
        onResolveChoice={onResolveChoice}
        onJumpToField={onJumpToField}
        onRetryLiterature={onRetryLiterature}
        onApplyProposalCard={onApplyProposalCard}
        onUndoChatAction={onUndoChatAction}
        onCopyText={onCopyText}
        onOpenSpan={onOpenSpan}
        onPromoteRepullSpan={onPromoteRepullSpan}
        onOpenRules={onOpenRules}
        beginEditing={beginEditing}
      />

      <div className="chat-mascot-dock">
        <Mascot pose={mascot?.pose ?? 'idle'} className="chat-state-mascot" />
        <LiveReviewFlow
          activity={activity}
          activityLines={activityLines}
          completedWork={completedWork}
          activityStartedAt={activityStartedAt}
          label={mascot?.label}
          cancelledActivity={cancelledActivity}
          cancellationSerial={cancellationSerial}
          latestMessage={messages[messages.length - 1]}
          errorMessage={activityError}
          contextKey={activeThreadId}
        />
      </div>

      <ChatComposer
        composerRef={composerRef}
        composerWrapRef={composerWrapRef}
        fileInputRef={fileInputRef}
        imageInputRef={imageInputRef}
        pop={pop}
        setPop={setPop}
        chatScope={chatScope}
        setChatScope={setChatScope}
        attachments={attachments}
        setAttachments={setAttachments}
        editingMessageId={editingMessageId}
        editingAttachments={editingAttachments}
        cancelEditing={cancelEditing}
        activity={activity}
        cancelCurrentWork={cancelCurrentWork}
        submit={submit}
        llmConfig={llmConfig}
        providerStatuses={providerStatuses}
        onSelectLlm={onSelectLlm}
        onChangeReasoningEffort={onChangeReasoningEffort}
        onRefreshProviders={onRefreshProviders}
        onOpenLlmSettings={onOpenLlmSettings}
        onOpenWiki={onOpenWiki}
        workspacePath={workspacePath}
        structuredContext={structuredContextRef?.current}
      />

      {onResize && <ChatResizeHandle onResize={onResize} />}
    </aside>
  );
};
