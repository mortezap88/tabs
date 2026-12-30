import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AccessMode,
  ActivityEvent,
  BrowserState,
  CardStatus,
  CardType,
  ChatMessage,
  DomainTag,
  LinkEdge,
  MemoryCard,
  MicState,
  ModuleType,
  NotepadRecord,
  OutputMode,
  PendingDraft,
  SlotState,
  UndoSnapshot,
  WorkspaceSettings,
  WorkspaceState,
} from '../src/shared/types.ts';

const DEFAULT_SETTINGS: WorkspaceSettings = {
  llmModel: 'gemini-3.5-flash-lite',
  decisionModel: 'gemini-decision-2',
  chatMode: process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY' ? 'gemini' : 'echo',
  wakePhrase: 'listen to me',
  cancelPhrase: "don't listen",
  sendPhrase: 'send',
  trailingPauseMs: 600,
  pass1ActionThreshold: 0.68,
  pass1ConfidenceThreshold: 0.62,
  pass2ScoreThreshold: 1.5,
  defaultWritePermission: 'read_write',
  defaultOutputMode: 'SILENT',
};

const SHORT_TERM_WINDOW_SIZE = 10;

export class WorkspaceDB {
  private db: DatabaseSync;
  public readonly dbPath: string;
  private ephemeralMicState: MicState = 'IDLE';
  private ephemeralTranscript = '';

  constructor(customPath?: string) {
    const target = customPath || path.resolve(process.cwd(), 'data', 'benchos.sqlite');
    this.dbPath = target;
    if (target !== ':memory:') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
    }
    this.db = new DatabaseSync(target);
    this.initSchema();
    this.seedIfEmpty();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notepads (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        permission TEXT NOT NULL DEFAULT 'read',
        highlight_json TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS slots (
        id TEXT PRIMARY KEY,
        sort_order INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL,
        module_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        browser_json TEXT NOT NULL,
        popped_out INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS links (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'read',
        UNIQUE(source_id, target_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        domain_tag TEXT NOT NULL DEFAULT 'general',
        off_the_record INTEGER NOT NULL DEFAULT 0,
        meta_json TEXT,
        created_at TEXT NOT NULL
      );
    `.replace('id TEXT PRIMARY KEY,\n        seq INTEGER PRIMARY KEY AUTOINCREMENT,', 'seq INTEGER PRIMARY KEY AUTOINCREMENT,\n        id TEXT NOT NULL UNIQUE,'));

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pending_drafts (
        id TEXT PRIMARY KEY,
        notepad_id TEXT NOT NULL,
        notepad_name TEXT NOT NULL,
        mode TEXT NOT NULL,
        target_section TEXT,
        proposed_text TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS undo_snapshots (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        action_type TEXT NOT NULL,
        target TEXT NOT NULL,
        before_json TEXT NOT NULL,
        after_json TEXT NOT NULL,
        summary TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        detail TEXT,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_cards (
        id TEXT PRIMARY KEY,
        domain_tag TEXT NOT NULL,
        card_type TEXT NOT NULL,
        content TEXT NOT NULL,
        source_message_ids TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        supersedes_id TEXT
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_cards_fts USING fts5(
        card_id UNINDEXED,
        domain_tag,
        content
      );
    `);
  }

  private seedIfEmpty(): void {
    const initialized = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('seeded') as { value: string } | undefined;
    if (initialized) return;

    const now = new Date().toISOString();
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000).toISOString();

    // Seed Settings
    const upsertSetting = this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      upsertSetting.run(k, JSON.stringify(v));
    }

    // Seed Meta
    const upsertMeta = this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
    upsertMeta.run('globalWritePermission', 'read_write');
    upsertMeta.run('outputMode', 'SILENT');
    upsertMeta.run('lastConsolidatedSeq', '0');

    // Seed Notepads
    const insertNote = this.db.prepare(
      'INSERT INTO notepads (id, name, title, content, permission, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertNote.run(
      'note:iphone13',
      'iphone13',
      'iPhone 13 Pro — Bench Log',
      `# Intake
- Symptom: No boot, draws 0.08A then drops to 0.00A on DCPS
- Visual: Minor corrosion near bottom sandwich interposer pads

# Measurements
- PP_VDD_MAIN diode mode: 0.341V (nominal)
- PP_BATT_VCC diode mode: 0.004V (short suspect)
- Thermal cam: faint warm spot near U3300 Tigris / charging side

# Next Steps
- Inject 1.2V / 1.5A limited on PP_BATT_VCC rail
- Confirm cap before pulling board`,
      'read_write',
      hoursAgo(2),
    );
    insertNote.run(
      'note:dog',
      'dog',
      'Daily Check-In',
      `# Energy & Sleep
- Slept 6.5 hours; calmer after stepping away from the bench at 8pm
- Shoulder tension eased after 15m walk

# Thoughts
- Want to stop saying yes to rush repairs on Sundays
- Practice keeping Persian room chatter mentally separate from focused bench blocks`,
      'read_write',
      daysAgo(1),
    );
    insertNote.run(
      'note:cat',
      'cat',
      'Study Queue — Microsoldering',
      `# Current Module
- I2C pull-up rails on face ID flex & proximity sensors
- Difference between dead short vs leaky ceramic cap under freeze spray

# Review Later
- Tristar / Hydra U2 current signature patterns
- Reballing 13-series sandwich interposer temp profile (183C vs 158C paste)`,
      'read_write',
      daysAgo(3),
    );

    // Seed Dynamic Flexible Slots (slot-1 = notepad, slot-2 = browser)
    const defaultBrowser: BrowserState = {
      url: 'about:bench',
      title: 'Start',
      history: ['about:bench'],
      historyIndex: 0,
      extracted: null,
    };
    const emptyBrowser: BrowserState = {
      url: 'about:bench',
      title: 'Start',
      history: ['about:bench'],
      historyIndex: 0,
      extracted: null,
    };

    const insertSlot = this.db.prepare(
      'INSERT INTO slots (id, sort_order, label, module_type, resource_id, browser_json, popped_out) VALUES (?, ?, ?, ?, ?, ?, 0)',
    );
    insertSlot.run('slot-1', 1, 'Middle', 'notepad', 'note:iphone13', JSON.stringify(emptyBrowser));
    insertSlot.run('slot-2', 2, 'Right', 'browser', 'browser:main', JSON.stringify(defaultBrowser));

    // Seed Wiring Links
    const insertLink = this.db.prepare(
      'INSERT INTO links (id, source_id, target_id, mode) VALUES (?, ?, ?, ?)',
    );
    insertLink.run('link:slot-1->chat', 'slot-1', 'chat', 'read_write');
    insertLink.run('link:slot-2->chat', 'slot-2', 'chat', 'read_write');

    // Seed initial messages (short-term raw window)
    const insertMsg = this.db.prepare(
      'INSERT INTO messages (id, role, content, domain_tag, off_the_record, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insertMsg.run(
      randomUUID(),
      'user',
      'Back at the bench. Looking at the iPhone 13 Pro with 0.08A boot loop and a near-zero diode reading on PP_BATT_VCC.',
      'repair',
      0,
      JSON.stringify({ provider: 'seed' }),
      hoursAgo(2),
    );
    insertMsg.run(
      randomUUID(),
      'assistant',
      'Keep injection strictly limited: start around 1.0V–1.2V with a 1.5A ceiling on PP_BATT_VCC and check the cap cluster next to U3300 under thermal before separating the sandwich. I can log measurements directly into note:iphone13 whenever you want.',
      'repair',
      0,
      JSON.stringify({ provider: 'seed', usedNotepadIds: ['note:iphone13'] }),
      hoursAgo(2),
    );
    insertMsg.run(
      randomUUID(),
      'user',
      'Feeling lighter today after saying no to two rush drop-offs.',
      'personal',
      0,
      JSON.stringify({ provider: 'seed' }),
      hoursAgo(1),
    );
    insertMsg.run(
      randomUUID(),
      'assistant',
      'Holding that boundary matters—especially when you are juggling deep board diagnostics and study blocks. Keep the Sunday buffer protected.',
      'personal',
      0,
      JSON.stringify({ provider: 'seed' }),
      hoursAgo(1),
    );

    // Seed Long-Term Memory Cards (with FTS5 index)
    this.addMemoryCard('repair', 'lesson', 'iPhone 13 series interposer pads lift easily above 190C; use 158C low-melt paste when testing boot rails.', [], daysAgo(14));
    this.addMemoryCard('repair', 'preference', 'Prefers DCPS current-limit injection starting at 1.0V before pulling main shields.', [], daysAgo(10));
    this.addMemoryCard('personal', 'emotional', 'Sunday rush repairs reliably trigger shoulder tension and burnout by Monday morning.', [], daysAgo(9));
    this.addMemoryCard('study', 'project', 'Studying I2C pull-up resistance values on Face ID flood illuminator flex cables.', [], daysAgo(6));

    // Seed Activity Log
    this.logActivity('slot', 'Wired slot-1 → note:iphone13', 'Initial bench session loaded', now);
    this.logActivity('browser', 'Loaded repair.wiki in slot-2', 'https://repair.wiki/w/Main_Page', now);

    upsertMeta.run('seeded', '1');
  }

  public getSettings(): WorkspaceSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const merged: WorkspaceSettings = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      try {
        (merged as unknown as Record<string, unknown>)[row.key] = JSON.parse(row.value);
      } catch {
        // Ignore malformed setting entry
      }
    }
    return merged;
  }

  public updateSettings(patch: Partial<WorkspaceSettings>): WorkspaceSettings {
    const allowed = new Set<keyof WorkspaceSettings>([
      'llmModel',
      'decisionModel',
      'chatMode',
      'wakePhrase',
      'cancelPhrase',
      'sendPhrase',
      'trailingPauseMs',
      'pass1ActionThreshold',
      'pass1ConfidenceThreshold',
      'pass2ScoreThreshold',
      'defaultWritePermission',
      'defaultOutputMode',
    ]);
    const stmt = this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(patch)) {
      if (!allowed.has(key as keyof WorkspaceSettings) || value === undefined) continue;
      stmt.run(key, JSON.stringify(value));
    }
    return this.getSettings();
  }

  public getMeta(key: string, fallback = ''): string {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : fallback;
  }

  public setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value);
  }

  public setMicState(state: MicState, transcript = ''): void {
    this.ephemeralMicState = state;
    this.ephemeralTranscript = transcript;
  }

  public getNotepads(): NotepadRecord[] {
    const rows = this.db
      .prepare('SELECT id, name, title, content, permission, highlight_json, updated_at FROM notepads ORDER BY updated_at DESC')
      .all() as Array<{
      id: string;
      name: string;
      title: string;
      content: string;
      permission: string;
      highlight_json: string | null;
      updated_at: string;
    }>;
    const now = Date.now();
    return rows.map((r) => {
      let highlight = null;
      if (r.highlight_json) {
        try {
          const parsed = JSON.parse(r.highlight_json);
          if (parsed && typeof parsed.expiresAt === 'number' && parsed.expiresAt > now) {
            highlight = parsed;
          }
        } catch {
          highlight = null;
        }
      }
      return {
        id: r.id,
        name: r.name,
        title: r.title,
        content: r.content,
        permission: (r.permission === 'read_write' ? 'read_write' : 'read') as AccessMode,
        updatedAt: r.updated_at,
        highlight,
      };
    });
  }

  public getNotepad(idOrName: string): NotepadRecord | null {
    const normalized = idOrName.startsWith('note:') ? idOrName : `note:${idOrName}`;
    const row = this.db
      .prepare(
        'SELECT id, name, title, content, permission, highlight_json, updated_at FROM notepads WHERE id = ? OR LOWER(name) = LOWER(?)',
      )
      .get(normalized, idOrName.replace(/^note:/i, '')) as
      | {
          id: string;
          name: string;
          title: string;
          content: string;
          permission: string;
          highlight_json: string | null;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    let highlight = null;
    if (row.highlight_json) {
      try {
        const parsed = JSON.parse(row.highlight_json);
        if (parsed && typeof parsed.expiresAt === 'number' && parsed.expiresAt > Date.now()) {
          highlight = parsed;
        }
      } catch {
        highlight = null;
      }
    }
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      content: row.content,
      permission: (row.permission === 'read_write' ? 'read_write' : 'read') as AccessMode,
      updatedAt: row.updated_at,
      highlight,
    };
  }

  public upsertNotepad(note: {
    id: string;
    name: string;
    title: string;
    content: string;
    permission?: AccessMode;
    highlight?: { startLine: number; endLine: number; expiresAt: number } | null;
  }): NotepadRecord {
    const existing = this.getNotepad(note.id);
    const now = new Date().toISOString();
    const permission = note.permission ?? existing?.permission ?? 'read';
    const highlightJson = note.highlight === undefined ? null : note.highlight ? JSON.stringify(note.highlight) : null;
    this.db
      .prepare(
        `INSERT INTO notepads (id, name, title, content, permission, highlight_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           content = excluded.content,
           permission = excluded.permission,
           highlight_json = excluded.highlight_json,
           updated_at = excluded.updated_at`,
      )
      .run(note.id, note.name, note.title, note.content, permission, highlightJson, now);
    return this.getNotepad(note.id)!;
  }

  public setNotepadPermission(notepadId: string, permission: AccessMode): NotepadRecord | null {
    const note = this.getNotepad(notepadId);
    if (!note) return null;
    this.db
      .prepare('UPDATE notepads SET permission = ?, updated_at = ? WHERE id = ?')
      .run(permission, new Date().toISOString(), note.id);
    return this.getNotepad(note.id);
  }

  public getSlots(): SlotState[] {
    const rows = this.db
      .prepare('SELECT id, label, module_type, resource_id, browser_json, popped_out FROM slots ORDER BY sort_order ASC')
      .all() as Array<{
      id: string;
      label: string;
      module_type: string;
      resource_id: string;
      browser_json: string;
      popped_out: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      moduleType: (r.module_type === 'browser' ? 'browser' : 'notepad') as ModuleType,
      resourceId: r.resource_id,
      browser: JSON.parse(r.browser_json) as BrowserState,
      poppedOut: Boolean(r.popped_out),
    }));
  }

  public getSlot(slotId: string): SlotState | null {
    return this.getSlots().find((s) => s.id === slotId) ?? null;
  }

  public updateSlot(slot: SlotState): void {
    this.db
      .prepare(
        'UPDATE slots SET module_type = ?, resource_id = ?, browser_json = ?, popped_out = ? WHERE id = ?',
      )
      .run(slot.moduleType, slot.resourceId, JSON.stringify(slot.browser), slot.poppedOut ? 1 : 0, slot.id);
  }

  public getLinks(): LinkEdge[] {
    const rows = this.db.prepare('SELECT id, source_id, target_id, mode FROM links ORDER BY id ASC').all() as Array<{
      id: string;
      source_id: string;
      target_id: string;
      mode: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      sourceId: r.source_id,
      targetId: r.target_id,
      mode: (r.mode === 'read_write' ? 'read_write' : 'read') as AccessMode,
    }));
  }

  public setLink(sourceId: string, targetId: string, mode: AccessMode): void {
    const id = `link:${sourceId}->${targetId}`;
    this.db
      .prepare(
        `INSERT INTO links (id, source_id, target_id, mode)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(source_id, target_id) DO UPDATE SET mode = excluded.mode`,
      )
      .run(id, sourceId, targetId, mode);
  }

  public removeLink(sourceId: string, targetId: string): void {
    this.db.prepare('DELETE FROM links WHERE source_id = ? AND target_id = ?').run(sourceId, targetId);
  }

  public getMessages(limit = 100): Array<ChatMessage & { seq: number }> {
    const rows = this.db
      .prepare(
        'SELECT seq, id, role, content, domain_tag, off_the_record, meta_json, created_at FROM messages ORDER BY seq DESC LIMIT ?',
      )
      .all(limit) as Array<{
      seq: number;
      id: string;
      role: string;
      content: string;
      domain_tag: string;
      off_the_record: number;
      meta_json: string | null;
      created_at: string;
    }>;
    return rows.reverse().map((r) => ({
      seq: r.seq,
      id: r.id,
      role: r.role as 'user' | 'assistant' | 'system',
      content: r.content,
      domainTag: (r.domain_tag || 'general') as DomainTag,
      offTheRecord: Boolean(r.off_the_record),
      meta: r.meta_json ? JSON.parse(r.meta_json) : undefined,
      createdAt: r.created_at,
    }));
  }

  public getExactLastMessages(count = SHORT_TERM_WINDOW_SIZE): ChatMessage[] {
    return this.getMessages(count).map(({ seq: _seq, ...rest }) => rest);
  }

  public getMessagesPastWindow(): Array<ChatMessage & { seq: number }> {
    const all = this.getMessages(500);
    if (all.length <= SHORT_TERM_WINDOW_SIZE) return [];
    const lastConsolidatedSeq = Number(this.getMeta('lastConsolidatedSeq', '0')) || 0;
    const older = all.slice(0, all.length - SHORT_TERM_WINDOW_SIZE);
    return older.filter((m) => m.seq > lastConsolidatedSeq && !m.offTheRecord && m.role !== 'system');
  }

  public addMessage(msg: Omit<ChatMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): ChatMessage {
    const id = msg.id || randomUUID();
    const createdAt = msg.createdAt || new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO messages (id, role, content, domain_tag, off_the_record, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        msg.role,
        msg.content,
        msg.domainTag,
        msg.offTheRecord ? 1 : 0,
        msg.meta ? JSON.stringify(msg.meta) : null,
        createdAt,
      );
    return { id, role: msg.role, content: msg.content, domainTag: msg.domainTag, offTheRecord: msg.offTheRecord, meta: msg.meta, createdAt };
  }

  public getPendingDrafts(): PendingDraft[] {
    const rows = this.db
      .prepare(
        'SELECT id, notepad_id, notepad_name, mode, target_section, proposed_text, reason, status, created_at FROM pending_drafts ORDER BY created_at DESC LIMIT 20',
      )
      .all() as Array<{
      id: string;
      notepad_id: string;
      notepad_name: string;
      mode: string;
      target_section: string | null;
      proposed_text: string;
      reason: string;
      status: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      notepadId: r.notepad_id,
      notepadName: r.notepad_name,
      mode: (r.mode === 'patch' ? 'patch' : 'append') as 'append' | 'patch',
      targetSection: r.target_section || undefined,
      proposedText: r.proposed_text,
      reason: r.reason,
      status: (r.status === 'approved' || r.status === 'cancelled' ? r.status : 'pending'),
      createdAt: r.created_at,
    }));
  }

  public addPendingDraft(draft: Omit<PendingDraft, 'id' | 'createdAt' | 'status'>): PendingDraft {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO pending_drafts (id, notepad_id, notepad_name, mode, target_section, proposed_text, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        draft.notepadId,
        draft.notepadName,
        draft.mode,
        draft.targetSection ?? null,
        draft.proposedText,
        draft.reason,
        'pending',
        createdAt,
      );
    return { ...draft, id, status: 'pending', createdAt };
  }

  public updateDraftStatus(draftId: string, status: 'approved' | 'cancelled'): PendingDraft | null {
    this.db.prepare('UPDATE pending_drafts SET status = ? WHERE id = ?').run(status, draftId);
    return this.getPendingDrafts().find((d) => d.id === draftId) ?? null;
  }

  public pushUndoSnapshot(snapshot: Omit<UndoSnapshot, 'id' | 'timestamp'>): UndoSnapshot {
    const id = randomUUID();
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO undo_snapshots (id, action_type, target, before_json, after_json, summary, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        snapshot.actionType,
        snapshot.target,
        JSON.stringify(snapshot.beforeState),
        JSON.stringify(snapshot.afterState),
        snapshot.summary,
        timestamp,
      );
    return { ...snapshot, id, timestamp };
  }

  public getUndoStack(limit = 30): UndoSnapshot[] {
    const rows = this.db
      .prepare(
        'SELECT id, action_type, target, before_json, after_json, summary, timestamp FROM undo_snapshots ORDER BY seq DESC LIMIT ?',
      )
      .all(limit) as Array<{
      id: string;
      action_type: string;
      target: string;
      before_json: string;
      after_json: string;
      summary: string;
      timestamp: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      actionType: r.action_type,
      target: r.target,
      beforeState: JSON.parse(r.before_json),
      afterState: JSON.parse(r.after_json),
      summary: r.summary,
      timestamp: r.timestamp,
    }));
  }

  public popUndoSnapshot(): UndoSnapshot | null {
    const row = this.db
      .prepare(
        'SELECT seq, id, action_type, target, before_json, after_json, summary, timestamp FROM undo_snapshots ORDER BY seq DESC LIMIT 1',
      )
      .get() as
      | {
          seq: number;
          id: string;
          action_type: string;
          target: string;
          before_json: string;
          after_json: string;
          summary: string;
          timestamp: string;
        }
      | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM undo_snapshots WHERE seq = ?').run(row.seq);
    return {
      id: row.id,
      actionType: row.action_type,
      target: row.target,
      beforeState: JSON.parse(row.before_json),
      afterState: JSON.parse(row.after_json),
      summary: row.summary,
      timestamp: row.timestamp,
    };
  }

  public logActivity(kind: ActivityEvent['kind'], label: string, detail?: string, timestamp?: string): ActivityEvent {
    const id = randomUUID();
    const ts = timestamp || new Date().toISOString();
    this.db
      .prepare('INSERT INTO activity_log (id, kind, label, detail, timestamp) VALUES (?, ?, ?, ?, ?)')
      .run(id, kind, label, detail ?? null, ts);
    return { id, kind, label, detail, timestamp: ts };
  }

  public getActivityLog(limit = 40): ActivityEvent[] {
    const rows = this.db
      .prepare('SELECT id, kind, label, detail, timestamp FROM activity_log ORDER BY seq DESC LIMIT ?')
      .all(limit) as Array<{
      id: string;
      kind: string;
      label: string;
      detail: string | null;
      timestamp: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as ActivityEvent['kind'],
      label: r.label,
      detail: r.detail ?? undefined,
      timestamp: r.timestamp,
    }));
  }

  public addMemoryCard(
    domainTag: DomainTag,
    cardType: CardType,
    content: string,
    sourceMessageIds: string[] = [],
    createdAt?: string,
    supersedesId: string | null = null,
  ): MemoryCard {
    const id = randomUUID();
    const ts = createdAt || new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO memory_cards (id, domain_tag, card_type, content, source_message_ids, created_at, status, supersedes_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, domainTag, cardType, content.trim(), JSON.stringify(sourceMessageIds), ts, 'active', supersedesId);
    this.db
      .prepare('INSERT INTO memory_cards_fts (card_id, domain_tag, content) VALUES (?, ?, ?)')
      .run(id, domainTag, content.trim());
    return {
      id,
      domainTag,
      cardType,
      content: content.trim(),
      sourceMessageIds,
      createdAt: ts,
      status: 'active',
      supersedesId,
    };
  }

  public supersedeMemoryCard(cardId: string, newContent?: string): MemoryCard | null {
    const existing = this.getMemoryCards(500).find((c) => c.id === cardId);
    if (!existing) return null;
    this.db.prepare("UPDATE memory_cards SET status = 'superseded' WHERE id = ?").run(cardId);
    if (newContent && newContent.trim()) {
      return this.addMemoryCard(existing.domainTag, existing.cardType, newContent.trim(), existing.sourceMessageIds, undefined, cardId);
    }
    return { ...existing, status: 'superseded' };
  }

  public getMemoryCards(limit = 100): MemoryCard[] {
    const rows = this.db
      .prepare(
        'SELECT id, domain_tag, card_type, content, source_message_ids, created_at, status, supersedes_id FROM memory_cards ORDER BY created_at DESC LIMIT ?',
      )
      .all(limit) as Array<{
      id: string;
      domain_tag: string;
      card_type: string;
      content: string;
      source_message_ids: string;
      created_at: string;
      status: string;
      supersedes_id: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      domainTag: (r.domain_tag || 'general') as DomainTag,
      cardType: (r.card_type || 'fact') as CardType,
      content: r.content,
      sourceMessageIds: JSON.parse(r.source_message_ids || '[]'),
      createdAt: r.created_at,
      status: (r.status === 'superseded' ? 'superseded' : 'active') as CardStatus,
      supersedesId: r.supersedes_id,
    }));
  }

  /**
   * Stage 1 strict-tag FTS5 candidate fetch for Pass 2 Decision 2 reranking.
   */
  public fetchMemoryCandidates(primaryTag: DomainTag, queryText: string, crossDomain: boolean, limit = 40): MemoryCard[] {
    const tokens = queryText
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
      .slice(0, 8);

    const byId = new Map<string, MemoryCard>();

    if (tokens.length > 0) {
      const ftsQuery = tokens.map((t) => `${t}*`).join(' OR ');
      try {
        const sql = crossDomain
          ? `SELECT m.id, m.domain_tag, m.card_type, m.content, m.source_message_ids, m.created_at, m.status, m.supersedes_id
             FROM memory_cards_fts f
             JOIN memory_cards m ON m.id = f.card_id
             WHERE memory_cards_fts MATCH ? AND m.status = 'active'
             LIMIT ?`
          : `SELECT m.id, m.domain_tag, m.card_type, m.content, m.source_message_ids, m.created_at, m.status, m.supersedes_id
             FROM memory_cards_fts f
             JOIN memory_cards m ON m.id = f.card_id
             WHERE memory_cards_fts MATCH ? AND m.domain_tag = ? AND m.status = 'active'
             LIMIT ?`;
        const rows = (crossDomain
          ? this.db.prepare(sql).all(ftsQuery, limit)
          : this.db.prepare(sql).all(ftsQuery, primaryTag, limit)) as Array<{
          id: string;
          domain_tag: string;
          card_type: string;
          content: string;
          source_message_ids: string;
          created_at: string;
          status: string;
          supersedes_id: string | null;
        }>;
        for (const r of rows) {
          byId.set(r.id, {
            id: r.id,
            domainTag: r.domain_tag as DomainTag,
            cardType: r.card_type as CardType,
            content: r.content,
            sourceMessageIds: JSON.parse(r.source_message_ids || '[]'),
            createdAt: r.created_at,
            status: r.status as CardStatus,
            supersedesId: r.supersedes_id,
          });
        }
      } catch {
        // Fallback to recent tag-filtered scan below if FTS syntax cannot parse query
      }
    }

    if (byId.size < limit) {
      const remaining = limit - byId.size;
      const rows = (crossDomain
        ? this.db
            .prepare(
              "SELECT id, domain_tag, card_type, content, source_message_ids, created_at, status, supersedes_id FROM memory_cards WHERE status = 'active' ORDER BY created_at DESC LIMIT ?",
            )
            .all(remaining)
        : this.db
            .prepare(
              "SELECT id, domain_tag, card_type, content, source_message_ids, created_at, status, supersedes_id FROM memory_cards WHERE status = 'active' AND domain_tag = ? ORDER BY created_at DESC LIMIT ?",
            )
            .all(primaryTag, remaining)) as Array<{
        id: string;
        domain_tag: string;
        card_type: string;
        content: string;
        source_message_ids: string;
        created_at: string;
        status: string;
        supersedes_id: string | null;
      }>;
      for (const r of rows) {
        if (!byId.has(r.id)) {
          byId.set(r.id, {
            id: r.id,
            domainTag: r.domain_tag as DomainTag,
            cardType: r.card_type as CardType,
            content: r.content,
            sourceMessageIds: JSON.parse(r.source_message_ids || '[]'),
            createdAt: r.created_at,
            status: r.status as CardStatus,
            supersedesId: r.supersedes_id,
          });
        }
      }
    }

    return Array.from(byId.values()).slice(0, limit);
  }

  public getState(): WorkspaceState {
    const messages = this.getMessages(120).map(({ seq: _seq, ...rest }) => rest);
    return {
      slots: this.getSlots(),
      notepads: this.getNotepads(),
      links: this.getLinks(),
      messages,
      pendingDrafts: this.getPendingDrafts(),
      undoStack: this.getUndoStack(25),
      activityLog: this.getActivityLog(40),
      memoryCards: this.getMemoryCards(100),
      settings: this.getSettings(),
      providerStatus: {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
        dbEngine: 'SQLite (node:sqlite + FTS5)',
        sttEngine: 'Web Speech API + Local Envelope Stub',
        ttsEngine: 'Web Speech Synthesis',
      },
      globalWritePermission: this.getMeta('globalWritePermission', 'read') === 'read_write' ? 'read_write' : 'read',
      outputMode: (this.getMeta('outputMode', 'SILENT') === 'SPEAK' ? 'SPEAK' : 'SILENT') as OutputMode,
      micState: this.ephemeralMicState,
      liveTranscript: this.ephemeralTranscript,
      shortTermWindowSize: SHORT_TERM_WINDOW_SIZE,
      activeShortTermCount: Math.min(messages.length, SHORT_TERM_WINDOW_SIZE),
    };
  }
}
