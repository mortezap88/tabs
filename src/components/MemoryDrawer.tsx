import { useState } from 'react';
import { X, Plus, Archive, RefreshCw } from 'lucide-react';
import type { CardType, DomainTag, WorkspaceState } from '../shared/types';

interface MemoryDrawerProps {
  state: WorkspaceState;
  onClose: () => void;
  onAddCard: (domainTag: DomainTag, cardType: CardType, content: string) => void;
  onSupersedeCard: (cardId: string) => void;
  onConsolidateNow: () => void;
}

export function MemoryDrawer({
  state,
  onClose,
  onAddCard,
  onSupersedeCard,
  onConsolidateNow,
}: MemoryDrawerProps) {
  const [filterTag, setFilterTag] = useState<'all' | DomainTag>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [newTag, setNewTag] = useState<DomainTag>('repair');
  const [newType, setNewType] = useState<CardType>('fact');
  const [newContent, setNewContent] = useState('');

  const filteredCards = state.memoryCards.filter(
    (c) => filterTag === 'all' || c.domainTag === filterTag,
  );
  const activeCount = state.memoryCards.filter((c) => c.status === 'active').length;

  const submitNew = () => {
    if (!newContent.trim()) return;
    onAddCard(newTag, newType, newContent.trim());
    setNewContent('');
    setShowAdd(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--bg-overlay)] backdrop-blur-[2px] flex justify-end"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Two-Tier Memory & Wiring Inspector"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md h-full bg-[var(--bg-pane)] border-l border-[var(--border-strong)] flex flex-col shadow-2xl"
      >
        <div className="h-11 shrink-0 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div>
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Memory Vault & Wiring</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close memory vault"
            className="h-7 w-7 rounded hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Wiring Summary */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold text-[var(--text-secondary)]">Active Slot Wiring</h3>
            <div className="space-y-1">
              {state.slots.map((slot) => {
                const link = state.links.find((l) => l.sourceId === slot.id && l.targetId === 'chat');
                return (
                  <div
                    key={slot.id}
                    className="flex items-center justify-between text-[11px] font-mono px-2.5 py-1.5 rounded bg-[var(--bg-subbar)] border border-[var(--border-subtle)]"
                  >
                    <span className="text-[var(--text-secondary)]">
                      {slot.id} · {slot.moduleType === 'browser' ? 'browser' : slot.resourceId}
                    </span>
                    <span className="text-[var(--accent-teal-text)]">
                      {link ? '→ Chat' : 'unlinked'}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Two-Tier Window Metrics */}
          <section className="grid grid-cols-2 gap-2.5">
            <div className="p-2.5 rounded-lg bg-[var(--bg-subbar)] border border-[var(--border-subtle)]">
              <p className="text-[10px] font-mono text-[var(--text-muted)]">Short-Term Raw Window</p>
              <p className="text-[15px] font-mono font-semibold text-[var(--text-primary)] mt-0.5 tabular-nums">
                {state.activeShortTermCount} / {state.shortTermWindowSize} msgs
              </p>
            </div>
            <div className="p-2.5 rounded-lg bg-[var(--bg-subbar)] border border-[var(--border-subtle)]">
              <p className="text-[10px] font-mono text-[var(--text-muted)]">Long-Term Active Cards</p>
              <p className="text-[15px] font-mono font-semibold text-[var(--accent-teal-text)] mt-0.5 tabular-nums">
                {activeCount} active
              </p>
            </div>
          </section>

          {/* Long-term memory cards */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold text-[var(--text-secondary)]">SQLite FTS5 Memory Cards</h3>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={onConsolidateNow}
                  className="h-6 px-2 rounded text-[10px] font-mono bg-[var(--bg-subbar)] hover:bg-[var(--bg-hover)] border border-[var(--border-strong)] text-[var(--text-secondary)] flex items-center gap-1"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  <span>Consolidate</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowAdd((v) => !v)}
                  className="h-6 px-2 rounded text-[10px] font-mono bg-[var(--accent-teal-bg)] hover:opacity-90 border border-[var(--accent-teal-border)] text-[var(--accent-teal-text)] flex items-center gap-1"
                >
                  <Plus className="w-2.5 h-2.5" />
                  <span>Add</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {(['all', 'repair', 'personal', 'study', 'general'] as const).map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setFilterTag(tag)}
                  className={`h-6 px-2 rounded text-[10px] font-mono transition-colors ${
                    filterTag === tag
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>

            {showAdd && (
              <div className="p-2.5 rounded-lg bg-[var(--bg-subbar)] border border-[var(--border-strong)] space-y-2">
                <div className="flex items-center gap-2">
                  <select
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value as DomainTag)}
                    aria-label="New memory card domain tag"
                    className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[11px] font-mono text-[var(--text-primary)]"
                  >
                    <option value="repair">repair</option>
                    <option value="personal">personal</option>
                    <option value="study">study</option>
                    <option value="general">general</option>
                  </select>
                  <select
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as CardType)}
                    aria-label="New memory card type"
                    className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[11px] font-mono text-[var(--text-primary)]"
                  >
                    <option value="fact">fact</option>
                    <option value="preference">preference</option>
                    <option value="lesson">lesson</option>
                    <option value="emotional">emotional</option>
                    <option value="project">project</option>
                  </select>
                </div>
                <textarea
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  rows={2}
                  placeholder="Atomic durable fact or preference…"
                  className="w-full p-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-teal)]"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowAdd(false)}
                    className="h-6 px-2.5 rounded text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={submitNew}
                    className="h-6 px-2.5 rounded bg-[var(--accent-teal-bg)] border border-[var(--accent-teal-border)] text-[var(--accent-teal-text)] text-[11px] font-medium"
                  >
                    Save Card
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {filteredCards.map((card) => (
                <div
                  key={card.id}
                  className={`p-2.5 rounded-lg border text-[12px] ${
                    card.status === 'superseded'
                      ? 'bg-[var(--bg-subbar)] border-[var(--border-subtle)] opacity-55'
                      : 'bg-[var(--bg-subbar)] border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[var(--text-muted)] mb-1">
                    <span>
                      {card.domainTag} · {card.cardType} · {card.status}
                    </span>
                    {card.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => onSupersedeCard(card.id)}
                        title="Mark card superseded"
                        aria-label="Mark memory card superseded"
                        className="text-[var(--text-muted)] hover:text-[var(--accent-amber-text)] flex items-center gap-0.5"
                      >
                        <Archive className="w-2.5 h-2.5" />
                        <span>Supersede</span>
                      </button>
                    )}
                  </div>
                  <p className="text-[var(--text-secondary)] leading-relaxed">{card.content}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
