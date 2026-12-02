import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { WritingNote } from '../types/adr';
import { findWritingAnchor, makeWritingAnchorRange } from '../utils/writingNotes';

interface A4WritingNotesProps {
  body: string;
  editorRef: RefObject<HTMLDivElement | null>;
  notes: WritingNote[];
  onChange: (id: string, text: string) => void;
  onRemove: (id: string) => void;
}

const NOTE_HIGHLIGHT = 'adr-writing-note';
const ACTIVE_NOTE_HIGHLIGHT = 'adr-writing-note-active';

export function A4WritingNotes({ body, editorRef, notes, onChange, onRemove }: A4WritingNotesProps) {
  const [activeNote, setActiveNote] = useState<string | null>(null);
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
    const frame = requestAnimationFrame(() => {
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
    const line = range.getClientRects()[0];
    if (pane && line) {
      pane.scrollBy({ top: line.top - pane.getBoundingClientRect().top - pane.clientHeight * 0.3, behavior: 'smooth' });
    }
  };

  if (notes.length === 0) return null;

  return (
    <aside className="a4-writing-notes" aria-label="본문 메모">
      {notes.map((note, index) => {
        const title = `메모 ${index + 1}`;
        const position = positions[index];
        return (
          <section className={`a4-sticky-note${note.id === activeNote ? ' active' : ''}`} key={note.id} aria-label={title}>
            <header>
              <strong>{title}</strong>
              <button type="button" className="icon-xs" aria-label={`${title} 삭제`} onClick={() => onRemove(note.id)}>×</button>
            </header>
            {note.anchor && (
              <div className="a4-sticky-anchor">
                <q>{note.anchor.text}</q>
                {position === null ? (
                  <small>현재 본문에서 이 구절을 찾을 수 없습니다.</small>
                ) : (
                  <button type="button" className="btn-xs" onClick={() => revealAnchor(note, position)}>본문 위치 보기</button>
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
  );
}
