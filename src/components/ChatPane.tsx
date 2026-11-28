import React, { useRef, useState } from 'react';
import type { ChatScope, LlmConfig, ProviderKind, ProviderStatus } from '../types/adr';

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
  onChangeProvider: (p: ProviderKind) => void;
  onChangeModel: (model: string) => void;
  workspacePath: string;
  composerRef: React.RefObject<HTMLDivElement | null>;
  onSend: (text: string, attachments: string[], imagesBase64?: string[], attachedTexts?: string[]) => void;
  onReset: () => void;
  onClose: () => void;
  onOpenWiki: () => void;
  onOpenLlmSettings: () => void;
}

const PROVIDER_SHORT_LABELS: Record<ProviderKind, string> = {
  auto: '자동',
  codexCli: 'Codex',
  claudeCli: 'Claude CLI',
  geminiCli: 'Gemini CLI',
  ollamaLocal: 'Ollama 로컬',
  ollamaCloud: 'Ollama 클라우드',
  openAiApi: 'OpenAI API',
  anthropicApi: 'Claude API',
  geminiApi: 'Gemini API',
  openRouterApi: 'OpenRouter',
  customOpenAi: '사내 API',
};

export const ChatPane: React.FC<ChatPaneProps> = ({
  messages,
  chatScope,
  setChatScope,
  llmConfig,
  providerStatuses,
  onChangeProvider,
  onChangeModel,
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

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
        <div className="chat-welcome">
          <h4>초안 작성 · 첨삭 · 리뷰를 대화로 지시하세요</h4>
          <p>
            EMR 경과기록, PDF/이미지(Ctrl+V)를 넣고 실행 범위(<b>쓰기만</b> / <b>첨삭까지</b> / <b>리뷰까지</b>)를 고르세요.
          </p>
          <div className="quick-prompts">
            <button type="button" className="quick-pill" onClick={() => { setChatScope('write'); onSend('원문 EMR 정리해서 A4에 작성해줘 (환자정보 포함)', []); }}>
              원문 EMR 정리해서 A4에 작성 (환자정보 포함)
            </button>
            <button type="button" className="quick-pill" onClick={() => { setChatScope('edit'); onSend('맞춤법·의학용어 첨삭까지만 바로 반영해줘', []); }}>
              맞춤법·의학용어 첨삭까지만 실행
            </button>
            <button type="button" className="quick-pill" onClick={() => { setChatScope('review'); onSend('쓰기부터 인과성·문헌 리뷰까지 한 번에 완료해줘', []); }}>
              쓰기 → 첨삭 → 리뷰 한 번에 실행
            </button>
          </div>
        </div>

        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.sender}`}>
            <div className="msg-bubble">{m.text}</div>
            <div className="msg-meta">{m.meta}</div>
          </div>
        ))}
      </div>

      <div className="chat-composer-wrap">
        {pop === 'model' && (
          <div className="mini-pop open" style={{ maxHeight: 330, overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <h5 style={{ margin: 0 }}>AI 연결 · 모델 선택</h5>
              <button type="button" className="btn-xs" onClick={() => { setPop(null); onOpenLlmSettings(); }}>상세 키·구독 설정</button>
            </div>
            {(() => {
              const curModels =
                providerStatuses.find((p) => p.id === llmConfig.provider)?.models ||
                providerStatuses.flatMap((p) => (p.available ? p.models : []));
              return (
                <div style={{ marginBottom: 8 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 3 }}>사용할 모델 (LLM)</div>
                  <select
                    aria-label="채팅 모델 선택"
                    className="policy-select"
                    style={{ width: '100%' }}
                    value={llmConfig.model}
                    onChange={(e) => onChangeModel(e.target.value)}
                  >
                    <option value="">기본 모델 (자동)</option>
                    {Array.from(new Set(curModels)).map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>
              );
            })()}
            {(
              [
                ['auto', '자동 (구독 CLI / Ollama / API)'],
                ['codexCli', 'ChatGPT · Codex 구독 CLI'],
                ['claudeCli', 'Claude Code 구독 CLI'],
                ['geminiCli', 'Google Gemini 구독 CLI'],
                ['ollamaLocal', 'Ollama 로컬 (127.0.0.1)'],
                ['ollamaCloud', 'Ollama Cloud 구독 (ollama.com)'],
                ['openAiApi', 'OpenAI API 키'],
                ['anthropicApi', 'Anthropic Claude API 키'],
                ['geminiApi', 'Google Gemini API 키'],
                ['openRouterApi', 'OpenRouter API 키'],
                ['customOpenAi', '사내 지정 OpenAI 호환 API'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`mini-opt ${llmConfig.provider === k ? 'active' : ''}`}
                onClick={() => {
                  onChangeProvider(k);
                }}
              >
                <span>{lbl}</span>
                <span>{llmConfig.provider === k ? '✓' : ''}</span>
              </button>
            ))}
          </div>
        )}

        {pop === 'folder' && (
          <div className="mini-pop open">
            <h5>작업 폴더 · LLM Wiki 연결</h5>
            <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginBottom: 6 }}>
              경로: <code>{workspacePath}</code><br />
              컴파일된 요약(<code>.adr-note/wiki/index.md</code>)만 읽어 토큰 소모를 줄입니다.
            </div>
            <button type="button" className="btn-xs primary" onClick={() => { setPop(null); onOpenWiki(); }}>
              지식 요약 · 참고자료 관리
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
            data-placeholder="EMR 원문, 환자 정보, 이미지(Ctrl+V)를 붙여넣거나 요청을 입력하세요…"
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
              <button type="button" className="cmp-btn" onClick={() => setPop(pop === 'model' ? null : 'model')}>
                {PROVIDER_SHORT_LABELS[llmConfig.provider]}{llmConfig.model ? ` · ${llmConfig.model}` : ''} ▾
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
