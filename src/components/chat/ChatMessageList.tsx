import React, { useEffect, useRef, useState } from 'react';
import type {
  ChatChoiceId,
  ChatChoicePrompt,
  ChatFieldJump,
  ChatMessage,
  ChatProposalCardItem,
} from '../../types/adr';
import { safeMedicalSourceUrl } from '../../utils/medicalSources';
import { ChatMarkdown } from '../ChatMarkdown';
import { MeddraChatResult } from '../meddra/MeddraChatResult';
import { EmrRepullHitList } from '../emr/EmrRepullHitList';
import { editableMessageContent } from './editableMessage';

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

  if (prompt.options.some((option) => option.id === 'rule_answer')) {
    return (
      <fieldset
        className={`chat-choice-card chat-rule-confirm ${resolved ? 'resolved' : ''}`}
        aria-label={prompt.question}
        data-testid={prompt.options.length > 1 ? 'chat-rule-confirm-card' : 'chat-rule-applied-card'}
        disabled={resolved}
      >
        <div className="chat-rule-confirm-title">{prompt.question}</div>
        {prompt.originalRequest && <div className="chat-rule-confirm-details">{prompt.originalRequest}</div>}
        {resolved ? (
          <div className="chat-choice-resolved">
            선택됨 · {prompt.options.find((item) => item.id === prompt.resolvedOptionId)?.label}
          </div>
        ) : (
          <div className="chat-rule-confirm-actions">
            {prompt.options.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`btn-xs ${option.id === 'rule_save' ? 'primary' : ''}`}
                aria-label={option.label}
                onClick={() => onResolve(messageId, option.id, option.label)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
      </fieldset>
    );
  }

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

interface ChatMessageListProps {
  messages: ChatMessage[];
  messagesRef: React.RefObject<HTMLDivElement | null>;
  expandedMessages: Record<string, boolean>;
  setExpandedMessages: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  editingMessageId: string | null;
  onResolveChoice: (messageId: string, optionId: ChatChoiceId, request: string) => void;
  onJumpToField?: (jump: ChatFieldJump) => void;
  onRetryLiterature?: (messageId: string) => void;
  onApplyProposalCard?: (messageId: string, card: ChatProposalCardItem) => void;
  onUndoChatAction?: (messageId: string) => void;
  onCopyText?: (text: string) => void;
  onOpenSpan?: (spanId: string) => void;
  onOpenRules: () => void;
  beginEditing: (message: ChatMessage) => void;
}

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  messages, messagesRef, expandedMessages, setExpandedMessages, editingMessageId,
  onResolveChoice, onJumpToField, onRetryLiterature, onApplyProposalCard, onUndoChatAction,
  onCopyText, onOpenSpan, onOpenRules, beginEditing,
}) => (
      <div className="chat-messages" ref={messagesRef}>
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
                  m.meddraTable ? <MeddraChatResult table={m.meddraTable} /> : <ChatMarkdown text={m.text} />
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
                {m.sender === 'ai' && m.contextSnapshot && (
                  <details className="msg-context-snapshot">
                    <summary>요청에 전달한 규칙·맥락 보기</summary>
                    {onCopyText && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => onCopyText(m.contextSnapshot!)}
                      >
                        규칙·맥락 복사
                      </button>
                    )}
                    <pre>{m.contextSnapshot}</pre>
                  </details>
                )}
                {m.sender === 'ai' && m.emrRepullHits && m.emrRepullHits.length > 0 && (
                  <EmrRepullHitList hits={m.emrRepullHits} onOpenSpan={onOpenSpan} />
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
                {m.sender === 'ai' && !m.meddraTable && m.text.trim() && onCopyText && (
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
);
