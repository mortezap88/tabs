import { useState, type ReactNode } from 'react';
import { Globe, FileText, ExternalLink, Plus, X, Check } from 'lucide-react';
import type { NotepadRecord, SearchResultItem, SlotState } from '../shared/types';
import { NotepadModule } from './NotepadModule';
import { BrowserModule } from './BrowserModule';

interface FlexiblePaneProps {
  slot: SlotState;
  notepads: NotepadRecord[];
  isScrollTarget?: boolean;
  onSwap: (slotId: string, moduleType: 'notepad' | 'browser', resourceId?: string) => void;
  onCreateNotepad: (name: string, assignSlotId: string) => void;
  onPopOut: (slotId: string) => void;
  onSaveNote: (notepadId: string, content: string) => void;
  onBrowserNavigate: (slotId: string, urlOrQuery: string) => void;
  onBrowserBack: (slotId: string) => void;
  onBrowserForward: (slotId: string) => void;
  onBrowserReload: (slotId: string) => void;
  onBrowserSetResults?: (slotId: string, query: string, results: SearchResultItem[]) => void;
}

export function FlexiblePane({
  slot,
  notepads,
  isScrollTarget = false,
  onSwap,
  onCreateNotepad,
  onPopOut,
  onSaveNote,
  onBrowserNavigate,
  onBrowserBack,
  onBrowserForward,
  onBrowserReload,
  onBrowserSetResults,
}: FlexiblePaneProps) {
  const [creatingNote, setCreatingNote] = useState(false);
  const [newNoteName, setNewNoteName] = useState('');

  const activeNote =
    slot.moduleType === 'notepad'
      ? notepads.find((n) => n.id === slot.resourceId) || notepads[0]
      : null;

  const selectValue = slot.moduleType === 'browser' ? '__browser__' : activeNote?.id || '__browser__';

  const handleSelectChange = (value: string) => {
    if (value === '__new_note__') {
      setCreatingNote(true);
      return;
    }
    if (value === '__browser__') {
      onSwap(slot.id, 'browser');
    } else {
      onSwap(slot.id, 'notepad', value);
    }
  };

  const submitNewNote = () => {
    const trimmed = newNoteName.trim();
    if (!trimmed) return;
    onCreateNotepad(trimmed, slot.id);
    setNewNoteName('');
    setCreatingNote(false);
  };

  const moduleSwitcher: ReactNode = creatingNote ? (
    <div className="flex items-center gap-1 shrink-0">
      <input
        type="text"
        autoFocus
        value={newNoteName}
        onChange={(e) => setNewNoteName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submitNewNote();
          if (e.key === 'Escape') setCreatingNote(false);
        }}
        aria-label="New notepad name"
        placeholder="note name…"
        className="h-6 w-28 px-2 rounded bg-[var(--bg-input)] border border-[var(--accent-teal-border)] text-[11px] font-mono text-[var(--text-primary)] focus:outline-none"
      />
      <button
        type="button"
        onClick={submitNewNote}
        aria-label="Create notepad"
        className="h-6 w-6 rounded bg-[var(--accent-teal-bg)] text-[var(--accent-teal-text)] flex items-center justify-center"
      >
        <Check className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={() => setCreatingNote(false)}
        aria-label="Cancel new notepad"
        className="h-6 w-6 rounded bg-[var(--bg-hover)] text-[var(--text-muted)] flex items-center justify-center"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  ) : (
    <select
      value={selectValue}
      onChange={(e) => handleSelectChange(e.target.value)}
      aria-label={`Select module for ${slot.label} pane (${slot.id})`}
      title={slot.moduleType === 'browser' ? 'Switch pane module' : activeNote?.id}
      className={
        slot.moduleType === 'browser'
          ? 'h-6 w-6 appearance-none opacity-0 absolute inset-0 cursor-pointer'
          : 'h-6 max-w-[180px] px-1.5 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[11px] font-mono text-[var(--text-primary)] focus:border-[var(--accent-teal)] focus:outline-none truncate'
      }
    >
      <optgroup label="Notepads">
        {notepads.map((n) => (
          <option key={n.id} value={n.id}>
            {n.id}
          </option>
        ))}
        <option value="__new_note__">+ New notepad…</option>
      </optgroup>
      <optgroup label="Web">
        <option value="__browser__">browser:web</option>
      </optgroup>
    </select>
  );

  const popOutButton = (
    <button
      type="button"
      onClick={() => onPopOut(slot.id)}
      aria-label={`Pop out ${slot.id}`}
      title="Pop out"
      className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
    >
      <ExternalLink className="w-3 h-3" />
    </button>
  );

  const browserHeaderLeading = creatingNote ? (
    moduleSwitcher
  ) : (
    <div
      className="relative h-6 w-6 rounded flex items-center justify-center text-[#2563eb] dark:text-[#93c5fd] hover:bg-[var(--bg-hover)] shrink-0"
      title="Switch module (browser / notepad)"
    >
      <Globe className="w-3.5 h-3.5 pointer-events-none" />
      {moduleSwitcher}
    </div>
  );

  return (
    <section
      aria-label={`${slot.label} flexible pane (${slot.id})`}
      data-testid={`pane-${slot.id}`}
      className="flex flex-col h-full min-h-0 min-w-0 bg-[var(--bg-pane)] border-r border-[var(--border-subtle)] last:border-r-0"
    >
      {slot.moduleType === 'notepad' && activeNote ? (
        <>
          <div className="h-9 shrink-0 px-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <FileText className="w-3.5 h-3.5 text-[var(--accent-teal)] shrink-0" />
              {moduleSwitcher}
              {!creatingNote && (
                <button
                  type="button"
                  onClick={() => setCreatingNote(true)}
                  aria-label={`Create new notepad in ${slot.id}`}
                  title="New notepad"
                  className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                >
                  <Plus className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isScrollTarget && (
                <span
                  data-testid={`scroll-target-dot-${slot.id}`}
                  title="Active scroll target for voice commands"
                  className="w-1.5 h-1.5 rounded-full bg-[var(--accent-teal)] shrink-0"
                />
              )}
              {popOutButton}
            </div>
          </div>

          <div className="flex-1 min-h-0">
            <NotepadModule slotId={slot.id} note={activeNote} onSave={onSaveNote} />
          </div>
        </>
      ) : (
        <div className="flex-1 min-h-0">
          <BrowserModule
            slotId={slot.id}
            browser={slot.browser}
            headerLeading={browserHeaderLeading}
            headerTrailing={
              <>
                {isScrollTarget && (
                  <span
                    data-testid={`scroll-target-dot-${slot.id}`}
                    title="Active scroll target for voice commands"
                    className="w-1.5 h-1.5 rounded-full bg-[var(--accent-teal)] shrink-0"
                  />
                )}
                {popOutButton}
              </>
            }
            onNavigate={onBrowserNavigate}
            onBack={onBrowserBack}
            onForward={onBrowserForward}
            onReload={onBrowserReload}
            onSetResults={onBrowserSetResults}
          />
        </div>
      )}
    </section>
  );
}
