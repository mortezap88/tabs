import type {
  AccessMode,
  BrowserDomCommand,
  BrowserDomSnapshot,
  ChatMessage,
  DomainTag,
  MemoryCard,
  OutputMode,
  Pass1DecisionResult,
} from '../src/shared/types.ts';
import type { WorkspaceDB } from './db.ts';
import { findBestMatchingLink } from '../src/shared/linkMatch.ts';
import {
  findBestFillableElement,
  formatBrowserContextBlock,
  formatDomElementsForPrompt,
  resolvePrimaryTarget,
  resolveTargetSlotId,
} from '../src/shared/browserDom.ts';
import {
  MEMORY_CONSOLIDATION_SCHEMA,
  buildMemoryCardPromptPayload,
  buildPass1Questions,
  buildSystemPromptForDomain,
  createDecisionProvider,
  createLLMProvider,
  normalizePass1Answers,
  serializePass1Input,
  type ConsolidatedCardDraft,
  type DecisionQuestionSpec,
} from './providers.ts';

export interface PipelineCallbacks {
  revertLast: () => { ok: boolean; summary: string };
  approveDraft: (draftId: string) => { ok: boolean; summary: string };
  cancelDraft: (draftId: string) => { ok: boolean; summary: string };
  swapSlot: (slotId: string, moduleType: 'notepad' | 'browser', resourceId?: string) => void;
  createOrProposeEdit: (params: {
    notepadId: string;
    mode: 'append' | 'patch';
    proposedText: string;
    targetSection?: string;
    reason: string;
  }) => { status: 'applied' | 'draft'; summary: string };
  createNotepad: (name: string, title?: string, content?: string, assignSlotId?: string) => string;
  navigateBrowser: (slotId: string, urlOrQuery: string) => void;
  resetBrowser?: (slotId: string) => void;
  browserBack?: (slotId: string) => void;
  browserForward?: (slotId: string) => void;
  browserReload?: (slotId: string) => void;
  sendBrowserDomCommand: (cmd: Omit<BrowserDomCommand, 'id'>) => void;
  setGlobalPermission: (permission: AccessMode) => void;
  setOutputMode: (mode: OutputMode) => void;
  setLink: (sourceId: string, mode: AccessMode) => void;
  removeLink: (sourceId: string) => void;
}

export interface PipelineOutcome {
  assistantMessage?: ChatMessage;
  spokenSummary?: string;
  pass1?: Pass1DecisionResult;
}

/**
 * Runs the exact two-pass gemini-decision-2 pipeline + generative chat prompt assembly.
 * Propagates real API errors cleanly — never generates fake/heuristic AI decisions.
 */
export async function runDecisionPipeline(
  db: WorkspaceDB,
  userText: string,
  explicitOffTheRecord: boolean,
  callbacks: PipelineCallbacks,
  activePane?: 'chat' | 'slot-1' | 'slot-2',
  domSnapshots: Record<string, BrowserDomSnapshot> = {},
): Promise<PipelineOutcome> {
  const settings = db.getSettings();
  const decisionProvider = createDecisionProvider(settings);
  const llmProvider = createLLMProvider();

  const last10 = db.getExactLastMessages(10);
  const slots = db.getSlots();
  const notepads = db.getNotepads();
  const pendingDrafts = db.getPendingDrafts().filter((d) => d.status === 'pending');
  const hasPendingDraft = pendingDrafts.length > 0;

  // PASS 1 — Single bundled router & tagging call (0 output tokens)
  const pass1Input = serializePass1Input({
    message: userText,
    lastMessages: last10,
    slots,
    notepads,
    hasPendingDraft,
    activePane,
    domSnapshots,
  });
  const pass1Questions = buildPass1Questions(notepads.map((n) => n.name));
  const rawPass1 = await decisionProvider.evaluate(pass1Input, pass1Questions, settings.decisionModel);
  const p1 = normalizePass1Answers(rawPass1);

  const actionCutoff = settings.pass1ActionThreshold;
  const confCutoff = settings.pass1ConfidenceThreshold;
  const offTheRecord = explicitOffTheRecord || p1.is_off_the_record.noul >= actionCutoff;
  const primaryTag: DomainTag = p1.primary_tag.choice || 'general';
  const primaryTarget = resolvePrimaryTarget({
    pass1: p1,
    actionCutoff,
    confCutoff,
    slots,
  });

  // Store the raw user message tagged with Pass 1 output
  db.addMessage({
    role: 'user',
    content: userText,
    domainTag: primaryTag,
    offTheRecord,
    meta: {
      pass1Summary: `tag=${primaryTag} (${Math.round(p1.primary_tag.confidence * 100)}%)`,
    },
  });

  // 1. Undo / Cancel
  if (p1.is_undo_or_cancel.noul >= actionCutoff && p1.is_undo_or_cancel.confidence >= confCutoff) {
    if (hasPendingDraft) {
      const res = callbacks.cancelDraft(pendingDrafts[0].id);
      const reply = db.addMessage({
        role: 'assistant',
        content: res.summary,
        domainTag: primaryTag,
        offTheRecord,
        meta: { provider: decisionProvider.name, spokenSummary: res.summary },
      });
      return { assistantMessage: reply, spokenSummary: res.summary, pass1: p1 };
    }
    const res = callbacks.revertLast();
    const reply = db.addMessage({
      role: 'assistant',
      content: res.summary,
      domainTag: primaryTag,
      offTheRecord,
      meta: { provider: decisionProvider.name, spokenSummary: res.summary },
    });
    if (p1.needs_chat_reply.noul < actionCutoff) {
      return { assistantMessage: reply, spokenSummary: res.summary, pass1: p1 };
    }
  }

  // 2. Draft Approval
  if (hasPendingDraft && p1.is_draft_approval.noul >= actionCutoff && p1.is_draft_approval.confidence >= confCutoff) {
    const res = callbacks.approveDraft(pendingDrafts[0].id);
    const reply = db.addMessage({
      role: 'assistant',
      content: res.summary,
      domainTag: primaryTag,
      offTheRecord,
      meta: { provider: decisionProvider.name, spokenSummary: res.summary },
    });
    if (p1.needs_chat_reply.noul < actionCutoff) {
      return { assistantMessage: reply, spokenSummary: res.summary, pass1: p1 };
    }
  }

  const sideNotes: string[] = [];
  let workingSlots = slots;
  let swappedBrowserSlotId: string | null = null;
  const hasExplicitSlot =
    (p1.target_slot.choice === 'slot-1' || p1.target_slot.choice === 'slot-2') &&
    p1.target_slot.confidence >= 0.45;
  const explicitSlotId = hasExplicitSlot ? (p1.target_slot.choice as 'slot-1' | 'slot-2') : null;

  // 3. Slot Swap (use LLM JSON extraction only if open-ended note name or module is unclear)
  if (p1.wants_slot_swap.noul >= actionCutoff && p1.wants_slot_swap.confidence >= confCutoff) {
    const slotId = explicitSlotId || 'slot-1';
    const matchKey = p1.existing_note_match.choice;
    const matchedNote = notepads.find((n) => n.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) === matchKey);

    if (matchedNote && p1.existing_note_match.confidence >= confCutoff) {
      callbacks.swapSlot(slotId, 'notepad', matchedNote.id);
      workingSlots = db.getSlots();
      sideNotes.push(`Opened ${matchedNote.id} in ${slotId}.`);
    } else if (p1.wants_browser_action.noul >= 0.5) {
      const targetSlotState = workingSlots.find((s) => s.id === slotId);
      const hasOpenBrowser = workingSlots.some((s) => s.moduleType === 'browser');
      const needsSwap =
        (explicitSlotId && targetSlotState?.moduleType !== 'browser') ||
        (!explicitSlotId && !hasOpenBrowser);
      if (needsSwap) {
        callbacks.swapSlot(slotId, 'browser');
        workingSlots = db.getSlots();
        swappedBrowserSlotId = slotId;
        sideNotes.push(`Switched ${slotId} to browser.`);
      }
    } else {
      const extracted = await llmProvider.extractJson<{
        module: 'notepad' | 'browser';
        new_note_name?: string;
        target_slot?: 'slot-1' | 'slot-2';
      }>({
        model: settings.llmModel,
        systemInstruction: 'Extract the requested slot swap command into strict JSON.',
        promptText: `User command: "${userText}"\nSaved notes: ${notepads.map((n) => n.name).join(', ')}`,
        schema: {
          type: 'object',
          properties: {
            module: { type: 'string', enum: ['notepad', 'browser'] },
            new_note_name: { type: 'string' },
            target_slot: { type: 'string', enum: ['slot-1', 'slot-2'] },
          },
          required: ['module'],
        },
      });
      const chosenSlot = explicitSlotId || extracted.target_slot || slotId;
      if (extracted.module === 'browser') {
        callbacks.swapSlot(chosenSlot, 'browser');
        workingSlots = db.getSlots();
        swappedBrowserSlotId = chosenSlot;
        sideNotes.push(`Switched ${chosenSlot} to browser.`);
      } else if (extracted.new_note_name) {
        const noteId = callbacks.createNotepad(extracted.new_note_name, extracted.new_note_name, '', chosenSlot);
        workingSlots = db.getSlots();
        sideNotes.push(`Created & opened ${noteId} in ${chosenSlot}.`);
      }
    }
  }

  // 4. Browser Skill (routed exclusively when primaryTarget === 'browser')
  // Honors explicit middle (slot-1) / right (slot-2) slot choices strictly via resolveTargetSlotId,
  // supports close/back/forward/reload, compound swap+navigate, live DOM fill/click, and search results.
  if (primaryTarget === 'browser' && (p1.wants_browser_action.noul >= 0.45 || p1.primary_target.confidence >= confCutoff)) {
    const resolvedSlotId =
      swappedBrowserSlotId ||
      resolveTargetSlotId({
        decisionSlot: p1.target_slot.choice,
        decisionSlotConfidence: p1.target_slot.confidence,
        slots: workingSlots,
        targetModule: 'browser',
        activePane,
        domSnapshots,
      }) ||
      'slot-2';

    const targetSlot = workingSlots.find((s) => s.id === resolvedSlotId);
    const activeSnap = targetSlot?.moduleType === 'browser' ? domSnapshots[targetSlot.id] : undefined;
    const domElementsText = formatDomElementsForPrompt(activeSnap, 30);
    const resultsList = targetSlot?.moduleType === 'browser' ? targetSlot.browser.lastResults || [] : [];

    const directLabelMatch = userText.match(
      /^(?:please\s+|hey\s+)?(?:select on|select|click on|click|tap on|tap|choose|open)\s+(?:the\s+)?(.+?)(?:\s+(?:send|sent|please))?[.!?]*$/i,
    );
    const labelTarget = directLabelMatch?.[1]?.replace(/\s+(?:link|result|website|site|page|option|item)$/i, '').trim();
    const looksLikeDomain = labelTarget
      ? /^https?:\/\//i.test(labelTarget) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(labelTarget)
      : false;
    const looksLikeTabControl = labelTarget
      ? /\b(middle|center|right|tab|table|tap|browser|web\s?page|close|back|forward|reload|refresh)\b/i.test(userText)
      : false;

    if (targetSlot?.moduleType === 'browser' && resultsList.length > 0 && labelTarget && !looksLikeDomain && !looksLikeTabControl) {
      const matched = findBestMatchingLink(resultsList, labelTarget);
      if (matched) {
        callbacks.navigateBrowser(targetSlot.id, matched.item.url);
        workingSlots = db.getSlots();
        sideNotes.push(`Selected #${matched.index + 1} (${matched.item.title}) in ${targetSlot.id}.`);
      } else {
        sideNotes.push(`Could not find a visible link matching "${labelTarget}" in ${targetSlot.id}.`);
      }
    } else {
      const visibleResultsText = workingSlots
        .filter((s) => s.moduleType === 'browser' && (s.browser.lastResults?.length ?? 0) > 0)
        .map(
          (s) =>
            `Pane ${s.id}${s.id === activePane ? ' [ACTIVE]' : ''} search results for "${s.browser.lastQuery || ''}":\n` +
            s.browser
              .lastResults!.slice(0, 10)
              .map((r, idx) => `  ${idx + 1}. ${r.title} — ${r.url}`)
              .join('\n'),
        )
        .join('\n\n');

      const slotsSummary = workingSlots
        .map((s) => `${s.id} (${s.label}): ${s.moduleType === 'browser' ? `browser url=${s.browser.url}` : `notepad ${s.resourceId}`}`)
        .join(' | ');

      const extracted = await llmProvider.extractJson<{
        action: 'fill' | 'click' | 'navigate' | 'close' | 'back' | 'forward' | 'reload' | 'none';
        target_id?: string;
        value?: string;
        submit?: boolean;
        url_or_query?: string;
        click_query?: string;
        slot_id?: 'slot-1' | 'slot-2';
      }>({
        model: settings.llmModel,
        systemInstruction:
          'You control the built-in browser panes (slot-1 = middle tab, slot-2 = right tab). Pick ONE action:\n' +
          '- "none": use this when the user ONLY wants to open/show a blank browser tab (e.g. "open a web page on the middle tab", "switch middle tab to browser") WITHOUT naming a specific website, domain, URL, or search query. NEVER invent google.com or a default URL!\n' +
          '- "close": close/clear the current website or tab back to the Bench Home bookmarks view (e.g. "close this tab", "close example.com", "close the right tab").\n' +
          '- "back" / "forward" / "reload": browser history or refresh controls.\n' +
          '- "fill": type/write text into a visible input/textarea/search box on the targeted webpage. Set target_id from dom_elements, set value to the clean text to enter (strip STT artifacts like "write down"/"inside the box"/"send"), and set submit=true ONLY if the user asks to search/submit/press enter.\n' +
          '- "click": click a visible button or link on the targeted webpage (set target_id from dom_elements, or click_query to its label).\n' +
          '- "navigate": ONLY when the user explicitly names a URL, domain, site name, search query, or numbered search result (return its exact URL). Ignore STT mistakes like "middle tap" / "middle table" (that means slot-1).',
        promptText:
          `User command: "${userText}"\n` +
          `Current slots: ${slotsSummary}\n` +
          `Resolved target slot: ${resolvedSlotId}${explicitSlotId ? ' [EXPLICITLY REQUESTED]' : ''}\n` +
          `Active focused pane: ${activePane || 'chat'}\n` +
          `${domElementsText ? `Live webpage interactive elements in ${resolvedSlotId} (dom_elements):\n${domElementsText}\n` : `(No live DOM elements captured for ${resolvedSlotId}.)\n`}` +
          `${visibleResultsText ? `\n${visibleResultsText}\n` : ''}`,
        schema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['fill', 'click', 'navigate', 'close', 'back', 'forward', 'reload', 'none'] },
            target_id: { type: 'string' },
            value: { type: 'string' },
            submit: { type: 'boolean' },
            url_or_query: { type: 'string' },
            click_query: { type: 'string' },
            slot_id: { type: 'string', enum: ['slot-1', 'slot-2'] },
          },
          required: ['action'],
        },
      });

      // Explicit slot requested by Pass 1 Decision model ALWAYS wins over LLM extraction
      const chosenSlot = explicitSlotId || swappedBrowserSlotId || extracted.slot_id || resolvedSlotId;
      const chosenSlotState = workingSlots.find((s) => s.id === chosenSlot);
      const chosenSnap = domSnapshots[chosenSlot];

      if (extracted.action === 'close') {
        if (chosenSlotState?.moduleType === 'browser') {
          callbacks.resetBrowser?.(chosenSlot);
          workingSlots = db.getSlots();
          sideNotes.push(`Closed ${chosenSlot} back to home.`);
        } else {
          sideNotes.push(`${chosenSlot} is not showing a webpage.`);
        }
      } else if (extracted.action === 'back') {
        callbacks.browserBack?.(chosenSlot);
        workingSlots = db.getSlots();
        sideNotes.push(`Went back in ${chosenSlot}.`);
      } else if (extracted.action === 'forward') {
        callbacks.browserForward?.(chosenSlot);
        workingSlots = db.getSlots();
        sideNotes.push(`Went forward in ${chosenSlot}.`);
      } else if (extracted.action === 'reload') {
        callbacks.browserReload?.(chosenSlot);
        sideNotes.push(`Reloaded ${chosenSlot}.`);
      } else if (extracted.action === 'fill') {
        const chosenTarget =
          (extracted.target_id && chosenSnap?.elements.some((el) => el.id === extracted.target_id && el.editable)
            ? extracted.target_id
            : findBestFillableElement(chosenSnap)?.id) || undefined;
        const textValue = (extracted.value || '').trim();
        const targetLabel = chosenSnap?.elements.find((el) => el.id === chosenTarget)?.label || 'input box';
        if (!textValue) {
          sideNotes.push(`I didn't catch what text to type into ${targetLabel}.`);
        } else {
          callbacks.sendBrowserDomCommand({
            slotId: chosenSlot,
            kind: 'fill',
            targetId: chosenTarget,
            value: textValue,
            submit: Boolean(extracted.submit),
          });
          sideNotes.push(
            extracted.submit
              ? `Entered "${textValue}" into "${targetLabel}" and submitted in ${chosenSlot}.`
              : `Typed "${textValue}" into "${targetLabel}" in ${chosenSlot}.`,
          );
        }
      } else if (extracted.action === 'click') {
        const targetLabel = chosenSnap?.elements.find((el) => el.id === extracted.target_id)?.label || extracted.click_query || 'element';
        callbacks.sendBrowserDomCommand({
          slotId: chosenSlot,
          kind: 'click',
          targetId: extracted.target_id,
          query: extracted.click_query,
        });
        sideNotes.push(`Clicked "${targetLabel}" in ${chosenSlot}.`);
      } else if (extracted.action === 'navigate' && extracted.url_or_query) {
        if (chosenSlotState && chosenSlotState.moduleType !== 'browser') {
          callbacks.swapSlot(chosenSlot, 'browser');
          sideNotes.push(`Switched ${chosenSlot} to browser.`);
        }
        callbacks.navigateBrowser(chosenSlot, extracted.url_or_query);
        workingSlots = db.getSlots();
        sideNotes.push(`Navigated ${chosenSlot} to ${extracted.url_or_query}.`);
      } else if (extracted.action === 'none' && chosenSlotState && chosenSlotState.moduleType !== 'browser') {
        callbacks.swapSlot(chosenSlot, 'browser');
        workingSlots = db.getSlots();
        sideNotes.push(`Switched ${chosenSlot} to browser.`);
      }
    }
  }

  // 5. Output Mode Toggle (SILENT / SPEAK)
  if (p1.wants_permission_toggle.noul >= actionCutoff && p1.wants_permission_toggle.confidence >= confCutoff) {
    const extracted = await llmProvider.extractJson<{
      output_mode?: 'SILENT' | 'SPEAK' | 'unchanged';
    }>({
      model: settings.llmModel,
      systemInstruction: 'Determine whether the user wants to change output mode (SILENT / SPEAK).',
      promptText: `User command: "${userText}"`,
      schema: {
        type: 'object',
        properties: {
          output_mode: { type: 'string', enum: ['SILENT', 'SPEAK', 'unchanged'] },
        },
        required: ['output_mode'],
      },
    });
    if (extracted.output_mode && extracted.output_mode !== 'unchanged') {
      callbacks.setOutputMode(extracted.output_mode);
      sideNotes.push(`Output mode set to ${extracted.output_mode}.`);
    }
  }

  // 6. Notepad Skill (strictly gated to primaryTarget === 'notepad' so browser box writes never hit notes)
  if (primaryTarget === 'notepad' && p1.wants_notepad_write.noul >= 0.45) {
    const openNotepadSlots = workingSlots.filter((s) => s.moduleType === 'notepad');
    const matchKey = p1.existing_note_match.choice;
    let targetNote = notepads.find((n) => n.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) === matchKey);

    if (!targetNote) {
      const targetNoteSlotId = resolveTargetSlotId({
        decisionSlot: p1.target_slot.choice,
        decisionSlotConfidence: p1.target_slot.confidence,
        slots: workingSlots,
        targetModule: 'notepad',
        activePane,
      });
      const explicitNoteSlot = targetNoteSlotId
        ? openNotepadSlots.find((s) => s.id === targetNoteSlotId)
        : undefined;
      if (explicitNoteSlot && (explicitSlotId || openNotepadSlots.length === 1)) {
        targetNote = notepads.find((n) => n.id === explicitNoteSlot.resourceId);
      }
    }

    if (!targetNote && openNotepadSlots.length > 1) {
      // Ambiguous: two notepads open and no confident match — ask for clarification instead of guessing!
      const names = openNotepadSlots.map((s) => `${s.id} (${s.resourceId})`).join(' or ');
      const msg = db.addMessage({
        role: 'assistant',
        content: `Two notepads are currently open (${names}). Which one should I update?`,
        domainTag: primaryTag,
        offTheRecord,
        meta: { provider: decisionProvider.name, pass1Summary: 'ambiguous_notepad_target' },
      });
      return { assistantMessage: msg, spokenSummary: 'Which open notepad should I update?', pass1: p1 };
    }

    if (targetNote) {
      const editSpec = await llmProvider.extractJson<{
        mode: 'append' | 'patch';
        target_section?: string;
        lines_to_add: string;
        reason: string;
      }>({
        model: settings.llmModel,
        systemInstruction: 'Extract concise Markdown lines to append or patch into the target notepad. Never overwrite the entire note.',
        promptText: `User request: "${userText}"\nTarget notepad (${targetNote.id}):\n${targetNote.content.slice(0, 2000)}`,
        schema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['append', 'patch'] },
            target_section: { type: 'string' },
            lines_to_add: { type: 'string' },
            reason: { type: 'string' },
          },
          required: ['mode', 'lines_to_add', 'reason'],
        },
      });
      const res = callbacks.createOrProposeEdit({
        notepadId: targetNote.id,
        mode: editSpec.mode,
        targetSection: editSpec.target_section,
        proposedText: editSpec.lines_to_add,
        reason: editSpec.reason,
      });
      sideNotes.push(res.summary);
    }
  }

  // Pure UI command check: skip chat reply if Decision 2 says not needed
  if (p1.needs_chat_reply.noul < actionCutoff && sideNotes.length > 0) {
    const summaryText = sideNotes.join(' ');
    const msg = db.addMessage({
      role: 'assistant',
      content: summaryText,
      domainTag: primaryTag,
      offTheRecord,
      meta: { provider: decisionProvider.name, spokenSummary: summaryText, pass1Summary: `command_only (${primaryTag})` },
    });
    return { assistantMessage: msg, spokenSummary: summaryText, pass1: p1 };
  }

  // PASS 2 — Strict-Tag Long-Term Memory Gatekeeper
  const crossDomain = p1.needs_cross_domain.noul >= actionCutoff;
  const candidates = db.fetchMemoryCandidates(primaryTag, userText, crossDomain, 32);
  let winningCards: MemoryCard[] = [];

  if (candidates.length > 0) {
    const now = Date.now();
    const candidatePayload = candidates
      .map((c, idx) => {
        const ageDays = Math.max(0, Math.round((now - new Date(c.createdAt).getTime()) / 86400_000));
        return `C${idx}: [tag=${c.domainTag}, type=${c.cardType}, age_days=${ageDays}, status=${c.status}] ${c.content}`;
      })
      .join('\n');

    const pass2Questions: Record<string, DecisionQuestionSpec> = {};
    candidates.forEach((_c, idx) => {
      pass2Questions[`rel_${idx}`] = {
        type: 'score',
        instructions: `How relevant and still useful is memory card C${idx} for answering the user's new message?`,
        criteria: [
          'Not relevant at all to this message.',
          'Loosely related background only.',
          'Directly relevant and helpful context.',
          'Critical active fact, preference, or constraint for this reply.',
        ],
      };
    });

    const pass2Input = JSON.stringify({
      new_user_message: userText,
      primary_tag: primaryTag,
      last_10_messages: last10.map((m) => `${m.role}: ${m.content}`).join('\n'),
      candidate_memory_cards: candidatePayload,
    });

    const pass2Answers = await decisionProvider.evaluate(pass2Input, pass2Questions, settings.decisionModel);
    const scored = candidates
      .map((card, idx) => ({
        card,
        score: pass2Answers[`rel_${idx}`]?.score ?? 0,
      }))
      .filter((entry) => entry.score >= settings.pass2ScoreThreshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);

    winningCards = scored.map((s) => s.card);
    if (winningCards.length > 0) {
      db.logActivity('memory', `Mem: +${winningCards.length} ${primaryTag}`, winningCards.map((c) => c.content).join(' | ').slice(0, 140));
    }
  }

  // Assemble Generative Chat Context in strict order:
  // 1. Domain system prompt
  // 2. Winning long-term memory cards
  // 3. Active flexible pane content (only if Pass 1 flagged use_notepad_content / use_browser_content)
  // 4. Exact last 10 messages (raw verbatim)
  // 5. Current user message
  const usedNotepadIds: string[] = [];
  let usedBrowserUrl: string | undefined;
  const activeContextBlocks: string[] = [];

  if (p1.use_notepad_content.noul >= 0.55) {
    for (const s of workingSlots) {
      if (s.moduleType === 'notepad') {
        const note = notepads.find((n) => n.id === s.resourceId);
        if (note) {
          usedNotepadIds.push(note.id);
          activeContextBlocks.push(
            `### Active Pane ${s.id} (${note.id})\n${note.content.slice(0, 3000)}`,
          );
        }
      }
    }
  }

  // Always ground the chat model in every open non-home browser pane (whether in slot-1 middle or slot-2 right)
  // using its live viewport text, page excerpt, search results, or extracted text—never hallucinating unseen content.
  for (const s of workingSlots) {
    if (s.moduleType !== 'browser') continue;
    const block = formatBrowserContextBlock({
      slot: s,
      snapshot: domSnapshots[s.id],
      isFocused: s.id === activePane,
    });
    if (block) {
      usedBrowserUrl = usedBrowserUrl || domSnapshots[s.id]?.url || s.browser.extracted?.url || s.browser.url;
      activeContextBlocks.push(block);
    }
  }

  const outputMode = db.getMeta('outputMode', 'SILENT') === 'SPEAK' ? 'SPEAK' : 'SILENT';
  const systemInstruction = buildSystemPromptForDomain(primaryTag, outputMode, p1.wants_brief_tts.noul >= actionCutoff);
  const promptSections = [
    `## Long-Term Memory Cards (${primaryTag}${crossDomain ? ' + cross-domain' : ''})\n${buildMemoryCardPromptPayload(winningCards)}`,
    activeContextBlocks.length ? `## Active Workspace Panes\n${activeContextBlocks.join('\n\n')}` : '',
    `## Recent Conversation (Exact Last 10 Messages)\n${last10.map((m) => `${m.role}: ${m.content}`).join('\n')}`,
    sideNotes.length ? `## Completed Workspace Actions This Turn\n${sideNotes.join('\n')}` : '',
    `## Current User Message\n${userText}`,
  ].filter(Boolean);

  const generated = await llmProvider.generateChat({
    model: settings.llmModel,
    systemInstruction,
    promptText: promptSections.join('\n\n'),
  });

  const spokenSummary =
    outputMode === 'SPEAK'
      ? generated.text.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ').slice(0, 220)
      : undefined;

  const assistantMsg = db.addMessage({
    role: 'assistant',
    content: generated.text,
    domainTag: primaryTag,
    offTheRecord,
    meta: {
      provider: llmProvider.name,
      spokenSummary,
      usedNotepadIds: usedNotepadIds.length ? usedNotepadIds : undefined,
      usedBrowserUrl,
      memoryCardsUsed: winningCards.length,
      pass1Summary: `tag=${primaryTag} · mem=${winningCards.length}`,
    },
  });

  // Trigger async memory consolidation when messages roll past the 10-message window
  void consolidateOlderMessages(db).catch(() => {
    // Non-blocking background job
  });

  return {
    assistantMessage: assistantMsg,
    spokenSummary,
    pass1: p1,
  };
}

/**
 * Consolidates messages older than the exact 10-message short-term window into atomic
 * tagged memory_cards, skipping off-the-record messages and superseding stale truths.
 */
export async function consolidateOlderMessages(db: WorkspaceDB): Promise<number> {
  const candidates = db.getMessagesPastWindow();
  if (candidates.length === 0) return 0;

  const settings = db.getSettings();
  if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') {
    return 0;
  }

  const llm = createLLMProvider();
  const existingActive = db.getMemoryCards(60).filter((c) => c.status === 'active');
  const existingSummary = existingActive
    .map((c) => `[id=${c.id}] (${c.domainTag}/${c.cardType}) ${c.content}`)
    .join('\n');

  const transcript = candidates.map((m) => `[${m.id}] (${m.domainTag}) ${m.role}: ${m.content}`).join('\n');

  const result = await llm.extractJson<{ cards: ConsolidatedCardDraft[] }>({
    model: settings.llmModel,
    systemInstruction:
      'Extract crisp, durable atomic memory cards from messages that rolled out of short-term memory. Ignore small talk. If a new card updates or contradicts an existing active card, set supersedes_existing_id to that existing card id.',
    promptText: `Existing active memory cards:\n${existingSummary || '(none)'}\n\nMessages to consolidate:\n${transcript}`,
    schema: MEMORY_CONSOLIDATION_SCHEMA,
  });

  let created = 0;
  const sourceIds = candidates.map((m) => m.id);
  for (const draft of result.cards || []) {
    if (!draft.content?.trim()) continue;
    if (draft.supersedes_existing_id && existingActive.some((c) => c.id === draft.supersedes_existing_id)) {
      db.supersedeMemoryCard(draft.supersedes_existing_id, draft.content.trim());
    } else {
      db.addMemoryCard(draft.domain_tag || 'general', draft.card_type || 'fact', draft.content.trim(), sourceIds);
    }
    created++;
  }

  const maxSeq = Math.max(...candidates.map((m) => m.seq));
  db.setMeta('lastConsolidatedSeq', String(maxSeq));
  if (created > 0) {
    db.logActivity('memory', `Mem: consolidated +${created}`, `Processed ${candidates.length} older messages`);
  }
  return created;
}
