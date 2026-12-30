import { useState } from 'react';
import { X, Check } from 'lucide-react';
import type { WorkspaceSettings, WorkspaceState } from '../shared/types';

interface SettingsModalProps {
  state: WorkspaceState;
  onClose: () => void;
  onSave: (patch: Partial<WorkspaceSettings>) => void;
}

export function SettingsModal({ state, onClose, onSave }: SettingsModalProps) {
  const [form, setForm] = useState<WorkspaceSettings>({ ...state.settings });

  const handleSave = () => {
    onSave(form);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--bg-overlay)] backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Workspace Settings"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[88vh] bg-[var(--bg-pane)] border border-[var(--border-strong)] rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="h-11 shrink-0 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Workspace Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="h-7 w-7 rounded hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5 text-[12px]">
          {/* Appearance (read-only adaptive indicator — no manual toggle) */}
          <div className="flex items-center justify-between px-2.5 py-2 rounded bg-[var(--bg-subbar)] border border-[var(--border-subtle)] text-[11px]">
            <span className="text-[var(--text-secondary)]">Appearance</span>
            <span className="font-mono text-[var(--text-muted)]">Adaptive (follows system)</span>
          </div>

          {/* Provider Runtime Summary (read-only status; secrets stay server-side) */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold text-[var(--text-secondary)]">Providers</h3>
            <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
              <div className="px-2.5 py-2 rounded bg-[var(--bg-subbar)] border border-[var(--border-subtle)]">
                <div className="text-[var(--text-muted)] text-[10px]">Gemini Server Key</div>
                <div className={state.providerStatus.geminiConfigured ? 'text-[#059669] dark:text-[#34d399]' : 'text-[var(--accent-amber-text)]'}>
                  {state.providerStatus.geminiConfigured ? 'Configured (env)' : 'Not detected'}
                </div>
              </div>
              <div className="px-2.5 py-2 rounded bg-[var(--bg-subbar)] border border-[var(--border-subtle)]">
                <div className="text-[var(--text-muted)] text-[10px]">Database Engine</div>
                <div className="text-[var(--text-primary)] truncate">{state.providerStatus.dbEngine}</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Chat Mode</span>
                <select
                  value={form.chatMode}
                  onChange={(e) => setForm({ ...form, chatMode: e.target.value as 'gemini' | 'echo' })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] font-mono text-[11px] focus:outline-none focus:border-[var(--accent-teal)]"
                >
                  <option value="gemini">Gemini Live (Pass 1 + 2)</option>
                  <option value="echo">Echo (M1 Shell)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">LLM Model</span>
                <select
                  value={form.llmModel}
                  onChange={(e) => setForm({ ...form, llmModel: e.target.value })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] font-mono text-[11px] focus:outline-none focus:border-[var(--accent-teal)]"
                >
                  <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                  <option value="gemini-helium">gemini-helium</option>
                  <option value="gemini-4-neon">gemini-4-neon</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Decision Model (Google AI Studio v1beta)</span>
                <input
                  type="text"
                  value={form.decisionModel}
                  onChange={(e) => setForm({ ...form, decisionModel: e.target.value })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] font-mono text-[11px] focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
            </div>
          </section>

          {/* Voice Envelope */}
          <section className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <h3 className="text-[11px] font-semibold text-[var(--text-secondary)]">Voice Envelope (Bilingual-Safe)</h3>
            <div className="grid grid-cols-3 gap-2.5">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Wake Phrase</span>
                <input
                  type="text"
                  value={form.wakePhrase}
                  onChange={(e) => setForm({ ...form, wakePhrase: e.target.value })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] font-mono text-[11px] focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Cancel Phrase</span>
                <input
                  type="text"
                  value={form.cancelPhrase}
                  onChange={(e) => setForm({ ...form, cancelPhrase: e.target.value })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] font-mono text-[11px] focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Send Phrase</span>
                <input
                  type="text"
                  value={form.sendPhrase}
                  onChange={(e) => setForm({ ...form, sendPhrase: e.target.value })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] font-mono text-[11px] focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
            </div>
            <label className="block space-y-1 max-w-[200px]">
              <span className="text-[11px] text-[var(--text-secondary)]">Trailing Pause ({form.trailingPauseMs} ms)</span>
              <input
                type="range"
                min={250}
                max={1500}
                step={50}
                value={form.trailingPauseMs}
                onChange={(e) => setForm({ ...form, trailingPauseMs: Number(e.target.value) })}
                className="w-full accent-[var(--accent-teal)]"
              />
            </label>
          </section>

          {/* Decision 2 Cutoffs */}
          <section className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <h3 className="text-[11px] font-semibold text-[var(--text-secondary)]">Decision 2 Thresholds</h3>
            <div className="grid grid-cols-3 gap-2.5 font-mono">
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--text-secondary)]">Pass 1 Prob ({form.pass1ActionThreshold})</span>
                <input
                  type="number"
                  min={0.3}
                  max={0.99}
                  step={0.02}
                  value={form.pass1ActionThreshold}
                  onChange={(e) => setForm({ ...form, pass1ActionThreshold: Number(e.target.value) })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11px] tabular-nums focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--text-secondary)]">Confidence ({form.pass1ConfidenceThreshold})</span>
                <input
                  type="number"
                  min={0.5}
                  max={0.99}
                  step={0.02}
                  value={form.pass1ConfidenceThreshold}
                  onChange={(e) => setForm({ ...form, pass1ConfidenceThreshold: Number(e.target.value) })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11px] tabular-nums focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[var(--text-secondary)]">Pass 2 Score (0–3)</span>
                <input
                  type="number"
                  min={0.5}
                  max={3}
                  step={0.1}
                  value={form.pass2ScoreThreshold}
                  onChange={(e) => setForm({ ...form, pass2ScoreThreshold: Number(e.target.value) })}
                  className="w-full h-8 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] text-[var(--text-primary)] text-[11px] tabular-nums focus:outline-none focus:border-[var(--accent-teal)]"
                />
              </label>
            </div>
          </section>
        </div>

        <div className="h-12 shrink-0 px-4 border-t border-[var(--border-subtle)] bg-[var(--bg-header)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-md text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-8 px-3.5 rounded-md bg-[var(--accent-teal-bg)] hover:opacity-90 border border-[var(--accent-teal-border)] text-[var(--accent-teal-text)] text-[12px] font-medium flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Save Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
}
