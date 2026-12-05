import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { WritingNote } from '../types/adr';
import { getWritingNotePoints, getWritingNoteTextLines, isVisibleInPane } from '../utils/writingNoteGeometry';
import { findWritingAnchor, makeWritingAnchorRange } from '../utils/writingNotes';
import { scheduleFrame, scheduleTimeout } from '../utils/timing';

interface A4WritingNotesProps {
  body: string;
  editorRef: RefObject<HTMLDivElement | null>;
  notes: WritingNote[];
  onChange: (id: string, text: string) => void;
  onRemove: (id: string) => void;
}

interface NoteConnections {
  pane: DOMRectReadOnly;
  lines: { id: string; points: string }[];
}

interface NoteBounce {
  id: number;
  lines: ReturnType<typeof getWritingNoteTextLines>;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
}

const NOTE_HIGHLIGHT = 'adr-writing-note';
const ACTIVE_NOTE_HIGHLIGHT = 'adr-writing-note-active';

export function A4WritingNotes({ body, editorRef, notes, onChange, onRemove }: A4WritingNotesProps) {
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [connections, setConnections] = useState<NoteConnections | null>(null);
  const [bounce, setBounce] = useState<NoteBounce | null>(null);
  const notesRef = useRef<HTMLElement>(null);
  const noteInputs = useRef(new Map<string, HTMLTextAreaElement>());
  const previousLength = useRef(notes.length);
  const positions = useMemo(() => notes.map((note) => note.anchor ? findWritingAnchor(body, note.anchor) : null), [body, notes]);

  useEffect(() => {
    if (notes.length > previousLength.current) {
      const input = noteInputs.current.get(notes[notes.length - 1].id);
      input?.focus();
    }
    previousLength.current = notes.length;
  }, [notes]);

  useEffect(() => {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    const frame = scheduleFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const ranges: Range[] = [];
      let activeRange: Range | null = null;
      notes.forEach((note, index) => {
        const position = positions[index];
        if (!note.anchor || position === null) return;
        const range = makeWritingAnchorRange(editor, position, note.anchor.text.length);
        if (!range) return;
        ranges.push(range);
        if (note.id === activeNote) activeRange = range;
      });
      if (ranges.length > 0) CSS.highlights.set(NOTE_HIGHLIGHT, new Highlight(...ranges));
      if (activeRange) CSS.highlights.set(ACTIVE_NOTE_HIGHLIGHT, new Highlight(activeRange));
    });
    return () => {
      cancelAnimationFrame(frame);
      CSS.highlights.delete(NOTE_HIGHLIGHT);
      CSS.highlights.delete(ACTIVE_NOTE_HIGHLIGHT);
    };
  }, [activeNote, editorRef, notes, positions]);

  useEffect(() => {
    const editor = editorRef.current;
    const pane = editor?.closest<HTMLElement>('.doc-pane');
    const paper = editor?.closest<HTMLElement>('.a4-sheet');
    if (!editor || !pane || !paper || typeof Range.prototype.getClientRects !== 'function'
      || positions.every((position) => position === null)) {
      setConnections(null);
      return;
    }

    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = scheduleFrame(() => {
        const bounds = pane.getBoundingClientRect();
        const paperBounds = paper.getBoundingClientRect();
        const lines: NoteConnections['lines'] = [];
        notes.forEach((note, index) => {
          const position = positions[index];
          const card = noteInputs.current.get(note.id)?.closest('.a4-sticky-note');
          const mention = card?.querySelector('.a4-sticky-mention');
          if (!note.anchor || position === null || !card || !mention) return;
          const range = makeWritingAnchorRange(editor, position, note.anchor.text.length);
          if (!range) return;
          const points = getWritingNotePoints(range, bounds, paperBounds, card.getBoundingClientRect(), mention.getBoundingClientRect());
          if (points) lines.push({ id: note.id, points });
        });
        setConnections(lines.length > 0 ? { pane: bounds, lines } : null);
      });
    };

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(pane);
    observer?.observe(editor);
    if (notesRef.current) observer?.observe(notesRef.current);
    pane.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      pane.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [editorRef, notes, positions]);

  useEffect(() => {
    if (!bounce) return;
    const timeout = scheduleTimeout(() => setBounce(null), 500);
    return () => window.clearTimeout(timeout);
  }, [bounce]);

  const revealAnchor = (note: WritingNote, position: number) => {
    const editor = editorRef.current;
    if (!editor || !note.anchor) return;
    const range = makeWritingAnchorRange(editor, position, note.anchor.text.length);
    if (!range) return;

    setActiveNote(note.id);
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') {
      const selection = editor.ownerDocument.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    const pane = editor.closest<HTMLElement>('.doc-pane');
    const paper = editor.closest<HTMLElement>('.a4-sheet');
    const line = range.getClientRects?.()[0];
    if (!pane || !line) return;

    const bounds = pane.getBoundingClientRect();
    if (!isVisibleInPane(line, bounds)) pane.scrollTop += line.top - bounds.top - pane.clientHeight * 0.3;
    const lines = getWritingNoteTextLines(range, bounds);
    if (lines.length === 0) return;

    const computed = getComputedStyle(editor);
    const zoom = paper ? Number.parseFloat(getComputedStyle(paper).getPropertyValue('zoom')) : 1;
    setBounce({
      id: performance.now(),
      lines,
      fontFamily: computed.fontFamily,
      fontSize: Number.parseFloat(computed.fontSize) * (zoom || 1),
      fontWeight: computed.fontWeight,
    });
  };

  if (notes.length === 0) return null;

  return (
    <>
      <aside className="a4-writing-notes" ref={notesRef} aria-label="본문 메모">
        {notes.map((note, index) => {
          const title = `메모 ${index + 1}`;
          const position = positions[index];
          const linked = note.anchor && position !== null;
          return (
            <section
              className={`a4-sticky-note${linked ? ' linked' : ''}${note.id === activeNote ? ' active' : ''}`}
              key={note.id}
              aria-label={title}
              onClick={(event) => {
                if (linked && !(event.target as Element).closest('button, textarea')) revealAnchor(note, position);
              }}
            >
              <header>
                <strong>{title}</strong>
                <button type="button" className="icon-xs" aria-label={`${title} 삭제`} onClick={() => onRemove(note.id)}>×</button>
              </header>
              {note.anchor && (
                <div className="a4-sticky-anchor">
                  {position === null ? (
                    <>
                      <span className="a4-sticky-mention">@{note.anchor.text}</span>
                      <small>현재 본문에서 이 구절을 찾을 수 없습니다.</small>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="a4-sticky-mention"
                      title={`@${note.anchor.text}`}
                      aria-current={note.id === activeNote ? 'location' : undefined}
                      onClick={() => revealAnchor(note, position)}
                    >@{note.anchor.text}</button>
                  )}
                </div>
              )}
              <textarea
                aria-label={title}
                placeholder="메모를 입력하세요"
                value={note.text}
                rows={3}
                ref={(node) => {
                  if (node) noteInputs.current.set(note.id, node);
                  else noteInputs.current.delete(note.id);
                }}
                onChange={(event) => onChange(note.id, event.target.value)}
              />
            </section>
          );
        })}
      </aside>
      {connections && createPortal(
        <svg
          className="a4-note-connectors"
          aria-hidden="true"
          width={connections.pane.width}
          height={connections.pane.height}
          style={{ left: connections.pane.left, top: connections.pane.top }}
        >
          {connections.lines.map(({ id, points }) => (
            <polyline key={id} points={points} className={id === activeNote ? 'active' : undefined} />
          ))}
        </svg>,
        document.body,
      )}
      {bounce && createPortal(
        <div key={bounce.id} aria-hidden="true">
          {bounce.lines.map((line) => (
            <span
              key={`${line.left}:${line.top}`}
              className="a4-note-bounce-text"
              style={{
                left: line.left, top: line.top, lineHeight: `${line.height}px`,
                fontFamily: bounce.fontFamily, fontSize: bounce.fontSize, fontWeight: bounce.fontWeight,
              }}
            >{line.text}</span>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
