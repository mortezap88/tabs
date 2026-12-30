export type DomainTag = 'personal' | 'repair' | 'study' | 'general';

export type ModuleType = 'notepad' | 'browser';

export type AccessMode = 'read' | 'read_write';

export type OutputMode = 'SILENT' | 'SPEAK';

export type MicState = 'IDLE' | 'LISTENING' | 'PROCESSING';

export type CardType = 'fact' | 'preference' | 'lesson' | 'emotional' | 'project';

export type CardStatus = 'active' | 'superseded';

export interface HighlightRange {
  startLine: number; // 1-based inclusive
  endLine: number; // 1-based inclusive
  expiresAt: number;
}

export interface NotepadRecord {
  id: string; // e.g. "note:iphone13"
  name: string; // e.g. "iphone13"
  title: string; // e.g. "iPhone 13 PM Bench Log"
  content: string;
  permission: AccessMode;
  updatedAt: string;
  highlight?: HighlightRange | null;
}

export interface BrowserExtractedPage {
  title: string;
  url: string;
  text: string;
  extractedAt: string;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface BrowserDomElement {
  id: string; // e.g. "e1"
  tag: string; // "input", "textarea", "button", "a", "select", etc.
  inputType?: string; // "text", "search", "email", etc.
  label: string; // placeholder / aria-label / name / visible text
  value?: string;
  editable: boolean;
  isSearch?: boolean;
}

export interface BrowserDomSnapshot {
  slotId: string;
  url: string;
  title: string;
  elements: BrowserDomElement[];
  viewportText?: string;
  pageText?: string;
  updatedAt: string;
}

export interface BrowserDomCommand {
  id: string;
  slotId: string;
  kind: 'fill' | 'click' | 'reload';
  targetId?: string;
  value?: string;
  submit?: boolean;
  query?: string;
}

export interface BrowserState {
  url: string;
  title: string;
  history: string[];
  historyIndex: number;
  extracted: BrowserExtractedPage | null;
  lastResults?: SearchResultItem[];
  lastQuery?: string;
}

export interface SlotState {
  id: string; // "slot-1", "slot-2", extensible to "slot-N"
  label: string; // "Middle", "Right"
  moduleType: ModuleType;
  resourceId: string; // e.g. "note:iphone13" or "browser:main"
  browser: BrowserState;
  poppedOut: boolean;
}

export interface LinkEdge {
  id: string;
  sourceId: string; // e.g. "slot-1" or "note:dog"
  targetId: string; // e.g. "chat"
  mode: AccessMode;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  domainTag: DomainTag;
  offTheRecord: boolean;
  createdAt: string;
  meta?: {
    provider?: string;
    spokenSummary?: string;
    usedNotepadIds?: string[];
    usedBrowserUrl?: string;
    memoryCardsUsed?: number;
    pass1Summary?: string;
    error?: boolean;
  };
}

export interface PendingDraft {
  id: string;
  notepadId: string;
  notepadName: string;
  mode: 'append' | 'patch';
  targetSection?: string;
  proposedText: string;
  reason: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'cancelled';
}

export interface UndoSnapshot {
  id: string;
  actionType: string;
  target: string;
  beforeState: unknown;
  afterState: unknown;
  summary: string;
  timestamp: string;
}

export interface ActivityEvent {
  id: string;
  kind: 'slot' | 'note' | 'browser' | 'memory' | 'undo' | 'permission' | 'link' | 'voice' | 'error';
  label: string;
  detail?: string;
  timestamp: string;
}

export interface MemoryCard {
  id: string;
  domainTag: DomainTag;
  cardType: CardType;
  content: string;
  sourceMessageIds: string[];
  createdAt: string;
  status: CardStatus;
  supersedesId: string | null;
}

export interface WorkspaceSettings {
  llmModel: string;
  decisionModel: string;
  chatMode: 'gemini' | 'echo';
  wakePhrase: string;
  cancelPhrase: string;
  sendPhrase: string;
  trailingPauseMs: number;
  pass1ActionThreshold: number;
  pass1ConfidenceThreshold: number;
  pass2ScoreThreshold: number;
  defaultWritePermission: AccessMode;
  defaultOutputMode: OutputMode;
}

export interface ProviderStatus {
  geminiConfigured: boolean;
  dbEngine: string;
  sttEngine: string;
  ttsEngine: string;
}

export interface WorkspaceState {
  slots: SlotState[];
  notepads: NotepadRecord[];
  links: LinkEdge[];
  messages: ChatMessage[];
  pendingDrafts: PendingDraft[];
  undoStack: UndoSnapshot[];
  activityLog: ActivityEvent[];
  memoryCards: MemoryCard[];
  settings: WorkspaceSettings;
  providerStatus: ProviderStatus;
  globalWritePermission: AccessMode;
  outputMode: OutputMode;
  micState: MicState;
  liveTranscript: string;
  shortTermWindowSize: number;
  activeShortTermCount: number;
}

export interface Pass1DecisionResult {
  primary_target: { choice: 'browser' | 'chat' | 'notepad'; confidence: number; probabilities: Record<string, number> };
  is_undo_or_cancel: { noul: number; confidence: number };
  is_draft_approval: { noul: number; confidence: number };
  is_off_the_record: { noul: number; confidence: number };
  wants_slot_swap: { noul: number; confidence: number };
  wants_notepad_write: { noul: number; confidence: number };
  wants_browser_action: { noul: number; confidence: number };
  wants_permission_toggle: { noul: number; confidence: number };
  wants_link_change: { noul: number; confidence: number };
  target_slot: { choice: string; confidence: number; probabilities: Record<string, number> };
  existing_note_match: { choice: string; confidence: number; probabilities: Record<string, number> };
  needs_chat_reply: { noul: number; confidence: number };
  primary_tag: { choice: DomainTag; confidence: number; probabilities: Record<string, number> };
  needs_cross_domain: { noul: number; confidence: number };
  use_notepad_content: { noul: number; confidence: number };
  use_browser_content: { noul: number; confidence: number };
  wants_brief_tts: { noul: number; confidence: number };
}

// Single typed Action Bus contract: every UI, voice, or chat action goes through this.
export type WorkspaceAction =
  | {
      type: 'chat/submit';
      text: string;
      offTheRecord?: boolean;
      source?: 'typed' | 'voice';
      keepListening?: boolean;
      activePane?: 'chat' | 'slot-1' | 'slot-2';
    }
  | { type: 'chat/clear_error' }
  | { type: 'slot/swap'; slotId: string; moduleType: ModuleType; resourceId?: string }
  | { type: 'slot/pop_out'; slotId: string }
  | { type: 'notepad/create'; name: string; title?: string; content?: string; assignSlotId?: string }
  | { type: 'notepad/save'; notepadId: string; content: string; recordUndo?: boolean }
  | {
      type: 'notepad/propose_edit';
      notepadId: string;
      mode: 'append' | 'patch';
      proposedText: string;
      targetSection?: string;
      reason: string;
      forceDraft?: boolean;
    }
  | { type: 'notepad/set_permission'; notepadId: string; permission: AccessMode }
  | { type: 'draft/approve'; draftId: string }
  | { type: 'draft/cancel'; draftId: string }
  | { type: 'permission/set_global'; permission: AccessMode }
  | { type: 'output/set_mode'; mode: OutputMode }
  | { type: 'browser/navigate'; slotId: string; urlOrQuery: string }
  | { type: 'browser/back'; slotId: string }
  | { type: 'browser/forward'; slotId: string }
  | { type: 'browser/reload'; slotId: string }
  | { type: 'browser/reset'; slotId: string }
  | { type: 'browser/set_extracted'; slotId: string; extracted: BrowserExtractedPage }
  | { type: 'browser/set_results'; slotId: string; query: string; results: SearchResultItem[] }
  | { type: 'link/set'; sourceId: string; targetId?: string; mode: AccessMode }
  | { type: 'link/remove'; sourceId: string; targetId?: string }
  | { type: 'undo/revert_last' }
  | { type: 'mic/set_state'; micState: MicState; liveTranscript?: string }
  | { type: 'settings/update'; patch: Partial<WorkspaceSettings> }
  | { type: 'memory/consolidate_now' }
  | { type: 'memory/add_card'; domainTag: DomainTag; cardType: CardType; content: string }
  | { type: 'memory/supersede'; cardId: string; newContent?: string };

export interface ActionResult {
  ok: boolean;
  error?: string;
  spokenSummary?: string;
  state: WorkspaceState;
}
