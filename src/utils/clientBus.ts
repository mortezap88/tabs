import type {
  ActionResult,
  BrowserDomCommand,
  BrowserDomSnapshot,
  BrowserExtractedPage,
  SearchResultItem,
  WorkspaceAction,
  WorkspaceState,
} from '../shared/types';
export type { SearchResultItem };

export function subscribeWorkspaceState(
  onState: (state: WorkspaceState) => void,
  onConnectionChange?: (connected: boolean) => void,
  onBrowserCommand?: (cmd: BrowserDomCommand) => void,
): () => void {
  let closed = false;
  let source: EventSource | null = null;
  let retryTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    source = new EventSource('/api/events');
    source.onopen = () => onConnectionChange?.(true);
    source.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as WorkspaceState;
        onState(parsed);
      } catch {
        // Ignore malformed SSE payload
      }
    };
    source.addEventListener('browser_cmd', (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as BrowserDomCommand;
        if (parsed && typeof parsed.slotId === 'string' && (parsed.kind === 'fill' || parsed.kind === 'click')) {
          onBrowserCommand?.(parsed);
        }
      } catch {
        // Ignore malformed browser command payload
      }
    });
    source.onerror = () => {
      onConnectionChange?.(false);
      source?.close();
      if (!closed) {
        retryTimer = window.setTimeout(connect, 2000);
      }
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    source?.close();
  };
}

export async function dispatchAction(action: WorkspaceAction): Promise<ActionResult> {
  const response = await fetch('/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  });
  const data = (await response.json()) as ActionResult;
  return data;
}

export async function reportBrowserDomSnapshot(
  snapshot: Omit<BrowserDomSnapshot, 'updatedAt'>,
): Promise<void> {
  try {
    await fetch('/api/browser/dom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot),
    });
  } catch {
    // Ignore transient DOM snapshot sync errors
  }
}

export async function requestBrowserExtract(
  slotId: string,
  url: string,
): Promise<{ ok: boolean; extracted?: BrowserExtractedPage; error?: string }> {
  const response = await fetch('/api/browser/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slotId, url }),
  });
  return (await response.json()) as { ok: boolean; extracted?: BrowserExtractedPage; error?: string };
}

export async function requestEmbedCheck(
  url: string,
): Promise<{ embeddable: boolean; reason?: string }> {
  const response = await fetch('/api/browser/check-embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return (await response.json()) as { embeddable: boolean; reason?: string };
}

export async function requestBrowserSearch(
  query: string,
): Promise<{ ok: boolean; results: SearchResultItem[]; error?: string }> {
  const response = await fetch('/api/browser/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  return (await response.json()) as { ok: boolean; results: SearchResultItem[]; error?: string };
}
