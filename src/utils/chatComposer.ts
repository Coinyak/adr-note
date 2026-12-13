/**
 * 본문에서 고른 구절을 채팅 입력창 끝에 인용 블록으로 붙이고,
 * 이어서 쓰는 지시문이 인용문 뒤에 입력되도록 커서를 입력창 맨 끝으로 옮긴다.
 */
export function appendChatQuote(composer: HTMLElement, quote: string): void {
  const span = document.createElement('span');
  span.className = 'chat-inline-quote';
  span.setAttribute('contenteditable', 'false');
  span.textContent = `"${quote}"`;
  composer.appendChild(span);
  composer.appendChild(document.createTextNode(' '));
  composer.focus();
  composer.dispatchEvent(new Event('input', { bubbles: true }));

  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(composer);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}
