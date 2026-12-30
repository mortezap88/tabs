import { useEffect, useState, useRef, useCallback } from 'react';
import { MessageSquare, FileText, Globe } from 'lucide-react';
import type { WorkspaceAction, WorkspaceSettings, WorkspaceState } from './shared/types';
import {
  VOICE_IDLE_CLEAR_MS,
  applyIdlePatchReset,
  evaluateVoiceChunk,
  normalizeSpeech,
  resolveDisplayBaseAfterIdle,
} from './shared/voiceEnvelope';
import { findBestMatchingLink } from './shared/linkMatch';
import { deriveInitialScrollPane, inferPaneFromActivity, type ScrollPaneId } from './shared/scrollContext';
import { dispatchAction, subscribeWorkspaceState } from './utils/clientBus';
import { playEarcon } from './utils/earcons';
import { speakConcise, stopSpeaking } from './utils/tts';
import { TopBar } from './components/TopBar';
import { ChatPane } from './components/ChatPane';
import { FlexiblePane } from './components/FlexiblePane';
import { SettingsModal } from './components/SettingsModal';

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev?: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export default function App() {
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [connected, setConnected] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<'chat' | 'slot-1' | 'slot-2'>('chat');
  const [isAwake, setIsAwake] = useState(false);
  const [localTranscript, setLocalTranscript] = useState<string>('');
  const [sttLang, setSttLang] = useState<'en-US' | 'fa-IR'>('en-US');
  const [activeScrollPane, setActiveScrollPane] = useState<ScrollPaneId>('chat');

  const stateRef = useRef<WorkspaceState | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const bufferRef = useRef('');
  const displayBaseRef = useRef('');
  const lastPatchRef = useRef('');
  const pendingIdleResetRef = useRef(false);
  const lastVoiceInputSigRef = useRef('');
  const idleClearTimerRef = useRef<number | null>(null);
  const sendTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const micEngineActiveRef = useRef(true);
  const isAwakeRef = useRef(false);
  const wokeFromInterimRef = useRef(false);
  const isFatalMicErrorRef = useRef(false);
  const sttLangRef = useRef<'en-US' | 'fa-IR'>('en-US');
  const activePaneRef = useRef<ScrollPaneId>('chat');
  const mobileTabRef = useRef<ScrollPaneId>('chat');
  const lastInstantCmdRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const didInitScrollPaneRef = useRef(false);
  const lastActivityIdRef = useRef<string | null>(null);
  const lastMessageCountRef = useRef<number>(0);

  stateRef.current = state;
  mobileTabRef.current = mobileTab;

  const setScrollTarget = useCallback((pane: ScrollPaneId) => {
    if (activePaneRef.current === pane) return;
    activePaneRef.current = pane;
    setActiveScrollPane(pane);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const apply = (isDark: boolean) => {
      document.documentElement.classList.toggle('dark', isDark);
    };
    apply(mq.matches);
    const onChange = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeWorkspaceState(
      (next) => setState(next),
      (isConn) => setConnected(isConn),
      (cmd) => {
        window.dispatchEvent(new CustomEvent('benchos:dom-command', { detail: cmd }));
      },
    );
    return unsubscribe;
  }, []);

  // Automatically follow the user's real last activity (browser navigation, notepad edits, slot swaps, or pure chat)
  useEffect(() => {
    if (!state) return;
    const latestActivity = state.activityLog[0];
    const msgCount = state.messages.length;

    if (!didInitScrollPaneRef.current) {
      didInitScrollPaneRef.current = true;
      lastActivityIdRef.current = latestActivity?.id ?? null;
      lastMessageCountRef.current = msgCount;
      const initial = deriveInitialScrollPane(state.activityLog, state.slots);
      activePaneRef.current = initial;
      setActiveScrollPane(initial);
      return;
    }

    let paneFromActivity: ScrollPaneId | null = null;
    if (latestActivity && latestActivity.id !== lastActivityIdRef.current) {
      // Scan any newly prepended activity entries since last update
      const prevId = lastActivityIdRef.current;
      for (const ev of state.activityLog) {
        if (ev.id === prevId) break;
        const inferred = inferPaneFromActivity(ev, state.slots);
        if (inferred) {
          paneFromActivity = inferred;
          break;
        }
      }
      lastActivityIdRef.current = latestActivity.id;
    }

    const hadNewMessage = msgCount > lastMessageCountRef.current;
    lastMessageCountRef.current = msgCount;

    if (paneFromActivity) {
      setScrollTarget(paneFromActivity);
    } else if (hadNewMessage) {
      setScrollTarget('chat');
    }
  }, [state, setScrollTarget]);

  const send = useCallback(async (action: WorkspaceAction) => {
    if (action.type === 'chat/submit') {
      const openWebFrames = document.querySelectorAll('iframe[title^="Browser pane "]').length;
      if (openWebFrames > 0) {
        await new Promise<void>((resolve) => {
          let synced = 0;
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.removeEventListener('benchos:dom-synced', onSynced);
            window.clearTimeout(timer);
            resolve();
          };
          const onSynced = () => {
            synced++;
            if (synced >= openWebFrames) finish();
          };
          const timer = window.setTimeout(finish, 280);
          window.addEventListener('benchos:dom-synced', onSynced);
          window.dispatchEvent(new CustomEvent('benchos:request-all-dom'));
        });
      }
    }
    const res = await dispatchAction(action);
    if (res.state) setState(res.state);
    if (res.spokenSummary && res.state?.outputMode === 'SPEAK') {
      speakConcise(res.spokenSummary);
    }
    return res;
  }, []);

  const syncTranscript = useCallback(
    (micState: 'IDLE' | 'LISTENING', text: string) => {
      const awake = micState === 'LISTENING';
      isAwakeRef.current = awake;
      setIsAwake(awake);
      setLocalTranscript(awake ? text : '');
      void send({ type: 'mic/set_state', micState, liveTranscript: awake ? text : '' });
    },
    [send],
  );

  const stopSpeechRecognition = useCallback(() => {
    if (idleClearTimerRef.current !== null) {
      window.clearTimeout(idleClearTimerRef.current);
      idleClearTimerRef.current = null;
    }
    if (sendTimerRef.current !== null) {
      window.clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
    }
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore already stopped
      }
    }
  }, []);

  const scrollPane = useCallback(
    (target: 'active' | ScrollPaneId, direction: 'down' | 'up'): string => {
      const resolvedId: ScrollPaneId =
        target === 'active'
          ? window.innerWidth < 1024
            ? mobileTabRef.current
            : activePaneRef.current
          : target;

      if (target !== 'active') {
        setScrollTarget(target);
      }

      const container = document.querySelector<HTMLElement>(`[data-scroll-container="${resolvedId}"]`);
      const label = resolvedId === 'chat' ? 'chat' : resolvedId === 'slot-1' ? 'middle' : 'right';

      if (!container) {
        return `[${label}: not visible]`;
      }

      // Live proxied webpages scroll directly inside the real page via our postMessage bridge (no Reader switch).
      if (container.dataset.scrollIframe === 'true') {
        const step = Math.max(260, Math.round(container.clientHeight * 0.7));
        window.dispatchEvent(
          new CustomEvent('benchos:scroll-browser', {
            detail: { slotId: resolvedId, direction, step },
          }),
        );
        return `[${label} ${direction === 'down' ? '↓' : '↑'}]`;
      }

      const el = container.querySelector<HTMLTextAreaElement>('textarea') || container;
      if (el.scrollHeight <= el.clientHeight + 2) {
        return `[${label}: fits on screen]`;
      }

      const step = Math.max(240, Math.round(el.clientHeight * 0.65));
      el.scrollBy({ top: direction === 'down' ? step : -step, behavior: 'smooth' });
      return `[${label} ${direction === 'down' ? '↓' : '↑'}]`;
    },
    [setScrollTarget],
  );

  const shouldRunInstantCmd = useCallback((key: string): boolean => {
    const now = Date.now();
    if (lastInstantCmdRef.current.key === key && now - lastInstantCmdRef.current.at < 1200) {
      return false;
    }
    lastInstantCmdRef.current = { key, at: now };
    return true;
  }, []);

  const openBrowserItem = useCallback(
    (index: number): string => {
      const browserRoots = Array.from(document.querySelectorAll<HTMLElement>('[data-browser-slot]'));
      if (browserRoots.length === 0) {
        return '[no browser open]';
      }

      const activeId = window.innerWidth < 1024 ? mobileTabRef.current : activePaneRef.current;
      const findItemIn = (root: HTMLElement) =>
        root.querySelector<HTMLElement>(`[data-browser-item-index="${index}"]`);

      const orderedRoots = [
        // 1. Active focused browser slot if it has visible items
        ...browserRoots.filter((r) => r.dataset.browserSlot === activeId),
        // 2. Any browser slot currently displaying search results
        ...browserRoots.filter((r) => r.dataset.browserSlot !== activeId && r.dataset.browserView === 'search'),
        // 3. Remaining open browser slots (e.g. bookmarks)
        ...browserRoots.filter((r) => r.dataset.browserSlot !== activeId && r.dataset.browserView !== 'search'),
      ];

      for (const root of orderedRoots) {
        const item = findItemIn(root);
        const slotId = root.dataset.browserSlot as 'slot-1' | 'slot-2' | undefined;
        const url = item?.dataset.browserItemUrl;
        if (item && slotId && url) {
          const rawTitle = item.dataset.browserItemTitle || url;
          const shortTitle = rawTitle.length > 36 ? `${rawTitle.slice(0, 35)}…` : rawTitle;
          setScrollTarget(slotId);
          setMobileTab(slotId);
          void send({ type: 'browser/navigate', slotId, urlOrQuery: url });
          return `[opened #${index}: ${shortTitle}]`;
        }
      }

      return `[no link #${index} visible]`;
    },
    [send, setScrollTarget],
  );

  const selectBrowserLink = useCallback(
    (query: string): string => {
      const browserRoots = Array.from(document.querySelectorAll<HTMLElement>('[data-browser-slot]'));
      if (browserRoots.length === 0) {
        return '[no browser open]';
      }

      const activeId = window.innerWidth < 1024 ? mobileTabRef.current : activePaneRef.current;
      const orderedRoots = [
        ...browserRoots.filter((r) => r.dataset.browserSlot === activeId),
        ...browserRoots.filter((r) => r.dataset.browserSlot !== activeId && r.dataset.browserView === 'search'),
        ...browserRoots.filter((r) => r.dataset.browserSlot !== activeId && r.dataset.browserView !== 'search'),
      ];

      // 1. Check active/visible search results & bookmarks first using shared link matcher
      for (const root of orderedRoots) {
        const view = root.dataset.browserView;
        const slotId = root.dataset.browserSlot as 'slot-1' | 'slot-2' | undefined;
        if (!slotId || (view !== 'search' && view !== 'home')) continue;

        const itemEls = Array.from(root.querySelectorAll<HTMLElement>('[data-browser-item-url]'));
        const items = itemEls.map((el) => ({
          title: el.dataset.browserItemTitle || el.textContent || '',
          url: el.dataset.browserItemUrl || '',
          snippet: el.querySelector('p')?.textContent || '',
        }));
        const matched = findBestMatchingLink(items, query);
        if (matched && matched.item.url) {
          const shortTitle =
            matched.item.title.length > 36 ? `${matched.item.title.slice(0, 35)}…` : matched.item.title;
          setScrollTarget(slotId);
          setMobileTab(slotId);
          void send({ type: 'browser/navigate', slotId, urlOrQuery: matched.item.url });
          return `[selected #${matched.index + 1}: ${shortTitle}]`;
        }
      }

      // 2. If a live proxied webpage is active, click the best matching visible link inside it
      const liveRoot =
        orderedRoots.find((r) => r.dataset.browserView === 'web') || null;
      if (liveRoot) {
        const slotId = liveRoot.dataset.browserSlot as 'slot-1' | 'slot-2';
        setScrollTarget(slotId);
        setMobileTab(slotId);
        window.dispatchEvent(
          new CustomEvent('benchos:click-browser', { detail: { slotId, query } }),
        );
        return `[selecting "${query}"…]`;
      }

      return `[no link matching "${query}"]`;
    },
    [send, setScrollTarget],
  );

  useEffect(() => {
    const onClickAck = (ev: Event) => {
      const custom = ev as CustomEvent<{ slotId?: string; ok?: boolean; label?: string; query?: string }>;
      const msg = custom.detail?.ok
        ? `[clicked: ${custom.detail.label || 'link'}]`
        : `[no link matching "${custom.detail?.query || ''}"]`;
      const combined = [displayBaseRef.current, msg].filter(Boolean).join(' ');
      if (isAwakeRef.current) {
        syncTranscript('LISTENING', combined);
      }
    };
    const onActionAck = (ev: Event) => {
      const custom = ev as CustomEvent<{ slotId?: string; ok?: boolean; label?: string; message?: string }>;
      const msg = custom.detail?.ok
        ? `[${custom.detail.label || 'done'}]`
        : `[${custom.detail?.message || 'action failed'}]`;
      const combined = [displayBaseRef.current, msg].filter(Boolean).join(' ');
      if (isAwakeRef.current) {
        syncTranscript('LISTENING', combined);
      }
    };
    window.addEventListener('benchos:click-ack', onClickAck);
    window.addEventListener('benchos:action-ack', onActionAck);
    return () => {
      window.removeEventListener('benchos:click-ack', onClickAck);
      window.removeEventListener('benchos:action-ack', onActionAck);
    };
  }, [syncTranscript]);

  const runBrowserNav = useCallback(
    (nav: 'back' | 'forward' | 'reload' | 'reader' | 'bookmarks'): string => {
      const liveState = stateRef.current;
      const browserSlots = (liveState?.slots || []).filter((s) => s.moduleType === 'browser');
      if (browserSlots.length === 0) return '[no browser open]';

      const activeId = window.innerWidth < 1024 ? mobileTabRef.current : activePaneRef.current;
      const targetSlot =
        browserSlots.find((s) => s.id === activeId) ||
        browserSlots.find((s) => (s.browser.lastResults?.length ?? 0) > 0) ||
        browserSlots[0];
      const slotId = targetSlot.id as 'slot-1' | 'slot-2';
      setScrollTarget(slotId);
      setMobileTab(slotId);

      if (nav === 'back') {
        void send({ type: 'browser/back', slotId });
        return `[${slotId === 'slot-1' ? 'middle' : 'right'}: back]`;
      }
      if (nav === 'forward') {
        void send({ type: 'browser/forward', slotId });
        return `[${slotId === 'slot-1' ? 'middle' : 'right'}: forward]`;
      }
      if (nav === 'reload') {
        void send({ type: 'browser/reload', slotId });
        return `[${slotId === 'slot-1' ? 'middle' : 'right'}: reload]`;
      }
      const root = document.querySelector<HTMLElement>(`[data-browser-slot="${slotId}"]`);
      const btn = root?.querySelector<HTMLButtonElement>(`[data-browser-action="${nav}"]`);
      if (btn) {
        btn.click();
        return `[${slotId === 'slot-1' ? 'middle' : 'right'}: ${nav}]`;
      }
      return `[${nav}: unavailable]`;
    },
    [send, setScrollTarget],
  );

  const startSpeechRecognition = useCallback(() => {
    if (!micEngineActiveRef.current || isFatalMicErrorRef.current) return;
    if (recognitionRef.current) return;

    const SpeechCtor = (
      window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      }
    ).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

    if (!SpeechCtor) return;

    const rec = new SpeechCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = sttLangRef.current;
    recognitionRef.current = rec;

    const applyLangSwitch = (nextLang: 'en-US' | 'fa-IR') => {
      if (sttLangRef.current === nextLang) {
        const msg = nextLang === 'fa-IR' ? '[Persian STT already ON]' : '[English STT already ON]';
        if (isAwakeRef.current) {
          syncTranscript('LISTENING', [displayBaseRef.current, msg].filter(Boolean).join(' '));
        }
        return;
      }
      sttLangRef.current = nextLang;
      setSttLang(nextLang);
      playEarcon(nextLang === 'fa-IR' ? 'listen' : 'cancel');
      const msg = nextLang === 'fa-IR' ? '[Persian STT ON (fa-IR)]' : '[English STT ON (en-US)]';
      if (isAwakeRef.current) {
        syncTranscript('LISTENING', [displayBaseRef.current, msg].filter(Boolean).join(' '));
      }
      if (micEngineActiveRef.current) {
        stopSpeechRecognition();
        startSpeechRecognition();
      }
    };

    const clearIdleTimer = () => {
      if (idleClearTimerRef.current !== null) {
        window.clearTimeout(idleClearTimerRef.current);
        idleClearTimerRef.current = null;
      }
    };

    const scheduleIdleClear = () => {
      clearIdleTimer();
      idleClearTimerRef.current = window.setTimeout(() => {
        idleClearTimerRef.current = null;
        if (!isAwakeRef.current || sendTimerRef.current !== null) return;
        const settled = applyIdlePatchReset({
          buffer: bufferRef.current,
          displayBase: displayBaseRef.current,
          lastPatch: lastPatchRef.current,
          pendingDisplayReset: pendingIdleResetRef.current,
        });
        bufferRef.current = settled.nextState.buffer;
        displayBaseRef.current = settled.nextState.displayBase;
        lastPatchRef.current = settled.nextState.lastPatch;
        pendingIdleResetRef.current = settled.nextState.pendingDisplayReset;
        lastVoiceInputSigRef.current = '';
        syncTranscript('LISTENING', settled.displayText);
      }, VOICE_IDLE_CLEAR_MS);
    };

    const stripWakePrefix = (raw: string, wakePhrase: string): { matched: boolean; afterWake: string } => {
      const wakeNorm = normalizeSpeech(wakePhrase || 'listen to me');
      if (!wakeNorm) return { matched: false, afterWake: raw };
      const normRaw = normalizeSpeech(raw);
      if (!normRaw.includes(wakeNorm)) return { matched: false, afterWake: raw };
      const escapedWords = wakeNorm.split(' ').filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
      const re = new RegExp(`^.*?\\b${escapedWords}\\b[\\s,.:;!?-]*`, 'i');
      return { matched: true, afterWake: raw.replace(re, '').trim() };
    };

    rec.onresult = (event) => {
      if (!micEngineActiveRef.current) return;
      const liveState = stateRef.current;
      if (!liveState) return;
      let finalChunk = '';
      let interimChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript || '';
        if (result.isFinal) {
          finalChunk += transcript + ' ';
        } else {
          interimChunk += transcript;
        }
      }

      const envConfig = {
        wakePhrase: liveState.settings.wakePhrase,
        cancelPhrase: liveState.settings.cancelPhrase,
        sendPhrase: liveState.settings.sendPhrase,
        trailingPauseMs: liveState.settings.trailingPauseMs,
      };

      const trimmedFinal = finalChunk.trim();
      const trimmedInterim = interimChunk.trim();

      // Always-listening background mode: when asleep (gray), ignore everything except the wake phrase.
      if (!isAwakeRef.current) {
        if (trimmedFinal) {
          const wakeRes = evaluateVoiceChunk({
            state: 'IDLE',
            buffer: '',
            chunk: finalChunk,
            config: envConfig,
            keepListening: false,
          });
          if (wakeRes.nextState === 'LISTENING') {
            wokeFromInterimRef.current = false;
            playEarcon('listen');
            bufferRef.current = wakeRes.nextBuffer;
            displayBaseRef.current = wakeRes.nextBuffer;
            lastPatchRef.current = wakeRes.nextBuffer;
            pendingIdleResetRef.current = false;
            lastVoiceInputSigRef.current = wakeRes.nextBuffer ? `f:${wakeRes.nextBuffer}` : '';
            if (wakeRes.event === 'cancel') {
              syncTranscript('IDLE', '');
              return;
            }
            if (wakeRes.nextBuffer) scheduleIdleClear();
            syncTranscript('LISTENING', wakeRes.nextBuffer);
          }
          return;
        }
        if (trimmedInterim) {
          const wakeCheck = stripWakePrefix(trimmedInterim, envConfig.wakePhrase);
          if (wakeCheck.matched) {
            wokeFromInterimRef.current = true;
            playEarcon('listen');
            bufferRef.current = '';
            displayBaseRef.current = '';
            lastPatchRef.current = wakeCheck.afterWake;
            pendingIdleResetRef.current = false;
            lastVoiceInputSigRef.current = wakeCheck.afterWake ? `i:${wakeCheck.afterWake}` : '';
            if (wakeCheck.afterWake) scheduleIdleClear();
            syncTranscript('LISTENING', wakeCheck.afterWake);
          }
        }
        return;
      }

      if (trimmedFinal) {
        let effectiveFinal = finalChunk;
        if (wokeFromInterimRef.current) {
          const stripped = stripWakePrefix(trimmedFinal, envConfig.wakePhrase);
          wokeFromInterimRef.current = false;
          if (stripped.matched) {
            effectiveFinal = stripped.afterWake;
          }
        }
        const effectiveTrimmedFinal = effectiveFinal.trim();
        if (!effectiveTrimmedFinal) {
          return;
        }

        const nextDisplayBase = resolveDisplayBaseAfterIdle(
          {
            buffer: bufferRef.current,
            displayBase: displayBaseRef.current,
            lastPatch: lastPatchRef.current,
            pendingDisplayReset: pendingIdleResetRef.current,
          },
          effectiveTrimmedFinal,
          envConfig.sendPhrase,
        );
        const transition = evaluateVoiceChunk({
          state: 'LISTENING',
          buffer: bufferRef.current,
          chunk: effectiveFinal,
          config: envConfig,
          keepListening: false,
        });

        if (transition.event === 'set_lang' && transition.speechLang) {
          if (shouldRunInstantCmd(`lang:${transition.speechLang}`)) {
            applyLangSwitch(transition.speechLang);
          }
          return;
        }

        if (transition.event === 'focus_pane' && transition.focusTarget) {
          const target = transition.focusTarget;
          if (shouldRunInstantCmd(`focus:${target}`)) {
            setScrollTarget(target);
            setMobileTab(target);
            const label = target === 'chat' ? 'left panel' : target === 'slot-1' ? 'middle panel' : 'right panel';
            syncTranscript('LISTENING', [nextDisplayBase, `[${label}]`].filter(Boolean).join(' '));
          }
          return;
        }

        if (transition.event === 'scroll' && transition.scrollDirection) {
          const target = transition.scrollTarget || 'active';
          if (shouldRunInstantCmd(`scroll:${target}:${transition.scrollDirection}`)) {
            const feedback = scrollPane(target, transition.scrollDirection);
            syncTranscript('LISTENING', [nextDisplayBase, feedback].filter(Boolean).join(' '));
          }
          return;
        }

        if (transition.event === 'open_result' && transition.resultIndex) {
          const idx = transition.resultIndex;
          if (shouldRunInstantCmd(`open_result:${idx}`)) {
            clearIdleTimer();
            if (sendTimerRef.current !== null) {
              window.clearTimeout(sendTimerRef.current);
              sendTimerRef.current = null;
            }
            bufferRef.current = '';
            displayBaseRef.current = '';
            lastPatchRef.current = '';
            pendingIdleResetRef.current = false;
            lastVoiceInputSigRef.current = '';
            const feedback = openBrowserItem(idx);
            playEarcon('send');
            syncTranscript('LISTENING', feedback);
          }
          return;
        }

        if (transition.event === 'select_link' && transition.linkQuery) {
          const query = transition.linkQuery;
          if (shouldRunInstantCmd(`select_link:${query.toLowerCase()}`)) {
            clearIdleTimer();
            if (sendTimerRef.current !== null) {
              window.clearTimeout(sendTimerRef.current);
              sendTimerRef.current = null;
            }
            bufferRef.current = '';
            displayBaseRef.current = '';
            lastPatchRef.current = '';
            pendingIdleResetRef.current = false;
            lastVoiceInputSigRef.current = '';
            const feedback = selectBrowserLink(query);
            playEarcon('send');
            syncTranscript('LISTENING', feedback);
          }
          return;
        }

        if (transition.event === 'browser_nav' && transition.browserNav) {
          const nav = transition.browserNav;
          if (shouldRunInstantCmd(`browser_nav:${nav}`)) {
            clearIdleTimer();
            if (sendTimerRef.current !== null) {
              window.clearTimeout(sendTimerRef.current);
              sendTimerRef.current = null;
            }
            bufferRef.current = '';
            displayBaseRef.current = '';
            lastPatchRef.current = '';
            pendingIdleResetRef.current = false;
            lastVoiceInputSigRef.current = '';
            const feedback = runBrowserNav(nav);
            syncTranscript('LISTENING', feedback);
          }
          return;
        }

        if (sendTimerRef.current !== null) {
          window.clearTimeout(sendTimerRef.current);
          sendTimerRef.current = null;
        }

        bufferRef.current = transition.nextBuffer;

        if (transition.event === 'cancel') {
          clearIdleTimer();
          bufferRef.current = '';
          displayBaseRef.current = '';
          lastPatchRef.current = '';
          pendingIdleResetRef.current = false;
          lastVoiceInputSigRef.current = '';
          wokeFromInterimRef.current = false;
          playEarcon('cancel');
          syncTranscript('IDLE', '');
          return;
        }

        if (transition.event === 'arm_send' && transition.payloadToSubmit) {
          clearIdleTimer();
          displayBaseRef.current = '';
          lastPatchRef.current = '';
          pendingIdleResetRef.current = false;
          lastVoiceInputSigRef.current = '';
          const payload = transition.payloadToSubmit;
          syncTranscript('LISTENING', `${payload} [sending…]`);
          sendTimerRef.current = window.setTimeout(() => {
            sendTimerRef.current = null;
            bufferRef.current = '';
            displayBaseRef.current = '';
            setLocalTranscript('');
            playEarcon('send');
            const shouldKeep = isAwakeRef.current;
            void send({
              type: 'chat/submit',
              text: payload,
              source: 'voice',
              keepListening: shouldKeep,
              activePane: activePaneRef.current,
            }).finally(() => {
              if (micEngineActiveRef.current && !recognitionRef.current && !isFatalMicErrorRef.current) {
                startSpeechRecognition();
              }
            });
          }, liveState.settings.trailingPauseMs);
          return;
        }

        displayBaseRef.current = [nextDisplayBase, effectiveTrimmedFinal].filter(Boolean).join(' ');
        lastPatchRef.current = trimmedInterim || effectiveTrimmedFinal;
        pendingIdleResetRef.current = false;
        lastVoiceInputSigRef.current = trimmedInterim ? `i:${trimmedInterim}` : `f:${effectiveTrimmedFinal}`;
        scheduleIdleClear();

        // Upper bar shows only the current display segment while bufferRef keeps the full message.
        const combinedDisplay = [displayBaseRef.current, trimmedInterim].filter(Boolean).join(' ');
        syncTranscript('LISTENING', combinedDisplay);
      } else if (trimmedInterim) {
        let effectiveInterim = trimmedInterim;
        if (wokeFromInterimRef.current) {
          const stripped = stripWakePrefix(trimmedInterim, envConfig.wakePhrase);
          if (stripped.matched) {
            effectiveInterim = stripped.afterWake;
          }
        }
        if (!effectiveInterim) return;

        const nextDisplayBase = resolveDisplayBaseAfterIdle(
          {
            buffer: bufferRef.current,
            displayBase: displayBaseRef.current,
            lastPatch: lastPatchRef.current,
            pendingDisplayReset: pendingIdleResetRef.current,
          },
          effectiveInterim,
          envConfig.sendPhrase,
        );
        // Check instant commands & sleep phrase immediately on interim speech
        const interimTransition = evaluateVoiceChunk({
          state: 'LISTENING',
          buffer: bufferRef.current,
          chunk: effectiveInterim,
          config: envConfig,
          keepListening: false,
        });

        if (interimTransition.event === 'cancel') {
          clearIdleTimer();
          if (sendTimerRef.current !== null) {
            window.clearTimeout(sendTimerRef.current);
            sendTimerRef.current = null;
          }
          bufferRef.current = '';
          displayBaseRef.current = '';
          lastPatchRef.current = '';
          pendingIdleResetRef.current = false;
          lastVoiceInputSigRef.current = '';
          wokeFromInterimRef.current = false;
          playEarcon('cancel');
          syncTranscript('IDLE', '');
          return;
        }

        if (interimTransition.event === 'set_lang' && interimTransition.speechLang) {
          if (shouldRunInstantCmd(`lang:${interimTransition.speechLang}`)) {
            applyLangSwitch(interimTransition.speechLang);
          }
          return;
        }

        if (interimTransition.event === 'focus_pane' && interimTransition.focusTarget) {
          const target = interimTransition.focusTarget;
          if (shouldRunInstantCmd(`focus:${target}`)) {
            setScrollTarget(target);
            setMobileTab(target);
            const label = target === 'chat' ? 'left panel' : target === 'slot-1' ? 'middle panel' : 'right panel';
            syncTranscript('LISTENING', [nextDisplayBase, `[${label}]`].filter(Boolean).join(' '));
          }
          return;
        }

        if (interimTransition.event === 'scroll' && interimTransition.scrollDirection) {
          const target = interimTransition.scrollTarget || 'active';
          if (shouldRunInstantCmd(`scroll:${target}:${interimTransition.scrollDirection}`)) {
            const feedback = scrollPane(target, interimTransition.scrollDirection);
            syncTranscript('LISTENING', [nextDisplayBase, feedback].filter(Boolean).join(' '));
          }
          return;
        }

        if (interimTransition.event === 'browser_nav' && interimTransition.browserNav) {
          const nav = interimTransition.browserNav;
          if (shouldRunInstantCmd(`browser_nav:${nav}`)) {
            clearIdleTimer();
            const feedback = runBrowserNav(nav);
            syncTranscript('LISTENING', feedback);
          }
          return;
        }

        const interimSig = `i:${effectiveInterim}`;
        if (interimSig !== lastVoiceInputSigRef.current) {
          displayBaseRef.current = nextDisplayBase;
          lastPatchRef.current = effectiveInterim;
          pendingIdleResetRef.current = false;
          lastVoiceInputSigRef.current = interimSig;
          scheduleIdleClear();
        }

        syncTranscript('LISTENING', [displayBaseRef.current, effectiveInterim].filter(Boolean).join(' '));
      }
    };

    rec.onerror = (ev) => {
      if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
        isFatalMicErrorRef.current = true;
        micEngineActiveRef.current = false;
        stopSpeechRecognition();
        bufferRef.current = '';
        displayBaseRef.current = '';
        lastPatchRef.current = '';
        pendingIdleResetRef.current = false;
        lastVoiceInputSigRef.current = '';
        wokeFromInterimRef.current = false;
        syncTranscript('IDLE', '');
      }
      // Transient errors (no-speech, aborted, network) are ignored so onend restarts seamlessly
    };

    rec.onend = () => {
      recognitionRef.current = null;
      if (micEngineActiveRef.current && !isFatalMicErrorRef.current) {
        if (restartTimerRef.current !== null) {
          window.clearTimeout(restartTimerRef.current);
        }
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null;
          startSpeechRecognition();
        }, 150);
      }
    };

    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      if (micEngineActiveRef.current && !isFatalMicErrorRef.current) {
        if (restartTimerRef.current !== null) {
          window.clearTimeout(restartTimerRef.current);
        }
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null;
          startSpeechRecognition();
        }, 400);
      }
    }
  }, [openBrowserItem, runBrowserNav, scrollPane, selectBrowserLink, send, shouldRunInstantCmd, stopSpeechRecognition, syncTranscript]);

  const handleToggleSttLang = useCallback(() => {
    const nextLang: 'en-US' | 'fa-IR' = sttLangRef.current === 'fa-IR' ? 'en-US' : 'fa-IR';
    sttLangRef.current = nextLang;
    setSttLang(nextLang);
    playEarcon(nextLang === 'fa-IR' ? 'listen' : 'cancel');
    if (micEngineActiveRef.current) {
      stopSpeechRecognition();
      startSpeechRecognition();
      if (isAwakeRef.current) {
        const msg = nextLang === 'fa-IR' ? '[Persian STT ON (fa-IR)]' : '[English STT ON (en-US)]';
        syncTranscript('LISTENING', [displayBaseRef.current, msg].filter(Boolean).join(' '));
      }
    }
  }, [startSpeechRecognition, stopSpeechRecognition, syncTranscript]);

  const handleToggleAwake = useCallback(() => {
    // Ensure background speech engine is running if a prior auto-start was blocked
    micEngineActiveRef.current = true;
    isFatalMicErrorRef.current = false;
    if (!recognitionRef.current) {
      startSpeechRecognition();
    }

    if (isAwakeRef.current) {
      if (sendTimerRef.current !== null) {
        window.clearTimeout(sendTimerRef.current);
        sendTimerRef.current = null;
      }
      if (idleClearTimerRef.current !== null) {
        window.clearTimeout(idleClearTimerRef.current);
        idleClearTimerRef.current = null;
      }
      bufferRef.current = '';
      displayBaseRef.current = '';
      lastPatchRef.current = '';
      pendingIdleResetRef.current = false;
      lastVoiceInputSigRef.current = '';
      wokeFromInterimRef.current = false;
      playEarcon('cancel');
      syncTranscript('IDLE', '');
      return;
    }

    playEarcon('listen');
    bufferRef.current = '';
    displayBaseRef.current = '';
    lastPatchRef.current = '';
    pendingIdleResetRef.current = false;
    lastVoiceInputSigRef.current = '';
    wokeFromInterimRef.current = false;
    syncTranscript('LISTENING', '');
  }, [startSpeechRecognition, syncTranscript]);

  // Always run speech recognition in the background as soon as the app opens (starts asleep / gray).
  useEffect(() => {
    micEngineActiveRef.current = true;
    isFatalMicErrorRef.current = false;
    startSpeechRecognition();

    // Fallback: retry on first user interaction in case browser autoplay/mic policy delayed startup.
    const onFirstGesture = () => {
      if (micEngineActiveRef.current && !isFatalMicErrorRef.current && !recognitionRef.current) {
        startSpeechRecognition();
      }
    };
    window.addEventListener('pointerdown', onFirstGesture, { once: true });
    window.addEventListener('keydown', onFirstGesture, { once: true });

    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
      micEngineActiveRef.current = false;
      stopSpeechRecognition();
      stopSpeaking();
    };
  }, [startSpeechRecognition, stopSpeechRecognition]);

  // Global Ctrl+Space hotkey fallback to toggle awake/asleep
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'Space') {
        e.preventDefault();
        handleToggleAwake();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleAwake]);

  if (!state) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-muted)] text-xs font-mono">
        Connecting to BenchOS Action Bus…
      </div>
    );
  }

  const slot1 = state.slots[0];
  const slot2 = state.slots[1];

  return (
    <div className="h-full w-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden">
      <TopBar
        state={state}
        connected={connected}
        onToggleAwake={handleToggleAwake}
        isAwake={isAwake}
        liveTranscript={localTranscript}
        sttLang={sttLang}
        onToggleSttLang={handleToggleSttLang}
        onToggleOutputMode={() => {
          const next = state.outputMode === 'SILENT' ? 'SPEAK' : 'SILENT';
          if (next === 'SILENT') stopSpeaking();
          void send({ type: 'output/set_mode', mode: next });
        }}
        onUndo={() => void send({ type: 'undo/revert_last' })}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Mobile / Narrow Tab Bar (< lg) */}
      <nav
        aria-label="Workspace pane switcher"
        className="flex lg:hidden h-9 shrink-0 bg-[var(--bg-header)] border-b border-[var(--border-subtle)] px-2 items-center gap-1"
      >
        <button
          type="button"
          onClick={() => setMobileTab('chat')}
          className={`flex-1 h-7 rounded text-[11px] font-medium flex items-center justify-center gap-1.5 ${
            mobileTab === 'chat' ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>Chat</span>
        </button>
        {slot1 && (
          <button
            type="button"
            onClick={() => setMobileTab('slot-1')}
            className={`flex-1 h-7 rounded text-[11px] font-medium flex items-center justify-center gap-1.5 ${
              mobileTab === 'slot-1' ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
          >
            {slot1.moduleType === 'browser' ? <Globe className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
            <span>{slot1.label}</span>
          </button>
        )}
        {slot2 && (
          <button
            type="button"
            onClick={() => setMobileTab('slot-2')}
            className={`flex-1 h-7 rounded text-[11px] font-medium flex items-center justify-center gap-1.5 ${
              mobileTab === 'slot-2' ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
          >
            {slot2.moduleType === 'browser' ? <Globe className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
            <span>{slot2.label}</span>
          </button>
        )}
      </nav>

      {/* Main 3-Pane Desktop Grid (Left Chat Pinned + Middle slot-1 + Right slot-2) */}
      <main className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(320px,34%)_minmax(280px,33%)_minmax(280px,33%)] overflow-hidden">
        <div
          className={`${mobileTab === 'chat' ? 'flex' : 'hidden'} lg:flex flex-col min-h-0 min-w-0 border-t-2 transition-colors ${
            activeScrollPane === 'chat' ? 'border-t-[var(--accent-teal)]' : 'border-t-transparent'
          }`}
          data-scroll-active={activeScrollPane === 'chat' ? 'true' : 'false'}
          onPointerDown={() => setScrollTarget('chat')}
          onWheel={() => setScrollTarget('chat')}
          onFocus={() => setScrollTarget('chat')}
        >
          <ChatPane
            state={state}
            onSubmitMessage={async (text, offTheRecord) => {
              await send({
                type: 'chat/submit',
                text,
                offTheRecord,
                source: 'typed',
                keepListening: isAwakeRef.current,
                activePane: activePaneRef.current,
              });
            }}
            onApproveDraft={(draftId) => void send({ type: 'draft/approve', draftId })}
            onCancelDraft={(draftId) => void send({ type: 'draft/cancel', draftId })}
          />
        </div>

        {slot1 && (
          <div
            className={`${mobileTab === 'slot-1' ? 'flex' : 'hidden'} lg:flex flex-col min-h-0 min-w-0 border-t-2 transition-colors ${
              activeScrollPane === 'slot-1' ? 'border-t-[var(--accent-teal)]' : 'border-t-transparent'
            }`}
            data-scroll-active={activeScrollPane === 'slot-1' ? 'true' : 'false'}
            onPointerDown={() => setScrollTarget('slot-1')}
            onWheel={() => setScrollTarget('slot-1')}
            onFocus={() => setScrollTarget('slot-1')}
          >
            <FlexiblePane
              slot={slot1}
              notepads={state.notepads}
              isScrollTarget={activeScrollPane === 'slot-1'}
              onSwap={(slotId, moduleType, resourceId) => {
                setScrollTarget('slot-1');
                void send({ type: 'slot/swap', slotId, moduleType, resourceId });
              }}
              onCreateNotepad={(name, assignSlotId) => {
                setScrollTarget('slot-1');
                void send({ type: 'notepad/create', name, assignSlotId });
              }}
              onPopOut={(slotId) => void send({ type: 'slot/pop_out', slotId })}
              onSaveNote={(notepadId, content) => {
                setScrollTarget('slot-1');
                void send({ type: 'notepad/save', notepadId, content, recordUndo: false });
              }}
              onBrowserNavigate={(slotId, urlOrQuery) => {
                setScrollTarget('slot-1');
                void send({ type: 'browser/navigate', slotId, urlOrQuery });
              }}
              onBrowserBack={(slotId) => {
                setScrollTarget('slot-1');
                void send({ type: 'browser/back', slotId });
              }}
              onBrowserForward={(slotId) => {
                setScrollTarget('slot-1');
                void send({ type: 'browser/forward', slotId });
              }}
              onBrowserReload={(slotId) => {
                setScrollTarget('slot-1');
                void send({ type: 'browser/reload', slotId });
              }}
              onBrowserSetResults={(slotId, query, results) => {
                void send({ type: 'browser/set_results', slotId, query, results });
              }}
            />
          </div>
        )}

        {slot2 && (
          <div
            className={`${mobileTab === 'slot-2' ? 'flex' : 'hidden'} lg:flex flex-col min-h-0 min-w-0 border-t-2 transition-colors ${
              activeScrollPane === 'slot-2' ? 'border-t-[var(--accent-teal)]' : 'border-t-transparent'
            }`}
            data-scroll-active={activeScrollPane === 'slot-2' ? 'true' : 'false'}
            onPointerDown={() => setScrollTarget('slot-2')}
            onWheel={() => setScrollTarget('slot-2')}
            onFocus={() => setScrollTarget('slot-2')}
          >
            <FlexiblePane
              slot={slot2}
              notepads={state.notepads}
              isScrollTarget={activeScrollPane === 'slot-2'}
              onSwap={(slotId, moduleType, resourceId) => {
                setScrollTarget('slot-2');
                void send({ type: 'slot/swap', slotId, moduleType, resourceId });
              }}
              onCreateNotepad={(name, assignSlotId) => {
                setScrollTarget('slot-2');
                void send({ type: 'notepad/create', name, assignSlotId });
              }}
              onPopOut={(slotId) => void send({ type: 'slot/pop_out', slotId })}
              onSaveNote={(notepadId, content) => {
                setScrollTarget('slot-2');
                void send({ type: 'notepad/save', notepadId, content, recordUndo: false });
              }}
              onBrowserNavigate={(slotId, urlOrQuery) => {
                setScrollTarget('slot-2');
                void send({ type: 'browser/navigate', slotId, urlOrQuery });
              }}
              onBrowserBack={(slotId) => {
                setScrollTarget('slot-2');
                void send({ type: 'browser/back', slotId });
              }}
              onBrowserForward={(slotId) => {
                setScrollTarget('slot-2');
                void send({ type: 'browser/forward', slotId });
              }}
              onBrowserReload={(slotId) => {
                setScrollTarget('slot-2');
                void send({ type: 'browser/reload', slotId });
              }}
              onBrowserSetResults={(slotId, query, results) => {
                void send({ type: 'browser/set_results', slotId, query, results });
              }}
            />
          </div>
        )}
      </main>

      {settingsOpen && (
        <SettingsModal
          state={state}
          onClose={() => setSettingsOpen(false)}
          onSave={(patch: Partial<WorkspaceSettings>) => void send({ type: 'settings/update', patch })}
        />
      )}
    </div>
  );
}
