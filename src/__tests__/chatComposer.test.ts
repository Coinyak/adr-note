import { afterEach, describe, expect, test } from 'vitest';
import { appendChatQuote } from '../utils/chatComposer';

describe('채팅 인용 삽입', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  test('인용문 뒤에 커서를 두어 이어 쓴 지시문이 인용 뒤에 붙는다', () => {
    const composer = document.createElement('div');
    composer.setAttribute('contenteditable', 'true');
    composer.textContent = '앞선 지시문 ';
    document.body.appendChild(composer);

    appendChatQuote(composer, '합성 인용 구절');

    expect(composer.textContent).toContain('"합성 인용 구절"');
    expect(composer.textContent?.endsWith('"합성 인용 구절" ')).toBe(true);

    const selection = window.getSelection();
    expect(selection?.rangeCount).toBe(1);
    const range = selection!.getRangeAt(0);
    expect(range.collapsed).toBe(true);
    expect(range.startContainer).toBe(composer);
    expect(range.startOffset).toBe(composer.childNodes.length);
  });
});
