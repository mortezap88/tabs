import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_IDLE_CLEAR_MS,
  applyIdlePatchReset,
  evaluateVoiceChunk,
  isSendOnlyChunk,
  resolveDisplayBaseAfterIdle,
} from './voiceEnvelope';
import { applySafeNotepadEdit, normalizeBrowserInput, slugifyNoteName } from './patcher';

const config = {
  wakePhrase: 'listen to me',
  cancelPhrase: "don't listen",
  sendPhrase: 'send',
  trailingPauseMs: 600,
};

test('IDLE ignores ambient chatter and Persian speech', () => {
  const r1 = evaluateVoiceChunk({ state: 'IDLE', buffer: '', chunk: 'salam khobi save file cancel', config });
  assert.equal(r1.nextState, 'IDLE');
  assert.equal(r1.event, 'none');

  const r2 = evaluateVoiceChunk({ state: 'IDLE', buffer: '', chunk: 'tell him to send the phone', config });
  assert.equal(r2.nextState, 'IDLE');
  assert.equal(r2.event, 'none');
});

test('IDLE wakes on "listen to me" and captures trailing text', () => {
  const wakeOnly = evaluateVoiceChunk({ state: 'IDLE', buffer: '', chunk: 'hey listen to me', config });
  assert.equal(wakeOnly.nextState, 'LISTENING');
  assert.equal(wakeOnly.event, 'wake');
  assert.equal(wakeOnly.earcon, 'listen');
  assert.equal(wakeOnly.nextBuffer, '');

  const wakeWithText = evaluateVoiceChunk({
    state: 'IDLE',
    buffer: '',
    chunk: 'listen to me check PP_VDD_MAIN short on iPhone 13',
    config,
  });
  assert.equal(wakeWithText.nextState, 'LISTENING');
  assert.equal(wakeWithText.nextBuffer, 'check PP_VDD_MAIN short on iPhone 13');
});

test('LISTENING ignores mid-sentence "send" and only arms on trailing "send"', () => {
  const mid = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: '',
    chunk: 'tell him to send the phone tomorrow',
    config,
  });
  assert.equal(mid.event, 'append');
  assert.equal(mid.nextState, 'LISTENING');
  assert.equal(mid.nextBuffer, 'tell him to send the phone tomorrow');

  const end = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: mid.nextBuffer,
    chunk: 'send.',
    config,
  });
  assert.equal(end.event, 'arm_send');
  assert.equal(end.payloadToSubmit, 'tell him to send the phone tomorrow');
});

test('LISTENING cancels entire buffer on "don\'t listen"', () => {
  const res = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: 'draft note about battery swap',
    chunk: "wait don't listen",
    config,
  });
  assert.equal(res.nextState, 'IDLE');
  assert.equal(res.nextBuffer, '');
  assert.equal(res.event, 'cancel');
  assert.equal(res.earcon, 'cancel');
});

test('LISTENING with keepListening stays LISTENING on send and cancel', () => {
  const sendRes = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: 'check PP_VDD_MAIN',
    chunk: 'send',
    config,
    keepListening: true,
  });
  assert.equal(sendRes.event, 'arm_send');
  assert.equal(sendRes.nextState, 'LISTENING');
  assert.equal(sendRes.payloadToSubmit, 'check PP_VDD_MAIN');

  const cancelRes = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: 'wrong draft text',
    chunk: "don't listen",
    config,
    keepListening: true,
  });
  assert.equal(cancelRes.event, 'cancel');
  assert.equal(cancelRes.nextState, 'LISTENING');
  assert.equal(cancelRes.nextBuffer, '');
});

test('LISTENING keeps scroll commands in the sentence buffer until send (sentence-based routing)', () => {
  const down = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: 'draft message',
    chunk: 'scroll down',
    config,
    keepListening: true,
  });
  assert.equal(down.event, 'append');
  assert.equal(down.nextBuffer, 'draft message scroll down');

  const upRight = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: '',
    chunk: 'scroll up browser',
    config,
    keepListening: true,
  });
  assert.equal(upRight.event, 'append');
  assert.equal(upRight.nextBuffer, 'scroll up browser');

  const faDown = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: '',
    chunk: 'اسکرول پایین',
    config,
    keepListening: true,
  });
  assert.equal(faDown.event, 'append');
  assert.equal(faDown.nextBuffer, 'اسکرول پایین');
});

test('LISTENING toggles Persian STT with activate/deactivate phrases including phonetic Persian', () => {
  const on = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: 'keep this',
    chunk: 'activate Persian',
    config,
    keepListening: true,
  });
  assert.equal(on.event, 'set_lang');
  assert.equal(on.speechLang, 'fa-IR');
  assert.equal(on.nextBuffer, 'keep this');

  const offEn = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: '',
    chunk: 'deactivate Persian',
    config,
    keepListening: true,
  });
  assert.equal(offEn.event, 'set_lang');
  assert.equal(offEn.speechLang, 'en-US');

  const offPhonetic = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: '',
    chunk: 'دی‌اکتیویت پرشین',
    config,
    keepListening: true,
  });
  assert.equal(offPhonetic.event, 'set_lang');
  assert.equal(offPhonetic.speechLang, 'en-US');

  const offFa = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: '',
    chunk: 'فارسی غیرفعال',
    config,
    keepListening: true,
  });
  assert.equal(offFa.event, 'set_lang');
  assert.equal(offFa.speechLang, 'en-US');
});

test('scrollContext infers active scroll pane from browser, notepad, and slot activity', async () => {
  const { inferPaneFromActivity, deriveInitialScrollPane } = await import('./scrollContext');
  const slots = [
    {
      id: 'slot-1',
      label: 'Middle',
      moduleType: 'notepad' as const,
      resourceId: 'note:iphone13',
      browser: { url: '', title: '', history: [], historyIndex: 0, extracted: null },
      poppedOut: false,
    },
    {
      id: 'slot-2',
      label: 'Right',
      moduleType: 'browser' as const,
      resourceId: 'browser:slot-2',
      browser: { url: 'https://duckduckgo.com/?q=cat', title: 'duckduckgo.com', history: [], historyIndex: 0, extracted: null },
      poppedOut: false,
    },
  ];

  assert.equal(
    inferPaneFromActivity(
      { id: '1', kind: 'browser', label: 'Navigated slot-2 → duckduckgo.com', timestamp: '' },
      slots,
    ),
    'slot-2',
  );
  assert.equal(
    inferPaneFromActivity(
      { id: '2', kind: 'note', label: '✎ note:iphone13 +2 lines', timestamp: '' },
      slots,
    ),
    'slot-1',
  );
  assert.equal(
    inferPaneFromActivity(
      { id: '3', kind: 'slot', label: 'Swapped middle → note:dog', timestamp: '' },
      slots,
    ),
    'slot-1',
  );
  assert.equal(
    inferPaneFromActivity(
      { id: '4', kind: 'memory', label: 'Mem: +1 repair', timestamp: '' },
      slots,
    ),
    null,
  );
  assert.equal(
    deriveInitialScrollPane(
      [
        { id: '4', kind: 'memory', label: 'Mem: +1 repair', timestamp: '' },
        { id: '1', kind: 'browser', label: 'Navigated slot-2 → duckduckgo.com', timestamp: '' },
      ],
      slots,
    ),
    'slot-2',
  );
  assert.equal(deriveInitialScrollPane([], slots), 'chat');
});

test('LISTENING does not hijack tab/panel/browser phrases mid-sentence before send', () => {
  const phrases = [
    'the left panel',
    'middle panel',
    'switch to right',
    'open example.com on the middle tab',
    'change this on the middle tab',
    'پنل چپ',
    'پنل راست',
    'scroll down left panel',
    'open the first website',
    'click result 2',
    'go back',
    'reader view',
    'select on Films',
    'click IMDb',
    'select left panel',
    'select search cake',
  ];
  for (const phrase of phrases) {
    const res = evaluateVoiceChunk({
      state: 'LISTENING',
      buffer: '',
      chunk: phrase,
      config,
      keepListening: true,
    });
    assert.equal(res.event, 'append', `Expected "${phrase}" to wait for send instead of hijacking mid-sentence`);
    assert.equal(res.nextBuffer, phrase);
  }
});

test('findBestMatchingLink matches visible links cleanly for decision-routed browser actions', async () => {
  const { findBestMatchingLink } = await import('./linkMatch');
  const results = [
    { title: 'Harry Potter - Wikipedia', url: 'https://en.wikipedia.org/wiki/Harry_Potter', snippet: 'Novels by J. K. Rowling' },
    { title: 'Harry Potter (film series) - Wikipedia', url: 'https://en.wikipedia.org/wiki/Harry_Potter_(film_series)', snippet: 'Eight fantasy films' },
    { title: 'Wizarding World Official', url: 'https://www.harrypotter.com/', snippet: 'Official home' },
  ];
  const matched = findBestMatchingLink(results, 'films');
  assert.ok(matched);
  assert.equal(matched.index, 1);
  assert.equal(matched.item.url, 'https://en.wikipedia.org/wiki/Harry_Potter_(film_series)');

  const matched2 = findBestMatchingLink(results, 'wizarding world');
  assert.ok(matched2);
  assert.equal(matched2.index, 2);

  const miss = findBestMatchingLink(results, 'refrigerator');
  assert.equal(miss, null);
});

test('applySafeNotepadEdit appends cleanly and calculates highlight range', () => {
  const result = applySafeNotepadEdit('Line 1\nLine 2', 'append', 'Line 3\nLine 4');
  assert.equal(result.content, 'Line 1\nLine 2\nLine 3\nLine 4');
  assert.equal(result.startLine, 3);
  assert.equal(result.endLine, 4);
  assert.equal(result.addedLines, 2);
});

test('applySafeNotepadEdit patches inside target markdown section', () => {
  const doc = '# Bench Log\n- Checked USB draw\n\n# Next Steps\n- Order Tristar';
  const result = applySafeNotepadEdit(doc, 'patch', '- Diode mode PP_VDD_MAIN = 0.34V', 'Bench Log');
  assert.equal(
    result.content,
    '# Bench Log\n- Checked USB draw\n- Diode mode PP_VDD_MAIN = 0.34V\n\n# Next Steps\n- Order Tristar',
  );
  assert.equal(result.startLine, 3);
  assert.equal(result.endLine, 3);
});

test('normalizeBrowserInput blocks unsafe schemes and normalizes bare domains', () => {
  assert.equal(normalizeBrowserInput('javascript:alert(1)').valid, false);
  assert.equal(normalizeBrowserInput('data:text/html,hi').valid, false);
  assert.equal(normalizeBrowserInput('repair.wiki').url, 'https://repair.wiki');
  assert.equal(normalizeBrowserInput('repair.wiki').valid, true);
  assert.match(normalizeBrowserInput('iphone 13 charging IC').url, /duckduckgo\.com/);
});

test('slugifyNoteName sanitizes note IDs consistently', () => {
  assert.equal(slugifyNoteName('note:iPhone 13 PM!'), 'iphone-13-pm');
});

test('applyIdlePatchReset shows only last patch in upper bar while preserving full send buffer', () => {
  assert.equal(VOICE_IDLE_CLEAR_MS, 1000);

  const settled = applyIdlePatchReset({
    buffer: 'piss test 1 2 3 terrible idea listen to my voice',
    displayBase: 'piss test 1 2 3 terrible idea listen to my voice',
    lastPatch: 'listen to my voice',
    pendingDisplayReset: false,
  });
  assert.equal(settled.displayText, 'listen to my voice');
  assert.equal(settled.nextState.buffer, 'piss test 1 2 3 terrible idea listen to my voice');
  assert.equal(settled.nextState.displayBase, '');
  assert.equal(settled.nextState.lastPatch, 'listen to my voice');
  assert.equal(settled.nextState.pendingDisplayReset, true);

  const empty = applyIdlePatchReset({ buffer: 'kept buffer', displayBase: '', lastPatch: '   ', pendingDisplayReset: false });
  assert.equal(empty.displayText, '');
  assert.equal(empty.nextState.buffer, 'kept buffer');
  assert.equal(empty.nextState.displayBase, '');
  assert.equal(empty.nextState.pendingDisplayReset, false);
});

test('resolveDisplayBaseAfterIdle resets only upper display on new speech and submits full buffer on send', () => {
  const afterIdle = {
    buffer: 'check PP_VDD_MAIN first listen to my voice',
    displayBase: '',
    lastPatch: 'listen to my voice',
    pendingDisplayReset: true,
  };

  assert.equal(isSendOnlyChunk('send.', 'send'), true);
  assert.equal(isSendOnlyChunk('hello send', 'send'), false);

  assert.equal(resolveDisplayBaseAfterIdle(afterIdle, 'send', 'send'), '');
  assert.equal(resolveDisplayBaseAfterIdle(afterIdle, 'check charging rail', 'send'), '');
  assert.equal(
    resolveDisplayBaseAfterIdle({ ...afterIdle, displayBase: 'listen to my voice', pendingDisplayReset: false }, 'more words', 'send'),
    'listen to my voice',
  );

  // Full accumulated buffer is still appended and submitted together when user says "send"
  const nextChunk = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: afterIdle.buffer,
    chunk: 'check charging rail',
    config,
    keepListening: true,
  });
  assert.equal(nextChunk.nextBuffer, 'check PP_VDD_MAIN first listen to my voice check charging rail');

  const sendRes = evaluateVoiceChunk({
    state: 'LISTENING',
    buffer: nextChunk.nextBuffer,
    chunk: 'send',
    config,
    keepListening: true,
  });
  assert.equal(sendRes.event, 'arm_send');
  assert.equal(sendRes.payloadToSubmit, 'check PP_VDD_MAIN first listen to my voice check charging rail');
});

test('resolvePrimaryTarget routes webpage box edits to browser, not notepad', async () => {
  const { resolvePrimaryTarget, findBestFillableElement, formatDomElementsForPrompt } = await import('./browserDom');
  const slots = [
    {
      id: 'slot-1',
      label: 'Middle',
      moduleType: 'notepad' as const,
      resourceId: 'note:iphone13',
      browser: { url: '', title: '', history: [], historyIndex: 0, extracted: null },
      poppedOut: false,
    },
    {
      id: 'slot-2',
      label: 'Right',
      moduleType: 'browser' as const,
      resourceId: 'browser:slot-2',
      browser: { url: 'https://google.com', title: 'google.com', history: [], historyIndex: 0, extracted: null },
      poppedOut: false,
    },
  ];
  const basePass1 = {
    primary_target: { choice: 'browser' as const, confidence: 0.91, probabilities: { browser: 0.91, notepad: 0.06, chat: 0.03 } },
    is_undo_or_cancel: { noul: 0.01, confidence: 0.99 },
    is_draft_approval: { noul: 0.01, confidence: 0.99 },
    is_off_the_record: { noul: 0.01, confidence: 0.99 },
    wants_slot_swap: { noul: 0.05, confidence: 0.95 },
    wants_notepad_write: { noul: 0.85, confidence: 0.85 }, // Simulates false-positive "write down cake"
    wants_browser_action: { noul: 0.88, confidence: 0.88 },
    wants_permission_toggle: { noul: 0.01, confidence: 0.99 },
    wants_link_change: { noul: 0.01, confidence: 0.99 },
    target_slot: { choice: 'slot-2', confidence: 0.8, probabilities: {} },
    existing_note_match: { choice: 'new_or_none', confidence: 0.8, probabilities: {} },
    needs_chat_reply: { noul: 0.1, confidence: 0.9 },
    primary_tag: { choice: 'general' as const, confidence: 0.9, probabilities: {} },
    needs_cross_domain: { noul: 0.01, confidence: 0.99 },
    use_notepad_content: { noul: 0.05, confidence: 0.95 },
    use_browser_content: { noul: 0.9, confidence: 0.9 },
    wants_brief_tts: { noul: 0.2, confidence: 0.8 },
  };

  assert.equal(resolvePrimaryTarget({ pass1: basePass1, actionCutoff: 0.65, confCutoff: 0.6, slots }), 'browser');
  assert.equal(
    resolvePrimaryTarget({
      pass1: { ...basePass1, primary_target: { choice: 'notepad', confidence: 0.92, probabilities: {} } },
      actionCutoff: 0.65,
      confCutoff: 0.6,
      slots,
    }),
    'notepad',
  );
  assert.equal(
    resolvePrimaryTarget({
      pass1: { ...basePass1, primary_target: { choice: 'chat', confidence: 0.95, probabilities: {} } },
      actionCutoff: 0.65,
      confCutoff: 0.6,
      slots,
    }),
    'chat',
  );

  const snapshot = {
    slotId: 'slot-2',
    url: 'https://google.com',
    title: 'Google',
    updatedAt: '',
    elements: [
      { id: 'e1', tag: 'a', label: 'Gmail', editable: false },
      { id: 'e2', tag: 'textarea', label: 'Vraag het Google', editable: true, isSearch: true },
      { id: 'e3', tag: 'button', label: 'Google Zoeken', editable: false },
    ],
  };
  assert.equal(findBestFillableElement(snapshot)?.id, 'e2');
  assert.match(formatDomElementsForPrompt(snapshot), /e2:textarea "Vraag het Google"/);
});

test('formatBrowserContextBlock grounds open webpages in any slot and stays honest when empty', async () => {
  const { formatBrowserContextBlock } = await import('./browserDom');

  const homeSlot = {
    id: 'slot-2',
    label: 'Right',
    moduleType: 'browser' as const,
    resourceId: 'browser:main',
    browser: { url: 'about:bench', title: 'Bench Home', history: [], historyIndex: 0, extracted: null },
    poppedOut: false,
  };
  assert.equal(formatBrowserContextBlock({ slot: homeSlot, snapshot: null, isFocused: false }), null);

  const middleWebSlot = {
    id: 'slot-1',
    label: 'Middle',
    moduleType: 'browser' as const,
    resourceId: 'browser:main',
    browser: { url: 'https://artificialanalysis.ai/', title: 'Artificial Analysis', history: [], historyIndex: 0, extracted: null },
    poppedOut: false,
  };
  const grounded = formatBrowserContextBlock({
    slot: middleWebSlot,
    snapshot: {
      slotId: 'slot-1',
      url: 'https://artificialanalysis.ai/',
      title: 'Artificial Analysis',
      elements: [{ id: 'e1', tag: 'button', label: 'Language Models', editable: false }],
      viewportText: 'Changelog\nNew language model evaluation · 30 Dec\nXing4.1-flash',
      pageText: 'Artificial Analysis\nChangelog\nXing4.1-flash\nKimi K3.2 Flash',
      updatedAt: '',
    },
    isFocused: true,
  });
  assert.ok(grounded);
  assert.match(grounded, /slot-1 \(Middle · ACTIVE FOCUS\)/);
  assert.match(grounded, /Xing4\.1-flash/);
  assert.match(grounded, /Currently Visible in Viewport/);

  const emptyRight = {
    ...middleWebSlot,
    id: 'slot-2',
    label: 'Right',
  };
  const fallback = formatBrowserContextBlock({ slot: emptyRight, snapshot: null, isFocused: false });
  assert.ok(fallback);
  assert.match(fallback, /Tell the user honestly you cannot see its contents/);
});

test('resolveTargetSlotId lets explicit slot-1/slot-2 beat live DOM snapshots and infers by module when unspecified', async () => {
  const { resolveTargetSlotId } = await import('./browserDom');

  const notepadMiddle = {
    id: 'slot-1',
    label: 'Middle',
    moduleType: 'notepad' as const,
    resourceId: 'note:textbook',
    browser: { url: 'about:bench', title: 'Bench Home', history: ['about:bench'], historyIndex: 0, extracted: null },
    poppedOut: false,
  };
  const browserRight = {
    id: 'slot-2',
    label: 'Right',
    moduleType: 'browser' as const,
    resourceId: 'browser:slot-2',
    browser: { url: 'https://google.com', title: 'google.com', history: ['https://google.com'], historyIndex: 0, extracted: null },
    poppedOut: false,
  };
  const browserMiddle = {
    id: 'slot-1',
    label: 'Middle',
    moduleType: 'browser' as const,
    resourceId: 'browser:slot-1',
    browser: { url: 'about:bench', title: 'Bench Home', history: ['about:bench'], historyIndex: 0, extracted: null },
    poppedOut: false,
  };
  const domSnapshots = {
    'slot-2': {
      slotId: 'slot-2',
      url: 'https://google.com',
      title: 'Google',
      elements: [{ id: 'e1', tag: 'textarea', label: 'Search', editable: true, isSearch: true }],
      updatedAt: '',
    },
  };

  // Explicit slot-1 ("open example.com on the middle tab") MUST beat slot-2 even when slot-2 is focused and has a live DOM snapshot
  assert.equal(
    resolveTargetSlotId({
      decisionSlot: 'slot-1',
      decisionSlotConfidence: 0.88,
      slots: [browserMiddle, browserRight],
      targetModule: 'browser',
      activePane: 'slot-2',
      domSnapshots,
    }),
    'slot-1',
  );

  // Explicit slot-1 ALSO returns slot-1 when slot-1 is currently a notepad (so compound swap+navigate targets slot-1)
  assert.equal(
    resolveTargetSlotId({
      decisionSlot: 'slot-1',
      decisionSlotConfidence: 0.85,
      slots: [notepadMiddle, browserRight],
      targetModule: 'browser',
      activePane: 'slot-2',
      domSnapshots,
    }),
    'slot-1',
  );

  // Unspecified ("edit my textbook") resolves to whichever slot has the matching open module
  assert.equal(
    resolveTargetSlotId({
      decisionSlot: 'unspecified',
      decisionSlotConfidence: 0.9,
      slots: [notepadMiddle, browserRight],
      targetModule: 'notepad',
      activePane: 'slot-2',
      domSnapshots,
    }),
    'slot-1',
  );
  assert.equal(
    resolveTargetSlotId({
      decisionSlot: 'unspecified',
      decisionSlotConfidence: 0.9,
      slots: [notepadMiddle, browserRight],
      targetModule: 'browser',
      activePane: 'slot-1',
      domSnapshots,
    }),
    'slot-2',
  );

  // When both slots are browsers and target is unspecified, activePane breaks the tie
  assert.equal(
    resolveTargetSlotId({
      decisionSlot: 'unspecified',
      decisionSlotConfidence: 0.8,
      slots: [browserMiddle, browserRight],
      targetModule: 'browser',
      activePane: 'slot-1',
      domSnapshots,
    }),
    'slot-1',
  );
});




