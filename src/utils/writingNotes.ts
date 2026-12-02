import type { WritingNoteAnchor } from '../types/adr';

const CONTEXT_LENGTH = 32;

function anchorText(text: string): string {
  return text.replace(/[\r\n]/g, '').replace(/\u00a0/g, ' ');
}

export function captureWritingAnchor(editor: HTMLElement, range: Range): WritingNoteAnchor | null {
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  const text = anchorText(range.toString());
  if (!text.trim()) return null;

  const preceding = editor.ownerDocument.createRange();
  preceding.selectNodeContents(editor);
  preceding.setEnd(range.startContainer, range.startOffset);
  const start = anchorText(preceding.toString()).length;
  const body = anchorText(editor.textContent ?? '');
  if (body.slice(start, start + text.length) !== text) return null;

  return {
    text,
    start,
    before: body.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    after: body.slice(start + text.length, start + text.length + CONTEXT_LENGTH),
    unique: body.indexOf(text) === start && body.indexOf(text, start + 1) === -1,
  };
}

export function findWritingAnchor(rawBody: string, anchor: WritingNoteAnchor): number | null {
  if (!anchor.text) return null;
  const body = anchorText(rawBody);
  const contextMatches = (position: number) => {
    const end = position + anchor.text.length;
    const before = anchor.before ? body.endsWith(anchor.before, position) : position === 0;
    const after = anchor.after ? body.startsWith(anchor.after, end) : end === body.length;
    return Number(before) + Number(after);
  };
  if (body.startsWith(anchor.text, anchor.start) && contextMatches(anchor.start) === 2) return anchor.start;

  const first = body.indexOf(anchor.text);
  if (first < 0) return null;
  const second = body.indexOf(anchor.text, first + 1);
  if (second < 0 && anchor.unique) return first;

  let best: number | null = null;
  let bestScore = 0;
  for (let position = first; position >= 0; position = body.indexOf(anchor.text, position + 1)) {
    const score = contextMatches(position);
    if (score > bestScore) {
      best = position;
      bestScore = score;
    } else if (score === bestScore) {
      best = null;
    }
  }
  return best;
}

export function makeWritingAnchorRange(editor: HTMLElement, start: number, length: number): Range | null {
  if (start < 0 || length <= 0) return null;

  const walker = editor.ownerDocument.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const range = editor.ownerDocument.createRange();
  const end = start + length;
  let position = 0;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    for (let offset = 0; offset < text.length; offset++) {
      if (text[offset] === '\n' || text[offset] === '\r') continue;
      if (position === start) range.setStart(node, offset);
      position++;
      if (position === end) {
        range.setEnd(node, offset + 1);
        return range;
      }
    }
  }
  return null;
}
