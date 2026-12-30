import { useRef, useEffect } from 'react';
import {
  Undo2,
  Settings,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { WorkspaceState } from '../shared/types';

interface TopBarProps {
  state: WorkspaceState;
  connected: boolean;
  onToggleAwake: () => void;
  isAwake: boolean;
  liveTranscript?: string;
  sttLang?: 'en-US' | 'fa-IR';
  onToggleSttLang?: () => void;
  onToggleOutputMode: () => void;
  onUndo: () => void;
  onOpenSettings: () => void;
}

export function TopBar({
  state,
  connected,
  onToggleAwake,
  isAwake,
  liveTranscript,
  sttLang = 'en-US',
  onToggleSttLang,
  onToggleOutputMode,
  onUndo,
  onOpenSettings,
}: TopBarProps) {
  const transcriptRef = useRef<HTMLDivElement>(null);
  const displayedTranscript = isAwake
    ? (liveTranscript !== undefined ? liveTranscript : state.liveTranscript)
    : '';

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el || !displayedTranscript) return;
    el.scrollTop = el.scrollHeight;
  }, [displayedTranscript]);

  const isSpeak = state.outputMode === 'SPEAK';

  return (
    <header className="min-h-11 py-1.5 shrink-0 w-full bg-[var(--bg-header)] border-b border-[var(--border-subtle)] px-3 flex items-center justify-between gap-2.5 select-none z-30">
      {/* Left: Language badge + Always-present Voice Status / Transcript Box */}
      <div className="flex items-center gap-2 flex-1 min-w-0">
        {onToggleSttLang && (
          <button
            type="button"
            onClick={onToggleSttLang}
            data-testid="stt-lang-badge"
            aria-label={
              sttLang === 'fa-IR'
                ? 'Persian STT active. Click or say "deactivate Persian" to switch back to English.'
                : 'English STT active. Click or say "activate Persian" to switch to Persian.'
            }
            title={
              sttLang === 'fa-IR'
                ? 'Persian STT (fa-IR) active — say "deactivate Persian" or click to switch to English'
                : 'English STT (en-US) active — say "activate Persian" or click to switch to Persian'
            }
            className={`h-7 px-2 rounded-md text-[10px] font-mono font-semibold border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-teal)]/60 ${
              sttLang === 'fa-IR'
                ? 'bg-[var(--accent-amber-bg)] border-[var(--accent-amber-border)] text-[var(--accent-amber-text)]'
                : 'bg-[var(--bg-hover)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)]'
            }`}
          >
            {sttLang === 'fa-IR' ? 'FA' : 'EN'}
          </button>
        )}

        <div
          ref={transcriptRef}
          role="button"
          tabIndex={0}
          onClick={onToggleAwake}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleAwake();
            }
          }}
          aria-pressed={isAwake}
          aria-label={
            isAwake
              ? 'Active listening mode. Say "don\'t listen" or click to sleep.'
              : 'Asleep. Say "listen to me" or click to wake.'
          }
          title={
            isAwake
              ? `Say "${state.settings.cancelPhrase}" to sleep, "${state.settings.sendPhrase}" to submit (or click / Ctrl+Space)`
              : `Say "${state.settings.wakePhrase}" to start capturing (or click / Ctrl+Space)`
          }
          data-testid="live-transcript-preview"
          data-voice-state={isAwake ? 'awake' : 'asleep'}
          dir="auto"
          className={`flex-1 min-w-0 min-h-7 max-h-[98px] overflow-y-auto px-2.5 py-1 rounded-md border text-[11px] font-mono leading-[18px] whitespace-pre-wrap break-words cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-teal)]/60 ${
            isAwake
              ? 'bg-[var(--accent-rose-bg)] border-[var(--accent-rose-border)] text-[var(--accent-rose-text)] select-text'
              : 'bg-[var(--bg-hover)] border-[var(--border-subtle)] text-[var(--text-muted)]'
          }`}
        >
          {isAwake
            ? displayedTranscript || `Listening… say "${state.settings.sendPhrase}" to submit`
            : `Asleep · say "${state.settings.wakePhrase}"`}
        </div>
      </div>

      {/* Right: SILENT/SPEAK, Undo, Settings */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleOutputMode}
          aria-label={`Output mode is ${state.outputMode}. Click to toggle.`}
          title="SILENT = text only, SPEAK = concise TTS readout"
          className={`h-7 px-2 rounded-md text-[11px] font-mono font-medium flex items-center gap-1 border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-teal)]/60 ${
            isSpeak
              ? 'bg-[var(--accent-teal-bg)] border-[var(--accent-teal-border)] text-[var(--accent-teal-text)]'
              : 'bg-[var(--bg-hover)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)]'
          }`}
        >
          {isSpeak ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
          <span className="hidden sm:inline">{state.outputMode}</span>
        </button>

        <button
          type="button"
          onClick={onUndo}
          disabled={state.undoStack.length === 0}
          aria-label={`Undo last change (${state.undoStack.length} available)`}
          title={state.undoStack[0] ? `Undo: ${state.undoStack[0].summary}` : 'Undo stack empty'}
          className="h-7 px-2 rounded-md text-[11px] font-mono font-medium flex items-center gap-1 border bg-[var(--bg-hover)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-teal)]/60"
        >
          <Undo2 className="w-3 h-3" />
          <span className="hidden sm:inline">Undo</span>
          {state.undoStack.length > 0 && (
            <span className="text-[10px] text-[var(--text-muted)] tabular-nums">{state.undoStack.length}</span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open workspace settings"
          title={connected ? 'Workspace Settings' : 'Workspace Settings (reconnecting to bus)'}
          className="h-7 w-7 rounded-md flex items-center justify-center border bg-[var(--bg-hover)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-active)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-teal)]/60"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
