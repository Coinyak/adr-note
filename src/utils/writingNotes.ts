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

/** Captures a DOM selection as plain-text offsets within one A4 editor root. */
export function captureSelectionOffsets(
  editor: HTMLElement,
  range: Range,
): { start: number; end: number } | null {
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  return {
    start: plainTextOffset(editor, range.startContainer, range.startOffset),
    end: plainTextOffset(editor, range.endContainer, range.endOffset),
  };
}

const BLOCK_SELECTOR = 'div,p,li,blockquote,pre,tr';

function plainTextOffset(editor: HTMLElement, container: Node, offset: number): number {
  let total = 0;
  let hasBlockContent = false;
  let stopped = false;
  const visit = (node: Node) => {
    if (stopped) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (node === container) {
        total += Math.min(Math.max(0, offset), text.length);
        stopped = true;
        return;
      }
      total += text.length;
      if (text.length > 0) hasBlockContent = true;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    if (element.tagName === 'BR') {
      total += 1;
      hasBlockContent = true;
      return;
    }
    const isBlock = element.matches(BLOCK_SELECTOR);
    if (isBlock && hasBlockContent) total += 1;
    if (element === container) {
      for (const child of Array.from(element.childNodes).slice(0, offset)) visit(child);
      stopped = true;
      return;
    }
    for (const child of Array.from(element.childNodes)) visit(child);
    if (isBlock && (element.textContent ?? '').length > 0) hasBlockContent = true;
  };
  visit(editor);
  return total;
}

export function findWritingAnchor(rawBody: string, anchor: WritingNoteAnchor): number | null {
  if (!anchor.text) return null;
  const body = anchorText(rawBody);
  const first = body.indexOf(anchor.text);
  if (first < 0) return null;
  const hasOtherOccurrences = body.indexOf(anchor.text, first + 1) >= 0;
  if (!hasOtherOccurrences && anchor.unique) return first;

  const hasBefore = anchor.before.length > 0;
  const hasAfter = anchor.after.length > 0;
  if (!hasBefore && !hasAfter) return null;
  // A document boundary cannot identify which repeated passage survived a deletion.
  if (!hasOtherOccurrences && (!hasBefore || !hasAfter)) return null;

  const matchesContext = (position: number) => (
    (!hasBefore || body.endsWith(anchor.before, position)) &&
    (!hasAfter || body.startsWith(anchor.after, position + anchor.text.length))
  );
  if (body.startsWith(anchor.text, anchor.start) && matchesContext(anchor.start)) return anchor.start;

  let match: number | null = null;
  for (let position = first; position >= 0; position = body.indexOf(anchor.text, position + 1)) {
    if (!matchesContext(position)) continue;
    if (match !== null) return null;
    match = position;
  }
  return match;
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
