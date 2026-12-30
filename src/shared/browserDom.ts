import type { BrowserDomElement, BrowserDomSnapshot, Pass1DecisionResult, SlotState } from './types.ts';

export type WorkspaceTaskTarget = 'browser' | 'chat' | 'notepad';

/**
 * Formats a compact, token-efficient summary of visible interactive elements
 * on an open webpage so gemini-decision-2 and the browser action skill can
 * target inputs, buttons, and links accurately without screenshots.
 */
export function formatDomElementsForPrompt(snapshot?: BrowserDomSnapshot | null, maxItems = 25): string {
  if (!snapshot || !snapshot.elements.length) return '';
  return snapshot.elements
    .slice(0, maxItems)
    .map((el) => {
      const kind = el.inputType ? `${el.tag}:${el.inputType}` : el.tag;
      const label = el.label ? ` "${el.label.slice(0, 48)}"` : '';
      const value = el.value ? ` val="${el.value.slice(0, 32)}"` : '';
      return `${el.id}:${kind}${label}${value}`;
    })
    .join('; ');
}

/**
 * Resolves the single primary workspace target (browser | notepad | chat) from Pass 1
 * Decision API probabilities, preventing "write down X inside the box" on an open
 * webpage from accidentally mutating the notepad.
 */
export function resolvePrimaryTarget(params: {
  pass1: Pass1DecisionResult;
  actionCutoff: number;
  confCutoff: number;
  slots: SlotState[];
}): WorkspaceTaskTarget {
  const { pass1, actionCutoff, confCutoff, slots } = params;
  const hasBrowser = slots.some((s) => s.moduleType === 'browser');
  const hasNotepad = slots.some((s) => s.moduleType === 'notepad');

  const pt = pass1.primary_target;
  if (pt && pt.confidence >= Math.min(confCutoff, 0.55)) {
    if (pt.choice === 'browser' && (hasBrowser || pass1.wants_browser_action.noul >= actionCutoff)) {
      return 'browser';
    }
    if (pt.choice === 'notepad' && (hasNotepad || pass1.wants_slot_swap.noul >= actionCutoff)) {
      return 'notepad';
    }
    if (pt.choice === 'chat') {
      // Allow explicit strong browser/notepad intent only if chat wasn't decisively chosen
      if (pt.confidence < 0.72) {
        if (pass1.wants_browser_action.noul >= actionCutoff && pass1.wants_browser_action.confidence >= confCutoff) {
          return 'browser';
        }
        if (pass1.wants_notepad_write.noul >= actionCutoff && pass1.wants_notepad_write.confidence >= confCutoff && hasNotepad) {
          return 'notepad';
        }
      }
      return 'chat';
    }
  }

  // Fallback strictly on calibrated Pass 1 noul scores (no text heuristics)
  const bScore = pass1.wants_browser_action.noul;
  const nScore = pass1.wants_notepad_write.noul;
  if (bScore >= actionCutoff && bScore >= nScore) return 'browser';
  if (nScore >= actionCutoff && hasNotepad) return 'notepad';
  return 'chat';
}

/**
 * Picks the best fallback input element from a DOM snapshot when the extractor omits target_id.
 */
export function findBestFillableElement(snapshot?: BrowserDomSnapshot | null): BrowserDomElement | null {
  if (!snapshot || !snapshot.elements.length) return null;
  const editable = snapshot.elements.filter((el) => el.editable);
  if (!editable.length) return null;
  return (
    editable.find((el) => el.isSearch) ||
    editable.find((el) => el.tag === 'textarea') ||
    editable.find((el) => el.inputType === 'text' || el.inputType === 'search') ||
    editable[0]
  );
}

/**
 * Formats live visual/text awareness for an open browser slot (slot-1 middle or slot-2 right)
 * so the chat assistant can accurately answer questions about whatever is currently on screen
 * without hallucinating unseen content.
 */
export function formatBrowserContextBlock(params: {
  slot: SlotState;
  snapshot?: BrowserDomSnapshot | null;
  isFocused: boolean;
}): string | null {
  const { slot, snapshot, isFocused } = params;
  if (slot.moduleType !== 'browser') return null;

  const url = snapshot?.url || slot.browser.url;
  const title = snapshot?.title || slot.browser.title || url;
  const isHome = !url || url === 'about:bench';
  if (isHome) return null;

  const focusLabel = isFocused ? ' · ACTIVE FOCUS' : '';
  const header = `### Open Webpage in ${slot.id} (${slot.label}${focusLabel}): ${title} · ${url}`;
  const parts: string[] = [header];

  const viewportText = snapshot?.viewportText?.trim() || '';
  const pageText = snapshot?.pageText?.trim() || '';

  if (slot.browser.lastResults?.length) {
    const numbered = slot.browser.lastResults
      .slice(0, 10)
      .map((r, idx) => `${idx + 1}. ${r.title}\n   URL: ${r.url}${r.snippet ? `\n   Snippet: ${r.snippet}` : ''}`)
      .join('\n');
    parts.push(`Search Results for "${slot.browser.lastQuery || ''}":\n${numbered}`);
  } else if (slot.browser.extracted) {
    parts.push(`Extracted Page Text:\n${slot.browser.extracted.text.slice(0, 3500)}`);
  }

  if (viewportText) {
    parts.push(`Currently Visible in Viewport:\n${viewportText.slice(0, 3000)}`);
  }
  if (pageText && pageText !== viewportText) {
    parts.push(`Full Page Text Excerpt:\n${pageText.slice(0, 3000)}`);
  }

  const elementsSummary = formatDomElementsForPrompt(snapshot, 20);
  if (elementsSummary) {
    parts.push(`Interactive Controls:\n${elementsSummary}`);
  }

  if (parts.length === 1) {
    parts.push('(No rendered page text has been captured for this tab yet. Tell the user honestly you cannot see its contents right now.)');
  }

  return parts.join('\n');
}

/**
 * Resolves which flexible slot ('slot-1' middle or 'slot-2' right) a skill command targets.
 * Priority:
 * 1. Explicit slot requested by gemini-decision-2 (`target_slot` = 'slot-1' | 'slot-2').
 * 2. Active focused pane if its module already matches `targetModule`.
 * 3. Best matching open slot of `targetModule` (for browser: prefer one with live DOM/results/URL).
 * 4. Null when no slot matches and none was explicitly requested.
 */
export function resolveTargetSlotId(params: {
  decisionSlot?: string;
  decisionSlotConfidence?: number;
  slots: SlotState[];
  targetModule: 'browser' | 'notepad';
  activePane?: 'chat' | 'slot-1' | 'slot-2';
  domSnapshots?: Record<string, BrowserDomSnapshot>;
}): string | null {
  const { decisionSlot, decisionSlotConfidence = 0, slots, targetModule, activePane, domSnapshots } = params;

  if ((decisionSlot === 'slot-1' || decisionSlot === 'slot-2') && decisionSlotConfidence >= 0.45) {
    if (slots.some((s) => s.id === decisionSlot)) {
      return decisionSlot;
    }
  }

  const matching = slots.filter((s) => s.moduleType === targetModule);
  if (matching.length === 0) return null;

  const focusedMatch = matching.find((s) => s.id === activePane);
  if (focusedMatch) return focusedMatch.id;

  if (targetModule === 'browser' && matching.length > 1) {
    const withLivePage = matching.find(
      (s) =>
        (domSnapshots?.[s.id]?.elements.length ?? 0) > 0 ||
        (s.browser.lastResults?.length ?? 0) > 0 ||
        (Boolean(s.browser.url) && s.browser.url !== 'about:bench'),
    );
    if (withLivePage) return withLivePage.id;
  }

  return matching[0].id;
}
