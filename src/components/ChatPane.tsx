import { useState, useRef, useEffect, type FormEvent, type KeyboardEvent } from 'react';
import { Check, X, AlertTriangle } from 'lucide-react';
import type { ChatMessage, DomainTag, PendingDraft, WorkspaceState } from '../shared/types';

interface ChatPaneProps {
  state: WorkspaceState;
  onSubmitMessage: (text: string, offTheRecord: boolean) => Promise<void>;
  onApproveDraft: (draftId: string) => void;
  onCancelDraft: (draftId: string) => void;
}

const TAG_COLORS: Record<DomainTag, string> = {
  repair: 'text-[#0f766e] dark:text-[#5eead4]',
  personal: 'text-[#6d28d9] dark:text-[#c4b5fd]',
  study: 'text-[#1d4ed8] dark:text-[#93c5fd]',
  general: 'text-[var(--text-muted)]',
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function ChatPane({
  state,
  onSubmitMessage,
  onApproveDraft,
  onCancelDraft,
}: ChatPaneProps) {
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const pendingDrafts = state.pendingDrafts.filter((d) => d.status === 'pending');

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages.length, pendingDrafts.length]);

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setInput('');
    try {
      await onSubmitMessage(trimmed, false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <section
      aria-label="Main Chat Hub"
      className="flex flex-col h-full min-h-0 bg-[var(--bg-pane)] border-r border-[var(--border-subtle)]"
    >
      {/* Conversation Stream */}
      <div
        data-scroll-container="chat"
        className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3"
      >
        {state.messages.map((msg: ChatMessage) => {
          const isUser = msg.role === 'user';
          const isError = Boolean(msg.meta?.error);
          return (
            <article key={msg.id} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
              <div className="flex items-center gap-1.5 mb-1 px-0.5 text-[10px] font-mono text-[var(--text-muted)]">
                <span className={isError ? 'text-[var(--accent-rose-text)]' : TAG_COLORS[msg.domainTag]}>
                  {msg.domainTag}
                </span>
                {msg.meta?.memoryCardsUsed ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{msg.meta.memoryCardsUsed} mem</span>
                  </>
                ) : null}
                {msg.meta?.usedNotepadIds?.length ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{msg.meta.usedNotepadIds.join(', ')}</span>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatTime(msg.createdAt)}</span>
              </div>

              <div
                className={`max-w-[92%] rounded-lg px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words border ${
                  isError
                    ? 'bg-[var(--accent-rose-bg)] border-[var(--accent-rose-border)] text-[var(--accent-rose-text)]'
                    : isUser
                      ? 'bg-[var(--bg-card-user)] border-[var(--border-subtle)] text-[var(--text-primary)]'
                      : 'bg-[var(--bg-card-assistant)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
                }`}
              >
                {isError && <AlertTriangle className="inline w-3.5 h-3.5 mr-1.5 -mt-0.5" />}
                {msg.content}
              </div>
            </article>
          );
        })}

        {/* Inline Pending Draft Approval Cards */}
        {pendingDrafts.map((draft: PendingDraft) => (
          <div
            key={draft.id}
            data-testid="pending-draft-card"
            className="rounded-lg bg-[var(--accent-amber-bg)] border border-[var(--accent-amber-border)] p-3 space-y-2"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
              <span className="text-[var(--accent-amber-text)] font-medium">
                Pending Draft · {draft.notepadId} ({draft.mode})
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">{draft.reason}</p>
            <pre className="rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] p-2 text-[12px] font-sans text-[var(--text-primary)] whitespace-pre-wrap break-words">
              {draft.proposedText}
            </pre>
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => onApproveDraft(draft.id)}
                className="h-7 px-3 rounded-md bg-[var(--accent-teal-bg)] hover:opacity-90 border border-[var(--accent-teal-border)] text-[var(--accent-teal-text)] text-[11px] font-medium flex items-center gap-1 transition-opacity"
              >
                <Check className="w-3 h-3" />
                <span>Approve</span>
              </button>
              <button
                type="button"
                onClick={() => onCancelDraft(draft.id)}
                className="h-7 px-3 rounded-md bg-[var(--bg-hover)] hover:bg-[var(--bg-active)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[11px] font-medium flex items-center gap-1 transition-colors"
              >
                <X className="w-3 h-3" />
                <span>Cancel</span>
              </button>
            </div>
          </div>
        ))}

        <div ref={bottomRef} />
      </div>

      {/* Minimal Input Footer — Enter to send */}
      <form onSubmit={handleSubmit} className="shrink-0 p-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-header)]">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          aria-label="Chat input"
          placeholder="Message or command… (Enter to send)"
          className="w-full block resize-none rounded-md bg-[var(--bg-input)] border border-[var(--border-strong)] focus:border-[var(--accent-teal)] focus:outline-none px-2.5 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] leading-snug"
        />
      </form>
    </section>
  );
}
