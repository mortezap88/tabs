import { GoogleGenAI } from '@google/genai';
import type {
  BrowserDomSnapshot,
  CardType,
  ChatMessage,
  DomainTag,
  MemoryCard,
  NotepadRecord,
  OutputMode,
  Pass1DecisionResult,
  SlotState,
  WorkspaceSettings,
} from '../src/shared/types.ts';
import { formatDomElementsForPrompt } from '../src/shared/browserDom.ts';

export interface DecisionQuestionSpec {
  type: 'noul' | 'choice' | 'score';
  instructions: string;
  criteria?: Record<string, string> | string[];
}

export interface DecisionAnswer {
  type: 'noul' | 'choice' | 'score';
  noul?: number;
  choice?: string;
  score?: number;
  confidence: number;
  probabilities?: Record<string, number>;
  legend?: Record<string, string>;
}

export interface DecisionProvider {
  name: string;
  evaluate(inputText: string, questions: Record<string, DecisionQuestionSpec>, model: string): Promise<Record<string, DecisionAnswer>>;
}

export interface LLMProvider {
  name: string;
  generateChat(params: {
    model: string;
    systemInstruction: string;
    promptText: string;
  }): Promise<{ text: string }>;
  extractJson<T>(params: {
    model: string;
    systemInstruction: string;
    promptText: string;
    schema: Record<string, unknown>;
  }): Promise<T>;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured. Check Settings > Secrets or switch Chat Mode to Echo (M1 Shell).');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function getDecisionsClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured for Decisions API v1beta.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export class GeminiDecisionProvider implements DecisionProvider {
  public readonly name = 'gemini-decisions';

  async evaluate(
    inputText: string,
    questions: Record<string, DecisionQuestionSpec>,
    model: string,
  ): Promise<Record<string, DecisionAnswer>> {
    const decisionsAi = getDecisionsClient();
    const targetModel = model.replace(/^models\//, '') || 'gemini-decision-2';

    const result = await decisionsAi.decisions.create({
      model: targetModel,
      input: [{ type: 'text', text: inputText }],
      questions: questions as Parameters<typeof decisionsAi.decisions.create>[0]['questions'],
    });

    if (!result.answers) {
      throw new Error('Decisions API returned no answers (possibly blocked by safety filter).');
    }

    const mapped: Record<string, DecisionAnswer> = {};
    for (const [key, ans] of Object.entries(result.answers)) {
      if (!ans) continue;
      if (ans.type === 'noul') {
        mapped[key] = { type: 'noul', noul: ans.noul, confidence: ans.confidence };
      } else if (ans.type === 'choice') {
        mapped[key] = {
          type: 'choice',
          choice: ans.choice,
          confidence: ans.confidence,
          probabilities: ans.probabilities as Record<string, number>,
        };
      } else if (ans.type === 'score') {
        mapped[key] = {
          type: 'score',
          score: ans.score,
          confidence: ans.confidence,
          probabilities: ans.probabilities as Record<string, number>,
          legend: ans.legend as Record<string, string>,
        };
      }
    }
    return mapped;
  }
}

export class GeminiLLMProvider implements LLMProvider {
  public readonly name = 'gemini-interactions';

  async generateChat(params: {
    model: string;
    systemInstruction: string;
    promptText: string;
  }): Promise<{ text: string }> {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: params.model || 'gemini-3.5-flash-lite',
      input: params.promptText,
      system_instruction: params.systemInstruction,
      store: false,
    });

    let fullText = interaction.output_text || '';
    if (!fullText && Array.isArray(interaction.steps)) {
      for (const step of interaction.steps) {
        if (step.type === 'model_output' && Array.isArray(step.content)) {
          for (const part of step.content) {
            if (part.type === 'text' && part.text) {
              fullText += part.text;
            }
          }
        }
      }
    }

    if (!fullText.trim()) {
      throw new Error('Gemini returned an empty response.');
    }
    return { text: fullText.trim() };
  }

  async extractJson<T>(params: {
    model: string;
    systemInstruction: string;
    promptText: string;
    schema: Record<string, unknown>;
  }): Promise<T> {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: params.model || 'gemini-3.5-flash-lite',
      input: params.promptText,
      system_instruction: params.systemInstruction,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: params.schema as never,
      },
    });

    const raw = (interaction.output_text || '').trim();
    if (!raw) {
      throw new Error('Structured JSON extraction returned empty output.');
    }
    return JSON.parse(raw) as T;
  }
}

export function createDecisionProvider(_settings?: WorkspaceSettings): DecisionProvider {
  return new GeminiDecisionProvider();
}

export function createLLMProvider(): LLMProvider {
  return new GeminiLLMProvider();
}

export function serializePass1Input(params: {
  message: string;
  lastMessages: ChatMessage[];
  slots: SlotState[];
  notepads: NotepadRecord[];
  hasPendingDraft: boolean;
  activePane?: 'chat' | 'slot-1' | 'slot-2';
  domSnapshots?: Record<string, BrowserDomSnapshot>;
}): string {
  const { message, lastMessages, slots, notepads, hasPendingDraft, activePane, domSnapshots } = params;
  const slotLines = slots.map((s) => {
    const focusMark = activePane === s.id ? ' [ACTIVE FOCUS]' : '';
    if (s.moduleType === 'notepad') {
      return `${s.id} (${s.label})${focusMark}: notepad ${s.resourceId}`;
    }
    const resultCount = s.browser.lastResults?.length ?? 0;
    const resultsPreview =
      resultCount > 0
        ? ` | visible_results=[${s.browser.lastResults!.slice(0, 6).map((r, i) => `${i + 1}:${r.title}`).join('; ')}]`
        : '';
    const domPreview = formatDomElementsForPrompt(domSnapshots?.[s.id], 20);
    const domBlock = domPreview ? ` | dom_elements=[${domPreview}]` : '';
    const rawSnippet = (domSnapshots?.[s.id]?.viewportText || domSnapshots?.[s.id]?.pageText || '').replace(/\s+/g, ' ').trim();
    const snippetBlock = rawSnippet ? ` | visible_text="${rawSnippet.slice(0, 320)}"` : '';
    return `${s.id} (${s.label})${focusMark}: browser url=${s.browser.url} title="${s.browser.title}"${resultsPreview}${domBlock}${snippetBlock}`;
  });

  const historyText = lastMessages
    .slice(-10)
    .map((m) => `[${m.domainTag}] ${m.role}: ${m.content}`)
    .join('\n');

  const noteNames = notepads.map((n) => n.name).join(', ');

  return JSON.stringify({
    new_user_message: message,
    active_focused_pane: activePane || 'chat',
    has_pending_draft: hasPendingDraft,
    saved_notepad_names: noteNames,
    active_slots: slotLines,
    last_10_messages_raw: historyText,
  });
}

export function buildPass1Questions(noteNames: string[]): Record<string, DecisionQuestionSpec> {
  const noteCriteria: Record<string, string> = {
    new_or_none: 'No existing saved notepad matches, or user wants a new note or none.',
  };
  for (const name of noteNames.slice(0, 60)) {
    const safeKey = name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
    if (safeKey && safeKey !== 'new_or_none') {
      noteCriteria[safeKey] = `Matches saved notepad "${name}".`;
    }
  }

  return {
    primary_target: {
      type: 'choice',
      instructions:
        'Which single workspace pane is `new_user_message` primarily targeting? Inspect open `active_slots` and any live webpage `dom_elements` (inputs, search boxes, buttons, links) carefully. If the user says "inside the box", "in the search bar", "type X", "write X in the box", "click Y", "close this tab/site", "open example.com", "go back", or refers to controls on an open website, choose browser — NOT notepad. If the user mentions "my textbook", "my notes", "the document", or editing text inside a notepad, choose notepad.',
      criteria: {
        browser:
          'Act on a webpage or browser tab: open a URL/site/webpage, close/clear a browser tab or site back to home, go back/forward/reload, type/write into a webpage text box/search field/form, click a button/link, open a search result, or search the web.',
        chat:
          'Ask a question, have a conversation, journal, reflect, explain something, or run a general workspace command without editing a notepad or acting on a webpage.',
        notepad:
          'Add, append, log, record, update, or edit text inside a notepad document (including natural references like "my textbook", "my notes", or "the open document"), or switch a slot to a notepad.',
      },
    },
    is_undo_or_cancel: {
      type: 'noul',
      instructions: 'Does `new_user_message` ask to undo, revert, roll back, or cancel a recent change or pending draft?',
    },
    is_draft_approval: {
      type: 'noul',
      instructions: 'When `has_pending_draft` is true, is `new_user_message` approving or confirming the waiting pending draft edit?',
    },
    is_off_the_record: {
      type: 'noul',
      instructions: 'Does the user indicate this message should NOT be stored in long-term memory (e.g., off the record, private, forget this)?',
    },
    wants_slot_swap: {
      type: 'noul',
      instructions:
        'Does `new_user_message` ask to change which module or notepad is displayed in slot-1 (middle tab) or slot-2 (right tab) — including "open a webpage on the middle tab", "open example.com on the middle tab" when slot-1 is a notepad, "open notepad dog", or "show my textbook on the right tab"? False when a browser is already open in the requested slot and the user just wants to close the site, go back, click a link, type into a box, or navigate.',
    },
    wants_notepad_write: {
      type: 'noul',
      instructions:
        'Does `new_user_message` ask to write, append, add, log, or edit text inside a NOTEPAD document (including "my textbook" or "my notes")? False when the user is telling you to type/write inside a webpage input box, search bar, or browser form.',
    },
    wants_browser_action: {
      type: 'noul',
      instructions:
        'Does `new_user_message` ask to interact with a browser tab or webpage — including opening a URL/site/webpage, closing/clearing a tab or website, going back/forward/reload, typing/writing into a webpage box or search field, clicking a button/link, opening a visible search result, or searching the web?',
    },
    wants_permission_toggle: {
      type: 'noul',
      instructions: 'Does `new_user_message` ask to change output mode (SPEAK vs SILENT)?',
    },
    wants_link_change: {
      type: 'noul',
      instructions: 'Does `new_user_message` ask to connect, wire, link, or unlink a notepad with Chat?',
    },
    target_slot: {
      type: 'choice',
      instructions:
        'Which flexible pane slot is explicitly named by `new_user_message`? Ignore STT homophones like "middle tap"/"middle table" — those mean middle tab (slot-1). Choose `unspecified` if the user did not name a slot position so the app can infer it from the matching open module (e.g., "my textbook" → open notepad, "the webpage" → open browser).',
      criteria: {
        'slot-1': 'Explicitly refers to the middle tab, middle pane, center tab, center pane, slot 1, or first flexible slot.',
        'slot-2': 'Explicitly refers to the right tab, right pane, slot 2, or second flexible slot.',
        both: 'Both flexible tabs / panes.',
        unspecified: 'No slot position named by the user — infer from the open module referenced.',
      },
    },
    existing_note_match: {
      type: 'choice',
      instructions: 'Which existing saved notepad name from `saved_notepad_names` is referenced in `new_user_message`?',
      criteria: noteCriteria,
    },
    needs_chat_reply: {
      type: 'noul',
      instructions: 'Does the user expect a conversational answer or guidance in Chat? False for pure UI commands like "open notepad dog" or "undo".',
    },
    primary_tag: {
      type: 'choice',
      instructions: 'What is the single primary domain tag for `new_user_message`?',
      criteria: {
        personal: 'Personal life, emotions, journaling, boundaries, sleep, therapy-like reflection.',
        repair: 'Phone repair technician bench work, schematics, diode mode, IC troubleshooting, soldering.',
        study: 'General studying, learning concepts, review queues, coursework.',
        general: 'Workspace commands or topics outside the other three domains.',
      },
    },
    needs_cross_domain: {
      type: 'noul',
      instructions: 'Does this turn intentionally connect insights across multiple life/work domains?',
    },
    use_notepad_content: {
      type: 'noul',
      instructions: 'Should active notepad text be injected into the Chat prompt to answer `new_user_message`?',
    },
    use_browser_content: {
      type: 'noul',
      instructions:
        'Should visible content (search results, numbered links, or extracted reader text) from the open browser pane(s) be injected into the Chat prompt to answer `new_user_message`?',
    },
    wants_brief_tts: {
      type: 'noul',
      instructions: 'Is this turn suited for a short spoken bench readout (under 2 sentences) if SPEAK mode is active?',
    },
  };
}

export function normalizePass1Answers(answers: Record<string, DecisionAnswer>): Pass1DecisionResult {
  const noul = (k: string) => ({
    noul: answers[k]?.noul ?? 0,
    confidence: answers[k]?.confidence ?? 0.5,
  });
  const choice = <T extends string>(k: string, fallback: T) => ({
    choice: (answers[k]?.choice as T) ?? fallback,
    confidence: answers[k]?.confidence ?? 0.5,
    probabilities: answers[k]?.probabilities ?? {},
  });

  return {
    primary_target: choice<'browser' | 'chat' | 'notepad'>('primary_target', 'chat'),
    is_undo_or_cancel: noul('is_undo_or_cancel'),
    is_draft_approval: noul('is_draft_approval'),
    is_off_the_record: noul('is_off_the_record'),
    wants_slot_swap: noul('wants_slot_swap'),
    wants_notepad_write: noul('wants_notepad_write'),
    wants_browser_action: noul('wants_browser_action'),
    wants_permission_toggle: noul('wants_permission_toggle'),
    wants_link_change: noul('wants_link_change'),
    target_slot: choice('target_slot', 'unspecified'),
    existing_note_match: choice('existing_note_match', 'new_or_none'),
    needs_chat_reply: noul('needs_chat_reply'),
    primary_tag: choice<DomainTag>('primary_tag', 'general'),
    needs_cross_domain: noul('needs_cross_domain'),
    use_notepad_content: noul('use_notepad_content'),
    use_browser_content: noul('use_browser_content'),
    wants_brief_tts: noul('wants_brief_tts'),
  };
}

export function buildSystemPromptForDomain(tag: DomainTag, outputMode: OutputMode, briefTts: boolean): string {
  const base =
    tag === 'personal'
      ? 'You are a grounded, warm, reflective companion inside a personal workspace. Acknowledge emotional nuance clearly without sounding robotic or preachy.'
      : tag === 'repair'
        ? 'You are a sharp phone-repair bench assistant. Give crisp, step-by-step microsoldering and diagnostic guidance (rails, diode mode, current draw, thermal safety).'
        : tag === 'study'
          ? 'You are a focused study coach. Break concepts down cleanly, connect theory to practical memory anchors, and stay concise.'
          : 'You are a concise personal workspace assistant for phone repair, journaling, and studying.';

  const ttsRule =
    outputMode === 'SPEAK' || briefTts
      ? ' Keep your response direct and concise—ideally 2 short sentences suitable for quick bench readout.'
      : ' Keep paragraphs compact and easy to scan beside active bench notes.';

  const groundingRule =
    ' Grounding rule: Any open webpage pane (middle slot-1 or right slot-2) appears under "Active Workspace Panes" with its live URL, title, currently visible viewport text, and page excerpt. Answer questions about what is on screen strictly from that text. NEVER claim to see items, charts, grids, or models that are not explicitly listed there, and NEVER guess or invent what an unfamiliar item/model name means—if it is not in the captured text or your known facts, say so honestly.';

  return base + ttsRule + groundingRule;
}

export function buildMemoryCardPromptPayload(cards: MemoryCard[]): string {
  if (!cards.length) return '(None selected)';
  const now = Date.now();
  return cards
    .map((c, idx) => {
      const ageDays = Math.max(0, Math.round((now - new Date(c.createdAt).getTime()) / 86400_000));
      return `[M${idx + 1}] (${c.domainTag} · ${c.cardType} · ${ageDays}d ago · ${c.status}) ${c.content}`;
    })
    .join('\n');
}

export const MEMORY_CONSOLIDATION_SCHEMA = {
  type: 'object',
  properties: {
    cards: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          domain_tag: { type: 'string', enum: ['personal', 'repair', 'study', 'general'] },
          card_type: { type: 'string', enum: ['fact', 'preference', 'lesson', 'emotional', 'project'] },
          content: { type: 'string' },
          supersedes_existing_id: { type: 'string' },
        },
        required: ['domain_tag', 'card_type', 'content'],
      },
    },
  },
  required: ['cards'],
};

export interface ConsolidatedCardDraft {
  domain_tag: DomainTag;
  card_type: CardType;
  content: string;
  supersedes_existing_id?: string;
}
