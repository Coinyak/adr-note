export function isVisibleInPane(rect: DOMRectReadOnly, pane: DOMRectReadOnly): boolean {
  return rect.right > pane.left && rect.left < pane.right && rect.bottom > pane.top && rect.top < pane.bottom;
}

export function getWritingNotePoints(
  range: Range,
  pane: DOMRectReadOnly,
  paper: DOMRectReadOnly,
  card: DOMRectReadOnly,
  mention: DOMRectReadOnly,
): string | null {
  if (!isVisibleInPane(mention, pane)) return null;
  const visibleRects = Array.from(range.getClientRects()).filter((rect) => isVisibleInPane(rect, pane));
  const source = visibleRects[visibleRects.length - 1];
  if (!source) return null;

  const beside = card.left >= paper.right - 1;
  const startX = Math.min(source.right, pane.right - 4);
  const startY = (source.top + source.bottom) / 2;
  const endX = beside ? card.left : card.right;
  const endY = (mention.top + mention.bottom) / 2;
  const bendX = endX;
  const point = (x: number, y: number) => `${Math.round(x - pane.left)},${Math.round(y - pane.top)}`;
  return [point(startX, startY), point(bendX, startY), point(endX, endY)].join(' ');
}

interface WritingNoteTextLine {
  text: string;
  left: number;
  right: number;
  top: number;
  height: number;
}

// Measure visible glyphs without inserting wrappers into the editable body.
export function getWritingNoteTextLines(range: Range, pane: DOMRectReadOnly): WritingNoteTextLine[] {
  const lines: WritingNoteTextLine[] = [];
  const root = range.commonAncestorContainer;
  const document = root.ownerDocument;
  if (!document) return lines;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const glyph = document.createRange();
  const first = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();

  for (let node = first; node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const text = node.textContent ?? '';
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : text.length;
    glyph.setStart(node, start);
    glyph.setEnd(node, end);
    if (!isVisibleInPane(glyph.getBoundingClientRect(), pane)) continue;

    let offset = start;
    for (const char of text.slice(start, end)) {
      glyph.setStart(node, offset);
      offset += char.length;
      glyph.setEnd(node, offset);
      const box = glyph.getBoundingClientRect();
      if (!box.width || !isVisibleInPane(box, pane)) continue;

      const last = lines[lines.length - 1];
      if (last && Math.abs(last.top - box.top) < 1 && Math.abs(last.right - box.left) < 2) {
        last.text += char;
        last.right = box.right;
      } else {
        lines.push({ text: char, left: box.left, right: box.right, top: box.top, height: box.height });
      }
    }
  }
  return lines;
}
