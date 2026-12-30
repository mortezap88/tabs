import { useState, useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  FileText,
  ExternalLink,
  Loader2,
  AlertCircle,
  BookOpen,
  Wrench,
  Search,
  Globe,
  Shield,
  ShieldCheck,
} from 'lucide-react';
import type { BrowserDomCommand, BrowserDomElement, BrowserState } from '../shared/types';
import {
  reportBrowserDomSnapshot,
  requestBrowserExtract,
  requestBrowserSearch,
  type SearchResultItem,
} from '../utils/clientBus';

interface BrowserModuleProps {
  slotId: string;
  browser: BrowserState;
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  onNavigate: (slotId: string, urlOrQuery: string) => void;
  onBack: (slotId: string) => void;
  onForward: (slotId: string) => void;
  onReload: (slotId: string) => void;
  onSetResults?: (slotId: string, query: string, results: SearchResultItem[]) => void;
}

const QUICK_BOOKMARKS = [
  { label: 'Wikipedia — Smartphone', url: 'https://en.wikipedia.org/wiki/Smartphone', note: 'Embeds + extracts', icon: BookOpen },
  { label: 'Wikipedia — Soldering', url: 'https://en.wikipedia.org/wiki/Soldering', note: 'Embeds + extracts', icon: Wrench },
  { label: 'Repair Wiki', url: 'https://repair.wiki/w/Main_Page', note: 'Reader view', icon: Wrench },
  { label: 'iFixit Repair Guides', url: 'https://www.ifixit.com/Guide', note: 'Reader view', icon: Search },
];

function extractSearchQueryFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.includes('duckduckgo.com') && parsed.searchParams.get('q')) {
      return parsed.searchParams.get('q');
    }
    if (parsed.hostname.includes('google.com') && parsed.pathname === '/search' && parsed.searchParams.get('q')) {
      return parsed.searchParams.get('q');
    }
  } catch {
    return null;
  }
  return null;
}

function looksLikeSearchQuery(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed) && !trimmed.includes(' ')) return false;
  return true;
}

export function BrowserModule({
  slotId,
  browser,
  headerLeading,
  headerTrailing,
  onNavigate,
  onBack,
  onForward,
  onReload,
  onSetResults,
}: BrowserModuleProps) {
  const isHome = !browser.url || browser.url === 'about:bench';
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [urlInput, setUrlInput] = useState(isHome ? '' : browser.url);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>(() =>
    browser.lastResults && browser.lastResults.length > 0 ? browser.lastResults : [],
  );
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(() =>
    browser.lastQuery || extractSearchQueryFromUrl(browser.url),
  );
  const [searching, setSearching] = useState(false);
  const [safeMode, setSafeMode] = useState(false);
  const [viewMode, setViewMode] = useState<'home' | 'web' | 'text' | 'search'>(
    isHome ? 'home' : extractSearchQueryFromUrl(browser.url) ? 'search' : 'web',
  );

  const isElectronWebview =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { benchElectron?: { isElectron?: boolean } }).benchElectron?.isElectron);

  const runSearch = async (query: string) => {
    setSearching(true);
    setExtractError(null);
    setActiveSearchQuery(query);
    setViewMode('search');
    try {
      const res = await requestBrowserSearch(query);
      if (res.ok) {
        setSearchResults(res.results);
        onSetResults?.(slotId, query, res.results);
      } else {
        setSearchResults([]);
        onSetResults?.(slotId, query, []);
        setExtractError(res.error || 'Search failed.');
      }
    } catch (err) {
      setSearchResults([]);
      onSetResults?.(slotId, query, []);
      setExtractError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleExtract = async (targetUrl?: string) => {
    const urlToRead = targetUrl || browser.url;
    if (!urlToRead || urlToRead === 'about:bench') return;
    setExtracting(true);
    setExtractError(null);
    try {
      const res = await requestBrowserExtract(slotId, urlToRead);
      if (!res.ok) {
        setExtractError(res.error || 'Could not extract page text.');
      } else {
        setViewMode('text');
      }
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setExtracting(false);
    }
  };

  useEffect(() => {
    const nextIsHome = !browser.url || browser.url === 'about:bench';
    setUrlInput(nextIsHome ? '' : browser.url);
    setExtractError(null);

    if (nextIsHome) {
      setViewMode('home');
      setActiveSearchQuery(null);
      setPageLoading(false);
      return;
    }

    // Intercept search URLs (e.g. duckduckgo.com/?q=cat) so they render clean adaptive results
    const q = extractSearchQueryFromUrl(browser.url);
    if (q) {
      setPageLoading(false);
      if (browser.lastQuery === q && browser.lastResults && browser.lastResults.length > 0) {
        setActiveSearchQuery(q);
        setSearchResults(browser.lastResults);
        setViewMode('search');
        return;
      }
      void runSearch(q);
      return;
    }

    // Always default to the actual visual webpage (never force Reader mode)
    setSafeMode(false);
    setViewMode('web');
    setPageLoading(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browser.url, isElectronWebview]);

  // Listen for in-pane link navigation, DOM snapshots, and voice/decision browser commands
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const d = ev.data as {
        type?: string;
        slotId?: string;
        url?: string;
        title?: string;
        elements?: BrowserDomElement[];
        viewportText?: string;
        pageText?: string;
        ok?: boolean;
        label?: string;
        message?: string;
        query?: string;
      } | null;
      if (d?.type === 'benchos:navigate' && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) {
        onNavigate(slotId, d.url);
      } else if (d?.type === 'benchos:dom_snapshot') {
        void reportBrowserDomSnapshot({
          slotId,
          url: typeof d.url === 'string' && d.url ? d.url : browser.url,
          title: typeof d.title === 'string' && d.title ? d.title : browser.title,
          elements: Array.isArray(d.elements) ? d.elements : [],
          viewportText: typeof d.viewportText === 'string' ? d.viewportText : undefined,
          pageText: typeof d.pageText === 'string' ? d.pageText : undefined,
        }).finally(() => {
          window.dispatchEvent(new CustomEvent('benchos:dom-synced', { detail: { slotId } }));
        });
      } else if (d?.type === 'benchos:action_ack') {
        window.dispatchEvent(
          new CustomEvent('benchos:action-ack', {
            detail: { slotId, ok: Boolean(d.ok), label: d.label, message: d.message },
          }),
        );
      } else if (d?.type === 'benchos:click_ack') {
        window.dispatchEvent(
          new CustomEvent('benchos:click-ack', {
            detail: { slotId, ok: Boolean(d.ok), label: d.label, query: d.query },
          }),
        );
      } else if (d?.type === 'benchos:page_unstable') {
        setSafeMode((prev) => {
          if (prev) return prev;
          setPageLoading(true);
          return true;
        });
      }
    };
    const onRequestAllDom = () => {
      if (viewMode !== 'web') return;
      iframeRef.current?.contentWindow?.postMessage({ type: 'benchos:request_dom' }, '*');
    };
    const onVoiceScroll = (ev: Event) => {
      const custom = ev as CustomEvent<{ slotId?: string; direction?: 'down' | 'up'; step?: number }>;
      if (custom.detail?.slotId !== slotId) return;
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: 'benchos:scroll',
          direction: custom.detail.direction || 'down',
          step: custom.detail.step,
        },
        '*',
      );
    };
    const onVoiceClick = (ev: Event) => {
      const custom = ev as CustomEvent<{ slotId?: string; query?: string }>;
      if (custom.detail?.slotId !== slotId || !custom.detail?.query) return;
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: 'benchos:click_text',
          query: custom.detail.query,
        },
        '*',
      );
    };
    const onDomCommand = (ev: Event) => {
      const cmd = (ev as CustomEvent<BrowserDomCommand>).detail;
      if (!cmd || cmd.slotId !== slotId) return;
      if (cmd.kind === 'reload') {
        setPageLoading(true);
        setReloadNonce((n) => n + 1);
        return;
      }
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      if (cmd.kind === 'fill') {
        win.postMessage(
          {
            type: 'benchos:fill',
            targetId: cmd.targetId,
            value: cmd.value ?? '',
            submit: Boolean(cmd.submit),
          },
          '*',
        );
      } else if (cmd.kind === 'click') {
        if (cmd.targetId) {
          win.postMessage({ type: 'benchos:click_el', targetId: cmd.targetId }, '*');
        } else if (cmd.query) {
          win.postMessage({ type: 'benchos:click_text', query: cmd.query }, '*');
        }
      }
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('benchos:scroll-browser', onVoiceScroll);
    window.addEventListener('benchos:click-browser', onVoiceClick);
    window.addEventListener('benchos:dom-command', onDomCommand);
    window.addEventListener('benchos:request-all-dom', onRequestAllDom);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('benchos:scroll-browser', onVoiceScroll);
      window.removeEventListener('benchos:click-browser', onVoiceClick);
      window.removeEventListener('benchos:dom-command', onDomCommand);
      window.removeEventListener('benchos:request-all-dom', onRequestAllDom);
    };
  }, [browser.title, browser.url, onNavigate, slotId, viewMode]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setExtractError(null);
    if (looksLikeSearchQuery(trimmed)) {
      onNavigate(slotId, trimmed);
      void runSearch(trimmed);
      return;
    }
    onNavigate(slotId, trimmed);
  };

  const handleReload = () => {
    if (isHome) return;
    if (viewMode === 'search' && activeSearchQuery) {
      void runSearch(activeSearchQuery);
      return;
    }
    setReloadNonce((n) => n + 1);
    onReload(slotId);
  };

  const handleBookmarkClick = (url: string) => {
    setExtractError(null);
    onNavigate(slotId, url);
  };

  return (
    <div
      data-browser-slot={slotId}
      data-browser-view={viewMode}
      className="flex flex-col h-full min-h-0"
    >
      {/* Single Compact Browser Navigation Bar */}
      <form
        onSubmit={handleSubmit}
        className="h-9 shrink-0 px-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] flex items-center gap-1"
      >
        {headerLeading}
        <button
          type="button"
          onClick={() => onBack(slotId)}
          disabled={browser.historyIndex <= 0}
          aria-label="Browser back"
          className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onForward(slotId)}
          disabled={browser.historyIndex >= browser.history.length - 1}
          aria-label="Browser forward"
          className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={handleReload}
          disabled={isHome}
          aria-label="Browser reload"
          className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
        >
          <RotateCw className="w-3 h-3" />
        </button>

        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          aria-label="Browser URL or search query"
          placeholder="Search or enter URL…"
          className="flex-1 min-w-0 h-6 px-2 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] focus:border-[var(--accent-teal)] focus:outline-none text-[11px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />

        {!isHome && (
          <button
            type="button"
            data-browser-action="bookmarks"
            onClick={() => setViewMode('home')}
            aria-label="Browser bookmarks"
            title="Bookmarks"
            className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
          >
            <BookOpen className="w-3 h-3" />
          </button>
        )}

        {!isHome && !isElectronWebview && viewMode === 'web' && (
          <button
            type="button"
            data-browser-action="safe-mode"
            onClick={() => {
              setPageLoading(true);
              setSafeMode((prev) => !prev);
            }}
            aria-label={safeMode ? 'Enable page scripts' : 'Enable safe static view'}
            title={safeMode ? 'Safe static view ON (click to enable scripts)' : 'Safe static view (blocks crashing/redirecting scripts)'}
            className={`h-6 w-6 rounded flex items-center justify-center shrink-0 transition-colors ${
              safeMode
                ? 'bg-[var(--accent-teal-bg)] border border-[var(--accent-teal-border)] text-[var(--accent-teal-text)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {safeMode ? <ShieldCheck className="w-3 h-3" /> : <Shield className="w-3 h-3" />}
          </button>
        )}

        <button
          type="button"
          data-browser-action="reader"
          onClick={() => {
            if (viewMode === 'text') {
              setViewMode('web');
            } else if (browser.extracted) {
              setViewMode('text');
            } else {
              void handleExtract();
            }
          }}
          disabled={extracting || isHome || viewMode === 'search'}
          aria-label={viewMode === 'text' ? 'Switch back to page view' : 'Extract readable page text for Chat'}
          title={viewMode === 'text' ? 'Page view' : 'Extract readable text'}
          className={`h-6 px-2 rounded text-[10px] font-mono border flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-40 ${
            viewMode === 'text'
              ? 'bg-[var(--bg-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
              : 'bg-[var(--accent-teal-bg)] hover:opacity-90 border-[var(--accent-teal-border)] text-[var(--accent-teal-text)]'
          }`}
        >
          {extracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileText className="w-3 h-3" />}
          <span className="hidden sm:inline">{viewMode === 'text' ? 'Page' : 'Read'}</span>
        </button>

        {!isHome && (
          <a
            href={browser.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open URL in external tab"
            title="Open in new tab"
            className="h-6 w-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
          >
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
        {headerTrailing}
      </form>

      {extractError && (
        <div className="px-3 py-1.5 bg-[var(--accent-rose-bg)] border-b border-[var(--accent-rose-border)] text-[11px] text-[var(--accent-rose-text)] flex items-center gap-1.5 shrink-0">
          <AlertCircle className="w-3.5 h-3.5 text-[var(--accent-rose-text)] shrink-0" />
          <span className="truncate">{extractError}</span>
        </div>
      )}

      {/* Content Area */}
      <div className="flex-1 min-h-0 bg-[var(--bg-pane)] relative overflow-hidden">
        {viewMode === 'home' ? (
          <div data-scroll-container={slotId} className="h-full overflow-y-auto p-5">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-[var(--text-primary)]">
                <Globe className="w-4 h-4 text-[#2563eb] dark:text-[#93c5fd]" />
                <h3 className="text-[13px] font-semibold">Bookmarks</h3>
              </div>

              <div className="divide-y divide-[var(--border-subtle)] border-t border-b border-[var(--border-subtle)]">
                {QUICK_BOOKMARKS.map((bm, idx) => {
                  const Icon = bm.icon;
                  return (
                    <button
                      key={bm.url}
                      type="button"
                      data-browser-item-index={idx + 1}
                      data-browser-item-url={bm.url}
                      data-browser-item-title={bm.label}
                      onClick={() => handleBookmarkClick(bm.url)}
                      className="w-full py-2.5 px-1 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition-colors group"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-4 h-4 rounded bg-[var(--bg-subbar)] border border-[var(--border-subtle)] text-[9px] font-mono text-[var(--text-muted)] group-hover:text-[var(--accent-teal-text)] group-hover:border-[var(--accent-teal-border)] flex items-center justify-center shrink-0 tabular-nums transition-colors">
                          {idx + 1}
                        </span>
                        <Icon className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:text-[var(--accent-teal-text)] shrink-0 transition-colors" />
                        <div className="min-w-0">
                          <div className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                            {bm.label}
                          </div>
                          <div className="text-[10px] font-mono text-[var(--text-muted)] truncate">{bm.url}</div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : viewMode === 'search' ? (
          <div data-scroll-container={slotId} className="h-full overflow-y-auto p-4 space-y-3">
            {searching ? (
              <div className="py-10 flex items-center justify-center gap-2 text-[12px] font-mono text-[var(--text-secondary)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-teal)]" />
                <span>Searching "{activeSearchQuery}"…</span>
              </div>
            ) : searchResults.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <p className="text-[12px] text-[var(--text-secondary)]">No inline search results returned.</p>
                <a
                  href={browser.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[var(--accent-teal-text)] hover:underline"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Open search in new tab</span>
                </a>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {searchResults.map((item, idx) => (
                  <button
                    key={item.url}
                    type="button"
                    data-browser-item-index={idx + 1}
                    data-browser-item-url={item.url}
                    data-browser-item-title={item.title}
                    onClick={() => handleBookmarkClick(item.url)}
                    className="w-full py-3 text-left hover:bg-[var(--bg-hover)] px-1.5 rounded transition-colors flex items-start gap-2.5 group"
                  >
                    <span className="mt-0.5 w-4 h-4 rounded bg-[var(--bg-subbar)] border border-[var(--border-subtle)] text-[9px] font-mono text-[var(--text-muted)] group-hover:text-[var(--accent-teal-text)] group-hover:border-[var(--accent-teal-border)] flex items-center justify-center shrink-0 tabular-nums transition-colors">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-[13px] font-medium text-[#1d4ed8] dark:text-[#7dd3fc] group-hover:underline leading-snug">
                        {item.title}
                      </div>
                      <div className="text-[10px] font-mono text-[var(--text-muted)] truncate">{item.url}</div>
                      {item.snippet && (
                        <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">{item.snippet}</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : viewMode === 'text' && browser.extracted ? (
          <div data-scroll-container={slotId} className="h-full overflow-y-auto p-4 space-y-3">
            <div className="pb-2 border-b border-[var(--border-subtle)]">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">{browser.extracted.title}</h3>
              <p className="text-[10px] font-mono text-[var(--text-muted)] truncate mt-0.5">{browser.extracted.url}</p>
            </div>
            <div className="text-[13px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">
              {browser.extracted.text}
            </div>
          </div>
        ) : (
          <div
            data-scroll-container={slotId}
            data-scroll-iframe="true"
            className="w-full h-full flex flex-col relative"
          >
            {pageLoading && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[var(--bg-pane)]/90 text-[11px] font-mono text-[var(--text-secondary)] pointer-events-none">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-teal)]" />
                <span>Loading {browser.title}…</span>
              </div>
            )}
            <iframe
              ref={iframeRef}
              key={`${browser.url}-${reloadNonce}-${safeMode ? 'safe' : 'js'}`}
              src={
                isElectronWebview
                  ? browser.url
                  : `/api/browser/proxy?slotId=${encodeURIComponent(slotId)}&url=${encodeURIComponent(browser.url)}${safeMode ? '&safe=1' : ''}`
              }
              onLoad={() => {
                setPageLoading(false);
                iframeRef.current?.contentWindow?.postMessage({ type: 'benchos:request_dom' }, '*');
              }}
              title={`Browser pane ${slotId}`}
              sandbox={isElectronWebview ? 'allow-scripts allow-same-origin allow-forms allow-popups' : 'allow-scripts allow-forms allow-popups'}
              referrerPolicy="no-referrer"
              className="flex-1 w-full h-full border-0 bg-white"
            />
          </div>
        )}
      </div>
    </div>
  );
}
