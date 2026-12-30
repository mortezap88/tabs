import type { ActivityEvent, SlotState } from './types';

export type ScrollPaneId = 'chat' | 'slot-1' | 'slot-2';

/**
 * Infers which pane the user's most recent workspace action touched
 * (browser navigation, notepad edit/creation, or slot swap).
 * Returns null when the event is unrelated to a specific pane (e.g. voice, memory, undo).
 */
export function inferPaneFromActivity(
  event: ActivityEvent | undefined,
  slots: SlotState[],
): ScrollPaneId | null {
  if (!event) return null;
  const text = `${event.label} ${event.detail ?? ''}`.toLowerCase();

  // Direct slot mention (e.g. "Navigated slot-2 → duckduckgo.com", "Swapped middle → note:dog")
  if (event.kind === 'browser' || event.kind === 'slot' || event.kind === 'note') {
    if (text.includes('slot-2') || (event.kind === 'slot' && text.includes('right'))) {
      return 'slot-2';
    }
    if (text.includes('slot-1') || (event.kind === 'slot' && text.includes('middle'))) {
      return 'slot-1';
    }

    // Match by active notepad resourceId inside slots (e.g. "✎ note:iphone13 +2 lines")
    if (event.kind === 'note' || event.kind === 'slot') {
      for (const slot of slots) {
        if (
          slot.moduleType === 'notepad' &&
          slot.resourceId &&
          text.includes(slot.resourceId.toLowerCase()) &&
          (slot.id === 'slot-1' || slot.id === 'slot-2')
        ) {
          return slot.id;
        }
      }
    }

    // Browser event without explicit slot id → pick the first slot currently showing a browser
    if (event.kind === 'browser') {
      const browserSlot = slots.find(
        (s) => s.moduleType === 'browser' && (s.id === 'slot-1' || s.id === 'slot-2'),
      );
      if (browserSlot) return browserSlot.id as ScrollPaneId;
    }
  }

  return null;
}

/**
 * Determines the initial scroll target on app boot from the latest activity log entry,
 * falling back to 'chat'.
 */
export function deriveInitialScrollPane(
  activityLog: ActivityEvent[],
  slots: SlotState[],
): ScrollPaneId {
  for (const ev of activityLog) {
    const inferred = inferPaneFromActivity(ev, slots);
    if (inferred) return inferred;
  }
  return 'chat';
}
