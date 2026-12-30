import { useState, useEffect, useRef } from 'react';
import { Sparkles } from 'lucide-react';
import type { NotepadRecord } from '../shared/types';

interface NotepadModuleProps {
  slotId?: string;
  note: NotepadRecord;
  onSave: (notepadId: string, content: string) => void;
}

export function NotepadModule({ slotId, note, onSave }: NotepadModuleProps) {
  const [draft, setDraft] = useState(note.content);
  const saveTimerRef = useRef<number | null>(null);
  const lastNoteIdRef = useRef(note.id);
  const lastServerContentRef = useRef(note.content);
  const pendingSaveRef = useRef<{ notepadId: string; content: string } | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const flushPendingSave = () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    if (pending) {
      pendingSaveRef.current = null;
      lastServerContentRef.current = pending.content;
      onSaveRef.current(pending.notepadId, pending.content);
    }
  };

  useEffect(() => {
    if (lastNoteIdRef.current !== note.id) {
      flushPendingSave();
      lastNoteIdRef.current = note.id;
      lastServerContentRef.current = note.content;
      setDraft(note.content);
      return;
    }
    if (lastServerContentRef.current !== note.content) {
      lastServerContentRef.current = note.content;
      pendingSaveRef.current = null;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setDraft(note.content);
    }
  }, [note.id, note.content]);

  useEffect(() => {
    return () => {
      flushPendingSave();
    };
  }, []);

  const handleChange = (next: string) => {
    setDraft(next);
    pendingSaveRef.current = { notepadId: note.id, content: next };
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      flushPendingSave();
    }, 300);
  };

  const activeHighlight =
    note.highlight && note.highlight.expiresAt > Date.now() ? note.highlight : null;

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--bg-pane)]">
      {activeHighlight && (
        <div
          data-testid="patch-highlight-banner"
          className="px-4 py-1.5 border-b border-[var(--accent-teal-border)] bg-[var(--accent-teal-bg)] flex items-center gap-1.5 text-[11px] text-[var(--accent-teal-text)] shrink-0"
        >
          <Sparkles className="w-3 h-3" />
          <span>
            Updated lines {activeHighlight.startLine}–{activeHighlight.endLine}
          </span>
        </div>
      )}

      <div
        data-scroll-container={slotId}
        className="flex-1 min-h-0 bg-[var(--bg-pane)]"
      >
        <textarea
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={flushPendingSave}
          aria-label={`Notepad editor for ${note.id}`}
          placeholder="Write your notes here…"
          className="w-full h-full resize-none overflow-y-auto bg-transparent px-5 py-4 font-sans text-[13.5px] leading-[1.7] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none whitespace-pre-wrap break-words"
        />
      </div>
    </div>
  );
}
