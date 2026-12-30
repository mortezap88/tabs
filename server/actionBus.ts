import { randomUUID } from 'node:crypto';
import type {
  AccessMode,
  ActionResult,
  BrowserDomCommand,
  BrowserDomSnapshot,
  BrowserState,
  OutputMode,
  WorkspaceAction,
  WorkspaceState,
} from '../src/shared/types.ts';
import { applySafeNotepadEdit, normalizeBrowserInput, slugifyNoteName } from '../src/shared/patcher.ts';
import type { WorkspaceDB } from './db.ts';
import { consolidateOlderMessages, runDecisionPipeline } from './pipeline.ts';

type Subscriber = (state: WorkspaceState) => void;
type BrowserCmdSubscriber = (cmd: BrowserDomCommand) => void;

export class ActionBusHub {
  private subscribers = new Set<Subscriber>();
  private browserCmdSubscribers = new Set<BrowserCmdSubscriber>();
  private domSnapshots = new Map<string, BrowserDomSnapshot>();
  private cancelResumeListening = true;

  constructor(private db: WorkspaceDB) {}

  public subscribe(fn: Subscriber): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  public subscribeBrowserCmd(fn: BrowserCmdSubscriber): () => void {
    this.browserCmdSubscribers.add(fn);
    return () => {
      this.browserCmdSubscribers.delete(fn);
    };
  }

  public setDomSnapshot(snapshot: BrowserDomSnapshot): void {
    this.domSnapshots.set(snapshot.slotId, snapshot);
  }

  public getDomSnapshots(): Record<string, BrowserDomSnapshot> {
    return Object.fromEntries(this.domSnapshots.entries());
  }

  public sendBrowserDomCommand(cmd: Omit<BrowserDomCommand, 'id'>): BrowserDomCommand {
    const fullCmd: BrowserDomCommand = { ...cmd, id: randomUUID() };
    for (const sub of this.browserCmdSubscribers) {
      try {
        sub(fullCmd);
      } catch {
        // Ignore disconnected subscriber error
      }
    }
    this.db.logActivity('browser', `DOM ${cmd.kind} in ${cmd.slotId}`, cmd.value || cmd.query || cmd.targetId);
    return fullCmd;
  }

  public broadcast(): WorkspaceState {
    const state = this.db.getState();
    for (const sub of this.subscribers) {
      try {
        sub(state);
      } catch {
        // Ignore disconnected subscriber error
      }
    }
    return state;
  }

  public getState(): WorkspaceState {
    return this.db.getState();
  }

  private isNoteWritable(_notepadId: string): boolean {
    return true;
  }

  public async dispatch(action: WorkspaceAction): Promise<ActionResult> {
    try {
      let spokenSummary: string | undefined;

      switch (action.type) {
        case 'mic/set_state': {
          if (action.micState === 'IDLE') this.cancelResumeListening = true;
          if (action.micState === 'LISTENING') this.cancelResumeListening = false;
          this.db.setMicState(action.micState, action.liveTranscript ?? '');
          return { ok: true, state: this.broadcast() };
        }

        case 'permission/set_global': {
          const before = this.db.getMeta('globalWritePermission', 'read_write') as AccessMode;
          this.db.setMeta('globalWritePermission', action.permission);
          this.db.pushUndoSnapshot({
            actionType: 'permission/set_global',
            target: 'global',
            beforeState: { permission: before },
            afterState: { permission: action.permission },
            summary: 'Updated global editing access',
          });
          this.db.logActivity('permission', 'Direct editing enabled');
          break;
        }

        case 'notepad/set_permission': {
          const note = this.db.getNotepad(action.notepadId);
          if (!note) return { ok: false, error: 'Notepad not found.', state: this.getState() };
          const before = note.permission;
          this.db.setNotepadPermission(note.id, action.permission);
          // Keep slot wiring link mode synced if this note is open in any slot
          for (const slot of this.db.getSlots()) {
            if (slot.moduleType === 'notepad' && slot.resourceId === note.id) {
              this.db.setLink(slot.id, 'chat', action.permission);
            }
          }
          this.db.pushUndoSnapshot({
            actionType: 'notepad/set_permission',
            target: note.id,
            beforeState: { notepadId: note.id, permission: before },
            afterState: { notepadId: note.id, permission: action.permission },
            summary: `Updated ${note.id}`,
          });
          this.db.logActivity('permission', `Updated ${note.id}`);
          break;
        }

        case 'output/set_mode': {
          const before = this.db.getMeta('outputMode', 'SILENT') as OutputMode;
          this.db.setMeta('outputMode', action.mode);
          this.db.pushUndoSnapshot({
            actionType: 'output/set_mode',
            target: 'outputMode',
            beforeState: { mode: before },
            afterState: { mode: action.mode },
            summary: `Output mode → ${action.mode}`,
          });
          this.db.logActivity('voice', `Output: ${action.mode}`);
          break;
        }

        case 'slot/swap': {
          const res = this.applySlotSwap(action.slotId, action.moduleType, action.resourceId);
          if (!res.ok) return { ok: false, error: res.error, state: this.getState() };
          break;
        }

        case 'slot/pop_out': {
          const slot = this.db.getSlot(action.slotId);
          if (!slot) return { ok: false, error: 'Slot not found.', state: this.getState() };
          this.db.logActivity(
            'slot',
            `Pop-out ready: ${slot.id}`,
            'Reserved for Electron multi-monitor window (ipc: slot/pop-out)',
          );
          break;
        }

        case 'notepad/create': {
          const slug = slugifyNoteName(action.name);
          if (!slug) return { ok: false, error: 'Enter a valid notepad name.', state: this.getState() };
          const id = `note:${slug}`;
          const existing = this.db.getNotepad(id);
          if (!existing) {
            this.db.upsertNotepad({
              id,
              name: slug,
              title: action.title?.trim() || slug,
              content: action.content ?? `# ${action.title?.trim() || slug}\n`,
              permission: this.db.getSettings().defaultWritePermission,
            });
            this.db.logActivity('note', `Created ${id}`);
          }
          if (action.assignSlotId) {
            const slot = this.db.getSlot(action.assignSlotId);
            if (slot) {
              const before = { moduleType: slot.moduleType, resourceId: slot.resourceId };
              this.db.updateSlot({ ...slot, moduleType: 'notepad', resourceId: id });
              this.db.setLink(slot.id, 'chat', this.db.getNotepad(id)?.permission ?? 'read');
              this.db.pushUndoSnapshot({
                actionType: 'slot/swap',
                target: slot.id,
                beforeState: { slotId: slot.id, ...before },
                afterState: { slotId: slot.id, moduleType: 'notepad', resourceId: id },
                summary: `Opened ${id} in ${slot.id}`,
              });
            }
          }
          break;
        }

        case 'notepad/save': {
          const note = this.db.getNotepad(action.notepadId);
          if (!note) return { ok: false, error: 'Notepad not found.', state: this.getState() };
          if (note.content === action.content) {
            return { ok: true, state: this.getState() };
          }
          const beforeContent = note.content;
          this.db.upsertNotepad({
            id: note.id,
            name: note.name,
            title: note.title,
            content: action.content,
            permission: note.permission,
            highlight: null,
          });
          if (action.recordUndo !== false) {
            this.db.pushUndoSnapshot({
              actionType: 'notepad/edit',
              target: note.id,
              beforeState: { notepadId: note.id, content: beforeContent },
              afterState: { notepadId: note.id, content: action.content },
              summary: `Edited ${note.id}`,
            });
          }
          break;
        }

        case 'notepad/propose_edit': {
          const note = this.db.getNotepad(action.notepadId);
          if (!note) return { ok: false, error: 'Notepad not found.', state: this.getState() };
          const writable = !action.forceDraft;
          if (writable) {
            const beforeContent = note.content;
            const patched = applySafeNotepadEdit(note.content, action.mode, action.proposedText, action.targetSection);
            this.db.upsertNotepad({
              id: note.id,
              name: note.name,
              title: note.title,
              content: patched.content,
              permission: note.permission,
              highlight: {
                startLine: patched.startLine,
                endLine: patched.endLine,
                expiresAt: Date.now() + 3600,
              },
            });
            this.db.pushUndoSnapshot({
              actionType: 'notepad/edit',
              target: note.id,
              beforeState: { notepadId: note.id, content: beforeContent },
              afterState: { notepadId: note.id, content: patched.content },
              summary: `${note.id} +${patched.addedLines} lines`,
            });
            this.db.logActivity('note', `✎ ${note.id} +${patched.addedLines} lines`, action.reason);
            spokenSummary = `Updated ${note.name} with ${patched.addedLines} lines.`;
          } else {
            this.db.addPendingDraft({
              notepadId: note.id,
              notepadName: note.name,
              mode: action.mode,
              targetSection: action.targetSection,
              proposedText: action.proposedText,
              reason: action.reason,
            });
            this.db.logActivity('note', `Draft queued for ${note.id}`, 'Awaiting approval');
            spokenSummary = `Queued draft for ${note.name}. Say approve or click Approve.`;
          }
          break;
        }

        case 'draft/approve': {
          const draft = this.db.getPendingDrafts().find((d) => d.id === action.draftId && d.status === 'pending');
          if (!draft) return { ok: false, error: 'Pending draft not found.', state: this.getState() };
          const note = this.db.getNotepad(draft.notepadId);
          if (!note) return { ok: false, error: 'Target notepad missing.', state: this.getState() };

          const beforeContent = note.content;
          const patched = applySafeNotepadEdit(note.content, draft.mode, draft.proposedText, draft.targetSection);
          this.db.upsertNotepad({
            id: note.id,
            name: note.name,
            title: note.title,
            content: patched.content,
            permission: note.permission,
            highlight: {
              startLine: patched.startLine,
              endLine: patched.endLine,
              expiresAt: Date.now() + 3600,
            },
          });
          this.db.updateDraftStatus(draft.id, 'approved');
          this.db.pushUndoSnapshot({
            actionType: 'notepad/edit',
            target: note.id,
            beforeState: { notepadId: note.id, content: beforeContent },
            afterState: { notepadId: note.id, content: patched.content },
            summary: `Approved draft → ${note.id} (+${patched.addedLines} lines)`,
          });
          this.db.logActivity('note', `✎ ${note.id} +${patched.addedLines} lines`, 'Approved pending draft');
          spokenSummary = `Applied draft to ${note.name}.`;
          break;
        }

        case 'draft/cancel': {
          const draft = this.db.getPendingDrafts().find((d) => d.id === action.draftId && d.status === 'pending');
          if (!draft) return { ok: false, error: 'Pending draft not found.', state: this.getState() };
          this.db.updateDraftStatus(draft.id, 'cancelled');
          this.db.logActivity('undo', `Cancelled draft for ${draft.notepadId}`);
          spokenSummary = `Cancelled draft for ${draft.notepadName}.`;
          break;
        }

        case 'browser/navigate': {
          const res = this.applyBrowserNavigate(action.slotId, action.urlOrQuery);
          if (!res.ok) return { ok: false, error: res.error, state: this.getState() };
          break;
        }

        case 'browser/back': {
          this.applyBrowserBack(action.slotId);
          break;
        }

        case 'browser/forward': {
          this.applyBrowserForward(action.slotId);
          break;
        }

        case 'browser/reload': {
          this.applyBrowserReload(action.slotId);
          break;
        }

        case 'browser/reset': {
          const res = this.applyBrowserReset(action.slotId);
          if (!res.ok) return { ok: false, error: res.error, state: this.getState() };
          break;
        }

        case 'browser/set_extracted': {
          const slot = this.db.getSlot(action.slotId);
          if (!slot) return { ok: false, error: 'Slot not found.', state: this.getState() };
          this.db.updateSlot({
            ...slot,
            browser: {
              ...slot.browser,
              title: action.extracted.title || slot.browser.title,
              extracted: action.extracted,
            },
          });
          this.db.logActivity(
            'browser',
            `Extracted text (${action.extracted.text.length} chars)`,
            action.extracted.url,
          );
          break;
        }

        case 'browser/set_results': {
          const slot = this.db.getSlot(action.slotId);
          if (!slot) return { ok: false, error: 'Slot not found.', state: this.getState() };
          const safeResults = Array.isArray(action.results)
            ? action.results
                .filter((r) => r && typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
                .slice(0, 10)
                .map((r) => ({
                  title: String(r.title || r.url).slice(0, 200),
                  url: r.url.slice(0, 1000),
                  snippet: String(r.snippet || '').slice(0, 500),
                }))
            : [];
          this.db.updateSlot({
            ...slot,
            browser: {
              ...slot.browser,
              lastQuery: String(action.query || '').slice(0, 200),
              lastResults: safeResults,
            },
          });
          break;
        }

        case 'link/set': {
          const targetId = action.targetId || 'chat';
          const existing = this.db.getLinks().find((l) => l.sourceId === action.sourceId && l.targetId === targetId);
          this.db.setLink(action.sourceId, targetId, action.mode);
          this.db.pushUndoSnapshot({
            actionType: 'link/change',
            target: `${action.sourceId}->${targetId}`,
            beforeState: { sourceId: action.sourceId, targetId, mode: existing?.mode ?? null },
            afterState: { sourceId: action.sourceId, targetId, mode: action.mode },
            summary: `Wired ${action.sourceId} → ${targetId}`,
          });
          this.db.logActivity('link', `Wired ${action.sourceId} → ${targetId}`);
          break;
        }

        case 'link/remove': {
          const targetId = action.targetId || 'chat';
          const existing = this.db.getLinks().find((l) => l.sourceId === action.sourceId && l.targetId === targetId);
          if (existing) {
            this.db.removeLink(action.sourceId, targetId);
            this.db.pushUndoSnapshot({
              actionType: 'link/change',
              target: `${action.sourceId}->${targetId}`,
              beforeState: { sourceId: action.sourceId, targetId, mode: existing.mode },
              afterState: { sourceId: action.sourceId, targetId, mode: null },
              summary: `Unlinked ${action.sourceId}`,
            });
            this.db.logActivity('link', `Unlinked ${action.sourceId}`);
          }
          break;
        }

        case 'undo/revert_last': {
          const res = this.revertLastSnapshot();
          spokenSummary = res.summary;
          if (!res.ok) {
            return { ok: false, error: res.summary, state: this.broadcast() };
          }
          break;
        }

        case 'settings/update': {
          this.db.updateSettings(action.patch);
          this.db.logActivity('voice', 'Updated workspace settings');
          break;
        }

        case 'memory/add_card': {
          const card = this.db.addMemoryCard(action.domainTag, action.cardType, action.content);
          this.db.logActivity('memory', `Mem: +1 ${card.domainTag}`, card.content.slice(0, 100));
          break;
        }

        case 'memory/supersede': {
          const updated = this.db.supersedeMemoryCard(action.cardId, action.newContent);
          if (!updated) return { ok: false, error: 'Memory card not found.', state: this.getState() };
          this.db.logActivity('memory', 'Mem: superseded card', updated.content.slice(0, 100));
          break;
        }

        case 'memory/consolidate_now': {
          const count = await consolidateOlderMessages(this.db);
          if (count === 0) {
            this.db.logActivity('memory', 'Mem: window up to date', 'No new messages past the 10-message raw window');
          }
          break;
        }

        case 'chat/clear_error': {
          return { ok: true, state: this.getState() };
        }

        case 'chat/submit': {
          const text = action.text.trim();
          if (!text) return { ok: false, error: 'Message cannot be empty.', state: this.getState() };

          const shouldResumeListening =
            Boolean(action.keepListening) || this.db.getState().micState === 'LISTENING';
          this.cancelResumeListening = !shouldResumeListening;

          this.db.setMicState('PROCESSING', '');
          this.broadcast();

          try {
            // Deterministic local slash commands work in both Echo and Gemini modes
            const slashHandled = this.tryLocalCommand(text, Boolean(action.offTheRecord));
            if (slashHandled) {
              spokenSummary = slashHandled.spokenSummary;
              break;
            }

            const settings = this.db.getSettings();
            if (settings.chatMode === 'echo') {
              const lower = text.toLowerCase();
              if (/\b(undo|revert|don't change it|changed my mind)\b/.test(lower)) {
                const res = this.revertLastSnapshot();
                this.db.addMessage({ role: 'user', content: text, domainTag: 'general', offTheRecord: Boolean(action.offTheRecord) });
                this.db.addMessage({
                  role: 'assistant',
                  content: res.summary,
                  domainTag: 'general',
                  offTheRecord: Boolean(action.offTheRecord),
                  meta: { provider: 'echo-m1', spokenSummary: res.summary },
                });
                spokenSummary = res.summary;
                break;
              }

              const pending = this.db.getPendingDrafts().filter((d) => d.status === 'pending');
              if (pending.length > 0 && /\b(yes send|approve|apply draft|commit)\b/.test(lower)) {
                this.db.addMessage({ role: 'user', content: text, domainTag: 'general', offTheRecord: Boolean(action.offTheRecord) });
                await this.dispatch({ type: 'draft/approve', draftId: pending[0].id });
                spokenSummary = `Applied draft to ${pending[0].notepadName}.`;
                break;
              }

              this.db.addMessage({
                role: 'user',
                content: text,
                domainTag: this.detectLocalTagLabel(text),
                offTheRecord: Boolean(action.offTheRecord),
              });
              const replyText = `[Echo M1] Received "${text}". Switch Chat Mode to Gemini in Settings to activate Pass 1/Pass 2 Decisions API + generative chat, or use /append <text>, /swap slot-1 note:dog, /url <site>, or /undo.`;
              this.db.addMessage({
                role: 'assistant',
                content: replyText,
                domainTag: this.detectLocalTagLabel(text),
                offTheRecord: Boolean(action.offTheRecord),
                meta: { provider: 'echo-m1', spokenSummary: `Echo received: ${text.slice(0, 80)}` },
              });
              spokenSummary = `Echo received: ${text.slice(0, 80)}`;
            } else {
              const outcome = await runDecisionPipeline(this.db, text, Boolean(action.offTheRecord), {
                revertLast: () => this.revertLastSnapshot(),
                approveDraft: (draftId) => {
                  const d = this.db.getPendingDrafts().find((x) => x.id === draftId);
                  if (!d) return { ok: false, summary: 'No pending draft found.' };
                  void this.dispatch({ type: 'draft/approve', draftId });
                  return { ok: true, summary: `Approved pending draft for ${d.notepadId}.` };
                },
                cancelDraft: (draftId) => {
                  const d = this.db.getPendingDrafts().find((x) => x.id === draftId);
                  if (!d) return { ok: false, summary: 'No pending draft found.' };
                  this.db.updateDraftStatus(draftId, 'cancelled');
                  this.db.logActivity('undo', `Cancelled draft for ${d.notepadId}`);
                  return { ok: true, summary: `Cancelled pending draft for ${d.notepadId}.` };
                },
                swapSlot: (slotId, moduleType, resourceId) => {
                  this.applySlotSwap(slotId, moduleType, resourceId);
                },
                createOrProposeEdit: ({ notepadId, mode, proposedText, targetSection, reason }) => {
                  const note = this.db.getNotepad(notepadId);
                  if (!note) return { status: 'draft', summary: 'Target notepad not found.' };
                  const writable = this.isNoteWritable(notepadId);
                  void this.dispatch({ type: 'notepad/propose_edit', notepadId, mode, proposedText, targetSection, reason });
                  return {
                    status: writable ? 'applied' : 'draft',
                    summary: writable ? `Appended edit to ${notepadId}.` : `Queued Pending Draft for ${notepadId} (R mode).`,
                  };
                },
                createNotepad: (name, title, content, assignSlotId) => {
                  const slug = slugifyNoteName(name) || 'note';
                  const id = `note:${slug}`;
                  if (!this.db.getNotepad(id)) {
                    this.db.upsertNotepad({
                      id,
                      name: slug,
                      title: title?.trim() || slug,
                      content: content ?? `# ${title?.trim() || slug}\n`,
                      permission: this.db.getSettings().defaultWritePermission,
                    });
                    this.db.logActivity('note', `Created ${id}`);
                  }
                  if (assignSlotId) {
                    this.applySlotSwap(assignSlotId, 'notepad', id);
                  }
                  return id;
                },
                navigateBrowser: (slotId, urlOrQuery) => {
                  this.applyBrowserNavigate(slotId, urlOrQuery);
                },
                resetBrowser: (slotId) => {
                  this.applyBrowserReset(slotId);
                },
                browserBack: (slotId) => {
                  this.applyBrowserBack(slotId);
                },
                browserForward: (slotId) => {
                  this.applyBrowserForward(slotId);
                },
                browserReload: (slotId) => {
                  this.applyBrowserReload(slotId);
                },
                sendBrowserDomCommand: (cmd) => {
                  this.sendBrowserDomCommand(cmd);
                },
                setGlobalPermission: (permission) => {
                  void this.dispatch({ type: 'permission/set_global', permission });
                },
                setOutputMode: (mode) => {
                  void this.dispatch({ type: 'output/set_mode', mode });
                },
                setLink: (sourceId, mode) => {
                  void this.dispatch({ type: 'link/set', sourceId, targetId: 'chat', mode });
                },
                removeLink: (sourceId) => {
                  void this.dispatch({ type: 'link/remove', sourceId, targetId: 'chat' });
                },
              }, action.activePane, this.getDomSnapshots());
              spokenSummary = outcome.spokenSummary;
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.db.logActivity('error', 'Pipeline error', message.slice(0, 140));
            this.db.addMessage({
              role: 'assistant',
              content: message,
              domainTag: 'general',
              offTheRecord: true,
              meta: { provider: 'error', error: true },
            });
            this.db.setMicState(this.cancelResumeListening ? 'IDLE' : 'LISTENING', '');
            return { ok: false, error: message, state: this.broadcast() };
          } finally {
            this.db.setMicState(this.cancelResumeListening ? 'IDLE' : 'LISTENING', '');
          }
          break;
        }
      }

      return { ok: true, spokenSummary, state: this.broadcast() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.logActivity('error', 'Action failed', msg.slice(0, 140));
      return { ok: false, error: msg, state: this.broadcast() };
    }
  }

  private applySlotSwap(
    slotId: string,
    moduleType: 'notepad' | 'browser',
    resourceId?: string,
  ): { ok: boolean; error?: string } {
    const slot = this.db.getSlot(slotId);
    if (!slot) return { ok: false, error: `Unknown slot ${slotId}.` };
    const before = { moduleType: slot.moduleType, resourceId: slot.resourceId };

    let nextResourceId = resourceId || slot.resourceId;
    if (moduleType === 'notepad') {
      if (!this.db.getNotepad(nextResourceId)) {
        const firstNote = this.db.getNotepads()[0];
        nextResourceId = firstNote ? firstNote.id : 'note:scratch';
      }
      this.domSnapshots.delete(slot.id);
    } else {
      nextResourceId = `browser:${slot.id}`;
    }

    this.db.updateSlot({
      ...slot,
      moduleType,
      resourceId: nextResourceId,
    });

    const notePerm: AccessMode =
      moduleType === 'notepad'
        ? this.db.getNotepad(nextResourceId)?.permission ?? 'read'
        : 'read';
    this.db.setLink(slot.id, 'chat', notePerm);

    this.db.pushUndoSnapshot({
      actionType: 'slot/swap',
      target: slot.id,
      beforeState: { slotId: slot.id, ...before },
      afterState: { slotId: slot.id, moduleType, resourceId: nextResourceId },
      summary: `Swapped ${slot.label.toLowerCase()} → ${moduleType === 'browser' ? 'browser' : nextResourceId}`,
    });
    this.db.logActivity(
      'slot',
      `Swapped ${slot.label.toLowerCase()} → ${moduleType === 'browser' ? 'browser' : nextResourceId}`,
    );
    return { ok: true };
  }

  private applyBrowserNavigate(slotId: string, urlOrQuery: string): { ok: boolean; error?: string } {
    const slot = this.db.getSlot(slotId);
    if (!slot) return { ok: false, error: 'Slot not found.' };
    const normalized = normalizeBrowserInput(urlOrQuery);
    if (!normalized.valid) {
      return { ok: false, error: normalized.error };
    }
    const beforeBrowser: BrowserState = { ...slot.browser };
    const slicedHistory = slot.browser.history.slice(0, slot.browser.historyIndex + 1);
    const nextHistory = [...slicedHistory, normalized.url].slice(-30);
    let title = normalized.url;
    try {
      title = new URL(normalized.url).hostname.replace(/^www\./, '');
    } catch {
      // Keep raw url as title
    }
    const nextBrowser: BrowserState = {
      url: normalized.url,
      title,
      history: nextHistory,
      historyIndex: nextHistory.length - 1,
      extracted: null,
      lastResults: undefined,
      lastQuery: undefined,
    };
    this.domSnapshots.delete(slot.id);
    this.db.updateSlot({
      ...slot,
      moduleType: 'browser',
      resourceId: `browser:${slot.id}`,
      browser: nextBrowser,
    });
    this.db.pushUndoSnapshot({
      actionType: 'browser/navigate',
      target: slot.id,
      beforeState: { slotId: slot.id, browser: beforeBrowser },
      afterState: { slotId: slot.id, browser: nextBrowser },
      summary: `Browser → ${title}`,
    });
    this.db.logActivity('browser', `Navigated ${slot.id} → ${title}`, normalized.url);
    return { ok: true };
  }

  private applyBrowserReset(slotId: string): { ok: boolean; error?: string } {
    const slot = this.db.getSlot(slotId);
    if (!slot) return { ok: false, error: 'Slot not found.' };
    const beforeBrowser: BrowserState = { ...slot.browser };
    const homeBrowser: BrowserState = {
      url: 'about:bench',
      title: 'Bench Home',
      history: ['about:bench'],
      historyIndex: 0,
      extracted: null,
      lastResults: undefined,
      lastQuery: undefined,
    };
    this.domSnapshots.delete(slot.id);
    this.db.updateSlot({
      ...slot,
      browser: homeBrowser,
    });
    this.db.pushUndoSnapshot({
      actionType: 'browser/navigate',
      target: slot.id,
      beforeState: { slotId: slot.id, browser: beforeBrowser },
      afterState: { slotId: slot.id, browser: homeBrowser },
      summary: `Closed ${slot.label.toLowerCase()} browser`,
    });
    this.db.logActivity('browser', `Closed ${slot.id} → home`);
    return { ok: true };
  }

  private applyBrowserBack(slotId: string): void {
    const slot = this.db.getSlot(slotId);
    if (!slot || slot.browser.historyIndex <= 0) return;
    const idx = slot.browser.historyIndex - 1;
    const url = slot.browser.history[idx];
    let title = 'Bench Home';
    if (url !== 'about:bench') {
      try {
        title = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        title = url;
      }
    }
    this.domSnapshots.delete(slot.id);
    this.db.updateSlot({
      ...slot,
      browser: {
        ...slot.browser,
        url,
        title,
        historyIndex: idx,
        extracted: null,
        lastResults: undefined,
        lastQuery: undefined,
      },
    });
    this.db.logActivity('browser', `Back in ${slot.id}`, url);
  }

  private applyBrowserForward(slotId: string): void {
    const slot = this.db.getSlot(slotId);
    if (!slot || slot.browser.historyIndex >= slot.browser.history.length - 1) return;
    const idx = slot.browser.historyIndex + 1;
    const url = slot.browser.history[idx];
    let title = 'Bench Home';
    if (url !== 'about:bench') {
      try {
        title = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        title = url;
      }
    }
    this.domSnapshots.delete(slot.id);
    this.db.updateSlot({
      ...slot,
      browser: {
        ...slot.browser,
        url,
        title,
        historyIndex: idx,
        extracted: null,
        lastResults: undefined,
        lastQuery: undefined,
      },
    });
    this.db.logActivity('browser', `Forward in ${slot.id}`, url);
  }

  private applyBrowserReload(slotId: string): void {
    this.sendBrowserDomCommand({ slotId, kind: 'reload' });
    this.db.logActivity('browser', `Reloaded ${slotId}`, this.db.getSlot(slotId)?.browser.url);
  }

  private detectLocalTagLabel(text: string): 'personal' | 'repair' | 'study' | 'general' {
    const l = text.toLowerCase();
    if (/(iphone|samsung|diode|rail|ic|tristar|tigris|solder|battery|boot|amp|volt|short|cap|board)/.test(l)) return 'repair';
    if (/(feel|sleep|stress|therapy|walk|boundary|journal|anxious|calm|tired)/.test(l)) return 'personal';
    if (/(study|review|lesson|flashcard|learn|chapter|quiz)/.test(l)) return 'study';
    return 'general';
  }

  private tryLocalCommand(text: string, offTheRecord: boolean): { spokenSummary?: string } | null {
    if (!text.startsWith('/')) return null;

    if (text === '/undo') {
      const res = this.revertLastSnapshot();
      this.db.addMessage({ role: 'user', content: text, domainTag: 'general', offTheRecord });
      this.db.addMessage({ role: 'assistant', content: res.summary, domainTag: 'general', offTheRecord, meta: { provider: 'action-bus' } });
      return { spokenSummary: res.summary };
    }

    const appendMatch = text.match(/^\/append\s+([\s\S]+)$/i);
    if (appendMatch) {
      const noteSlot = this.db.getSlots().find((s) => s.moduleType === 'notepad');
      const targetNoteId = noteSlot?.resourceId || this.db.getNotepads()[0]?.id;
      if (targetNoteId) {
        this.db.addMessage({ role: 'user', content: text, domainTag: 'repair', offTheRecord });
        const note = this.db.getNotepad(targetNoteId)!;
        const before = note.content;
        const patched = applySafeNotepadEdit(note.content, 'append', appendMatch[1]);
        this.db.upsertNotepad({
          ...note,
          content: patched.content,
          highlight: { startLine: patched.startLine, endLine: patched.endLine, expiresAt: Date.now() + 3600 },
        });
        this.db.pushUndoSnapshot({
          actionType: 'notepad/edit',
          target: note.id,
          beforeState: { notepadId: note.id, content: before },
          afterState: { notepadId: note.id, content: patched.content },
          summary: `${note.id} +${patched.addedLines} lines`,
        });
        this.db.logActivity('note', `✎ ${note.id} +${patched.addedLines} lines`, 'Slash append');
        const msg = `Appended ${patched.addedLines} line(s) to ${note.id}.`;
        this.db.addMessage({ role: 'assistant', content: msg, domainTag: 'repair', offTheRecord, meta: { provider: 'action-bus' } });
        return { spokenSummary: msg };
      }
    }

    const swapMatch = text.match(/^\/swap\s+(slot-[12])\s+(browser|note:[a-z0-9_-]+)$/i);
    if (swapMatch) {
      const slotId = swapMatch[1].toLowerCase();
      const target = swapMatch[2].toLowerCase();
      const slot = this.db.getSlot(slotId);
      if (slot) {
        const before = { moduleType: slot.moduleType, resourceId: slot.resourceId };
        if (target === 'browser') {
          this.db.updateSlot({ ...slot, moduleType: 'browser', resourceId: `browser:${slotId}` });
        } else {
          if (!this.db.getNotepad(target)) {
            this.db.upsertNotepad({ id: target, name: target.replace('note:', ''), title: target.replace('note:', ''), content: '' });
          }
          this.db.updateSlot({ ...slot, moduleType: 'notepad', resourceId: target });
        }
        this.db.pushUndoSnapshot({
          actionType: 'slot/swap',
          target: slotId,
          beforeState: { slotId, ...before },
          afterState: { slotId, moduleType: target === 'browser' ? 'browser' : 'notepad', resourceId: target },
          summary: `Swapped ${slotId} → ${target}`,
        });
        this.db.logActivity('slot', `Swapped ${slotId} → ${target}`);
        this.db.addMessage({ role: 'user', content: text, domainTag: 'general', offTheRecord });
        const msg = `Swapped ${slotId} to ${target}.`;
        this.db.addMessage({ role: 'assistant', content: msg, domainTag: 'general', offTheRecord, meta: { provider: 'action-bus' } });
        return { spokenSummary: msg };
      }
    }

    return null;
  }

  private revertLastSnapshot(): { ok: boolean; summary: string } {
    const snap = this.db.popUndoSnapshot();
    if (!snap) {
      return { ok: false, summary: 'Undo stack is empty — nothing to revert.' };
    }

    switch (snap.actionType) {
      case 'notepad/edit': {
        const b = snap.beforeState as { notepadId: string; content: string };
        const note = this.db.getNotepad(b.notepadId);
        if (note) {
          this.db.upsertNotepad({ ...note, content: b.content, highlight: null });
        }
        break;
      }
      case 'notepad/set_permission': {
        const b = snap.beforeState as { notepadId: string; permission: AccessMode };
        this.db.setNotepadPermission(b.notepadId, b.permission);
        for (const slot of this.db.getSlots()) {
          if (slot.moduleType === 'notepad' && slot.resourceId === b.notepadId) {
            this.db.setLink(slot.id, 'chat', b.permission);
          }
        }
        break;
      }
      case 'permission/set_global': {
        const b = snap.beforeState as { permission: AccessMode };
        this.db.setMeta('globalWritePermission', b.permission);
        break;
      }
      case 'output/set_mode': {
        const b = snap.beforeState as { mode: OutputMode };
        this.db.setMeta('outputMode', b.mode);
        break;
      }
      case 'slot/swap': {
        const b = snap.beforeState as { slotId: string; moduleType: 'notepad' | 'browser'; resourceId: string };
        const slot = this.db.getSlot(b.slotId);
        if (slot) {
          this.db.updateSlot({ ...slot, moduleType: b.moduleType, resourceId: b.resourceId });
        }
        break;
      }
      case 'browser/navigate': {
        const b = snap.beforeState as { slotId: string; browser: BrowserState };
        const slot = this.db.getSlot(b.slotId);
        if (slot) {
          this.db.updateSlot({ ...slot, browser: b.browser });
        }
        break;
      }
      case 'link/change': {
        const b = snap.beforeState as { sourceId: string; targetId: string; mode: AccessMode | null };
        if (b.mode === null) {
          this.db.removeLink(b.sourceId, b.targetId);
        } else {
          this.db.setLink(b.sourceId, b.targetId, b.mode);
        }
        break;
      }
    }

    const summary = `Reverted: ${snap.summary}`;
    this.db.logActivity('undo', `↩ Reverted ${snap.target}`, snap.summary);
    return { ok: true, summary };
  }
}
