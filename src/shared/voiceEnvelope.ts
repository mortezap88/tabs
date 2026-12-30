import type { MicState } from './types';

export interface VoiceEnvelopeConfig {
  wakePhrase: string;
  cancelPhrase: string;
  sendPhrase: string;
  trailingPauseMs: number;
}

export interface VoiceEnvelopeInput {
  state: MicState;
  buffer: string;
  chunk: string;
  config: VoiceEnvelopeConfig;
  /** When true (always-listening button is ON), cancel clears the buffer but stays in LISTENING. */
  keepListening?: boolean;
}

export interface VoiceEnvelopeTransition {
  nextState: MicState;
  nextBuffer: string;
  event:
    | 'none'
    | 'wake'
    | 'append'
    | 'cancel'
    | 'arm_send'
    | 'scroll'
    | 'set_lang'
    | 'focus_pane'
    | 'open_result'
    | 'select_link'
    | 'browser_nav';
  payloadToSubmit?: string;
  scrollDirection?: 'down' | 'up';
  scrollTarget?: 'active' | 'chat' | 'slot-1' | 'slot-2';
  focusTarget?: 'chat' | 'slot-1' | 'slot-2';
  resultIndex?: number;
  linkQuery?: string;
  browserNav?: 'back' | 'forward' | 'reload' | 'reader' | 'bookmarks';
  speechLang?: 'en-US' | 'fa-IR';
  earcon: 'none' | 'listen' | 'cancel' | 'send';
}

export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/\u200c/g, ' ')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function includesPhrase(normText: string, phrases: string[]): boolean {
  const padded = ` ${normText} `;
  return phrases.some((p) => {
    const np = normalizeSpeech(p);
    return np.length > 0 && padded.includes(` ${np} `);
  });
}

function detectScrollTarget(normText: string): 'active' | 'chat' | 'slot-1' | 'slot-2' {
  if (includesPhrase(normText, ['chat', 'left', 'چت', 'چپ'])) return 'chat';
  if (includesPhrase(normText, ['middle', 'center', 'centre', 'note', 'notepad', 'slot 1', 'slot one', 'وسط', 'یادداشت', 'نوت'])) {
    return 'slot-1';
  }
  if (includesPhrase(normText, ['right', 'browser', 'web', 'slot 2', 'slot two', 'راست', 'مرورگر'])) {
    return 'slot-2';
  }
  return 'active';
}

const ACTIVATE_PERSIAN_PHRASES = [
  'activate persian',
  'enable persian',
  'turn on persian',
  'activate farsi',
  'enable farsi',
  'turn on farsi',
  'persian mode on',
];

const DEACTIVATE_PERSIAN_PHRASES = [
  'deactivate persian',
  'disable persian',
  'turn off persian',
  'deactivate farsi',
  'disable farsi',
  'turn off farsi',
  'persian mode off',
  'english mode',
  // Common fa-IR STT phonetic transcriptions of "deactivate Persian"
  'دی اکتیویت پرشین',
  'دیاکتیویت پرشین',
  'دی اکتیو پرشین',
  'دی اکتیویت فارسی',
  'دیسیبل پرشین',
  // Natural Persian commands
  'فارسی را غیرفعال کن',
  'فارسی غیرفعال',
  'غیرفعال کردن فارسی',
  'فارسی خاموش',
  'حالت انگلیسی',
  'برگرد به انگلیسی',
];

const SCROLL_DOWN_PHRASES = [
  'scroll down',
  'اسکرول پایین',
  'اسکرول دان',
  'اسکرول دون',
  'برو پایین',
  'بیا پایین',
];

const SCROLL_UP_PHRASES = [
  'scroll up',
  'اسکرول بالا',
  'اسکرول آپ',
  'اسکرول اپ',
  'برو بالا',
  'بیا بالا',
];

const FOCUS_LEFT_PHRASES = [
  'left panel',
  'left pane',
  'left one',
  'switch to left',
  'go to left',
  'focus left',
  'select left',
  'chat panel',
  'chat pane',
  'switch to chat',
  'go to chat',
  'focus chat',
  'select chat',
  'پنل چپ',
  'بخش چپ',
  'ستون چپ',
  'صفحه چپ',
  'پنل چت',
  'برو چت',
  'برو به چت',
];

const FOCUS_MIDDLE_PHRASES = [
  'middle panel',
  'middle pane',
  'middle one',
  'center panel',
  'center pane',
  'center one',
  'switch to middle',
  'go to middle',
  'focus middle',
  'select middle',
  'switch to center',
  'go to center',
  'focus center',
  'select center',
  'note panel',
  'notepad panel',
  'note pane',
  'notepad pane',
  'switch to note',
  'switch to notepad',
  'go to note',
  'go to notepad',
  'focus note',
  'focus notepad',
  'پنل وسط',
  'بخش وسط',
  'ستون وسط',
  'صفحه وسط',
  'پنل یادداشت',
  'پنل نوت',
];

const FOCUS_RIGHT_PHRASES = [
  'right panel',
  'right pane',
  'right one',
  'switch to right',
  'go to right',
  'focus right',
  'select right',
  'browser panel',
  'browser pane',
  'web panel',
  'web pane',
  'switch to browser',
  'go to browser',
  'focus browser',
  'select browser',
  'switch to web',
  'go to web',
  'focus web',
  'پنل راست',
  'بخش راست',
  'ستون راست',
  'صفحه راست',
  'پنل مرورگر',
  'برو به مرورگر',
];

const BROWSER_NAV_COMMANDS: Array<{ nav: 'back' | 'forward' | 'reload' | 'reader' | 'bookmarks'; phrases: string[] }> = [
  { nav: 'back', phrases: ['go back', 'previous page', 'back to results', 'browser back', 'برگرد عقب', 'صفحه قبل', 'برو عقب'] },
  { nav: 'forward', phrases: ['go forward', 'next page', 'browser forward', 'صفحه بعد', 'برو جلو'] },
  { nav: 'reload', phrases: ['reload page', 'refresh page', 'reload browser', 'refresh browser', 'رفرش کن', 'بازخوانی صفحه'] },
  { nav: 'reader', phrases: ['reader view', 'open reader', 'read this page', 'extract page', 'extract text', 'حالت مطالعه', 'متن صفحه'] },
  { nav: 'bookmarks', phrases: ['open bookmarks', 'show bookmarks', 'browser home', 'نشانک ها', 'بوکمارک ها'] },
];

const ORDINAL_MAP: Record<string, number> = {
  first: 1,
  '1st': 1,
  one: 1,
  '1': 1,
  second: 2,
  '2nd': 2,
  two: 2,
  '2': 2,
  third: 3,
  '3rd': 3,
  three: 3,
  '3': 3,
  fourth: 4,
  '4th': 4,
  four: 4,
  '4': 4,
  fifth: 5,
  '5th': 5,
  five: 5,
  '5': 5,
  sixth: 6,
  '6th': 6,
  six: 6,
  '6': 6,
  seventh: 7,
  '7th': 7,
  seven: 7,
  '7': 7,
  eighth: 8,
  '8th': 8,
  eight: 8,
  '8': 8,
  ninth: 9,
  '9th': 9,
  nine: 9,
  '9': 9,
  tenth: 10,
  '10th': 10,
  ten: 10,
  '10': 10,
  // Persian ordinals / digits
  اول: 1,
  اولی: 1,
  اولین: 1,
  یک: 1,
  یکم: 1,
  دوم: 2,
  دومی: 2,
  دومین: 2,
  دو: 2,
  سوم: 3,
  سومی: 3,
  سومین: 3,
  سه: 3,
  چهارم: 4,
  چهارمی: 4,
  چهارمین: 4,
  چهار: 4,
  پنجم: 5,
  پنجمی: 5,
  پنجمین: 5,
  پنج: 5,
  ششم: 6,
  هفتم: 7,
  هشتم: 8,
  نهم: 9,
  دهم: 10,
};

const EN_ITEM_NOUNS = '(?:website|web site|site|link|result|search result|one|page|article|bookmark|item)';
const EN_ORDINAL_KEYS = 'first|1st|one|1|second|2nd|two|2|third|3rd|three|3|fourth|4th|four|4|fifth|5th|five|5|sixth|6th|six|6|seventh|7th|seven|7|eighth|8th|eight|8|ninth|9th|nine|9|tenth|10th|ten|10';
const FA_ITEM_NOUNS = '(?:سایت|وبسایت|لینک|نتیجه|صفحه|مورد|مقاله|بوکمارک)';
const FA_ORDINAL_KEYS = 'اولین|اولی|اول|یکم|یک|دومین|دومی|دوم|دو|سومین|سومی|سوم|سه|چهارمین|چهارمی|چهارم|چهار|پنجمین|پنجمی|پنجم|پنج|ششم|هفتم|هشتم|نهم|دهم';

const EN_ACTION_ORDINAL_RE = new RegExp(
  `^(?:please\\s+|hey\\s+|can you\\s+|could you\\s+)?(?:open|click|click on|go to|visit|select|show|load|check|pull up)\\s+(?:the\\s+)?(?:(?:result|link|number|no|num)\\s+)?(${EN_ORDINAL_KEYS})(?:\\s+${EN_ITEM_NOUNS})?$`,
  'i',
);
const EN_ACTION_NOUN_NUMBER_RE = new RegExp(
  `^(?:please\\s+|hey\\s+|can you\\s+|could you\\s+)?(?:open|click|click on|go to|visit|select|show|load)\\s+(?:the\\s+)?${EN_ITEM_NOUNS}\\s+(?:number\\s+)?(${EN_ORDINAL_KEYS})$`,
  'i',
);
const EN_SHORT_ORDINAL_RE = new RegExp(
  `^(?:please\\s+)?(?:the\\s+)?(${EN_ORDINAL_KEYS})\\s+${EN_ITEM_NOUNS}$`,
  'i',
);
const EN_SHORT_NOUN_NUMBER_RE = new RegExp(
  `^(?:please\\s+)?(?:the\\s+)?(?:result|link|website|site|bookmark|number)\\s+(${EN_ORDINAL_KEYS})$`,
  'i',
);
const FA_RESULT_RE = new RegExp(
  `^(?:لطفا\\s+|لطفاً\\s+)?(?:باز کن\\s+|برو به\\s+|بزن روی\\s+)?(?:(${FA_ORDINAL_KEYS})\\s+${FA_ITEM_NOUNS}|${FA_ITEM_NOUNS}\\s+(${FA_ORDINAL_KEYS}))(?:\\s+را\\s+باز\\s+کن|\\s+باز\\s+کن|\\s+رو\\s+باز\\s+کن)?$`,
);

function detectOpenResultIndex(normText: string, sendPhraseNorm: string): number | null {
  // Strip common STT trailing submit words ("send", "sent", "please", "for me")
  const sendVariants = new Set(['send', 'sent', 'please', 'for me', 'now']);
  if (sendPhraseNorm) sendVariants.add(sendPhraseNorm);
  const stripTrailing = (value: string): string => {
    let cur = value.trim();
    for (let i = 0; i < 3; i++) {
      let changed = false;
      for (const v of sendVariants) {
        const re = new RegExp(`(?:^|\\s)${escapeRegExp(v)}$`);
        if (re.test(cur)) {
          cur = cur.replace(re, '').trim();
          changed = true;
        }
      }
      if (!changed) break;
    }
    return cur;
  };

  const cleaned = stripTrailing(normText);
  if (!cleaned) return null;

  for (const re of [EN_ACTION_ORDINAL_RE, EN_ACTION_NOUN_NUMBER_RE, EN_SHORT_ORDINAL_RE, EN_SHORT_NOUN_NUMBER_RE]) {
    const m = cleaned.match(re);
    if (m && m[1]) {
      const idx = ORDINAL_MAP[m[1].toLowerCase()];
      if (idx) return idx;
    }
  }

  const faMatch = cleaned.match(FA_RESULT_RE);
  if (faMatch) {
    const key = faMatch[1] || faMatch[2];
    const idx = key ? ORDINAL_MAP[key] : undefined;
    if (idx) return idx;
  }

  return null;
}

const EN_SELECT_LINK_RE =
  /^(?:please\s+|hey\s+|can you\s+|could you\s+)?(?:select on|select|click on|click|tap on|tap|choose|hit|press on|press)\s+(?:the\s+)?(.+)$/i;
const FA_SELECT_LINK_PREFIX_RE =
  /^(?:لطفا\s+|لطفاً\s+)?(?:کلیک کن روی|کلیک روی|بزن روی|انتخاب کن)\s+(.+)$/;
const FA_SELECT_LINK_SUFFIX_RE =
  /^(?:لطفا\s+|لطفاً\s+)?(.+?)\s+(?:را انتخاب کن|رو انتخاب کن|انتخاب کن|را بزن|رو بزن|را کلیک کن)$/;

const IGNORED_SELECT_LABELS = new Set([
  'it',
  'that',
  'this',
  'all',
  'one',
  'something',
  'anything',
  'none',
  'nothing',
  'text',
  'mode',
  'panel',
  'pane',
  'me',
  'on',
]);

function detectSelectLinkQuery(normText: string, sendPhraseNorm: string): string | null {
  const sendVariants = new Set(['send', 'sent', 'please', 'for me', 'now']);
  if (sendPhraseNorm) sendVariants.add(sendPhraseNorm);
  let cleaned = normText.trim();
  for (let i = 0; i < 3; i++) {
    let changed = false;
    for (const v of sendVariants) {
      const re = new RegExp(`(?:^|\\s)${escapeRegExp(v)}$`);
      if (re.test(cleaned)) {
        cleaned = cleaned.replace(re, '').trim();
        changed = true;
      }
    }
    if (!changed) break;
  }
  if (!cleaned) return null;

  let captured: string | null = null;
  const enMatch = cleaned.match(EN_SELECT_LINK_RE);
  if (enMatch && enMatch[1]) {
    captured = enMatch[1].trim();
  } else {
    const faPre = cleaned.match(FA_SELECT_LINK_PREFIX_RE);
    if (faPre && faPre[1]) {
      captured = faPre[1].trim();
    } else {
      const faSuf = cleaned.match(FA_SELECT_LINK_SUFFIX_RE);
      if (faSuf && faSuf[1]) {
        captured = faSuf[1].trim();
      }
    }
  }

  if (!captured) return null;
  // Strip trailing generic filler noun like "link"/"button"/"result" only if preceded by a real label
  captured = captured.replace(/\s+(?:link|button|option|result|website|site|page|item)$/i, '').trim();
  if (!captured || captured.length < 2 || captured.split(' ').length > 6) return null;
  if (IGNORED_SELECT_LABELS.has(captured)) return null;
  // Avoid intercepting "select search cake" or "select left/middle/right"
  if (/^(?:search|find|google|left|middle|right|center|chat|note|notepad|browser)\b/i.test(captured)) return null;

  return captured;
}

function detectBrowserNav(normText: string, sendPhraseNorm: string): 'back' | 'forward' | 'reload' | 'reader' | 'bookmarks' | null {
  let cleaned = normText;
  for (const tail of [sendPhraseNorm, 'send', 'sent', 'please'].filter(Boolean)) {
    cleaned = cleaned.replace(new RegExp(`(?:^|\\s)${escapeRegExp(tail)}$`), '').trim();
  }
  for (const entry of BROWSER_NAV_COMMANDS) {
    if (includesPhrase(cleaned, entry.phrases)) return entry.nav;
  }
  return null;
}

/**
 * Pure bilingual-safe 3-state voice envelope transition.
 * - IDLE: ignores all room chatter except the explicit wake phrase.
 * - LISTENING:
 *   - Envelope controls only execute immediately (no "send" required):
 *     - "activate persian" / "deactivate persian" (switches STT lang en-US <-> fa-IR)
 *     - cancelPhrase ("don't listen") discards buffer immediately (stays LISTENING if keepListening).
 *     - sendPhrase ("send") ONLY arms submit when it sits at the END of the utterance.
 *   - All tab, pane, browser, notepad, click, close, and scroll commands are kept as full
 *     sentences so the decision model understands the entire intent when submitted.
 */
export function evaluateVoiceChunk(input: VoiceEnvelopeInput): VoiceEnvelopeTransition {
  const { state, buffer, chunk, config, keepListening = false } = input;
  const rawChunk = chunk.trim();
  if (!rawChunk) {
    return { nextState: state, nextBuffer: buffer, event: 'none', earcon: 'none' };
  }

  const normChunk = normalizeSpeech(rawChunk);
  const wake = normalizeSpeech(config.wakePhrase || 'listen to me');
  const cancel = normalizeSpeech(config.cancelPhrase || "don't listen");
  const send = normalizeSpeech(config.sendPhrase || 'send');

  if (state === 'PROCESSING') {
    return { nextState: 'PROCESSING', nextBuffer: buffer, event: 'none', earcon: 'none' };
  }

  if (state === 'IDLE') {
    const wakeIdx = wake ? normChunk.indexOf(wake) : -1;
    if (wakeIdx === -1) {
      return { nextState: 'IDLE', nextBuffer: '', event: 'none', earcon: 'none' };
    }
    const wakePattern = new RegExp(`^.*?\\b${escapeRegExp(wake)}\\b[\\s,.:;!?-]*`, 'i');
    const afterWake = rawChunk.replace(wakePattern, '').trim();

    if (!afterWake) {
      return { nextState: 'LISTENING', nextBuffer: '', event: 'wake', earcon: 'listen' };
    }

    const inner = evaluateVoiceChunk({
      state: 'LISTENING',
      buffer: '',
      chunk: afterWake,
      config,
      keepListening,
    });
    return {
      ...inner,
      event: inner.event === 'append' ? 'wake' : inner.event,
      earcon: inner.earcon === 'none' ? 'listen' : inner.earcon,
    };
  }

  // state === 'LISTENING' — only STT language toggles & sleep/cancel phrase execute mid-sentence
  if (includesPhrase(normChunk, DEACTIVATE_PERSIAN_PHRASES)) {
    return {
      nextState: 'LISTENING',
      nextBuffer: buffer,
      event: 'set_lang',
      speechLang: 'en-US',
      earcon: 'cancel',
    };
  }
  if (includesPhrase(normChunk, ACTIVATE_PERSIAN_PHRASES)) {
    return {
      nextState: 'LISTENING',
      nextBuffer: buffer,
      event: 'set_lang',
      speechLang: 'fa-IR',
      earcon: 'listen',
    };
  }

  if (cancel && includesPhrase(normChunk, [cancel])) {
    return {
      nextState: keepListening ? 'LISTENING' : 'IDLE',
      nextBuffer: '',
      event: 'cancel',
      earcon: 'cancel',
    };
  }

  const combinedRaw = [buffer.trim(), rawChunk].filter(Boolean).join(' ').trim();
  const combinedNorm = normalizeSpeech(combinedRaw);

  if (send) {
    const trailingSendRegex = new RegExp(`(?:^|\\s)${escapeRegExp(send)}$`, 'i');
    if (trailingSendRegex.test(combinedNorm)) {
      const stripPattern = new RegExp(`[\\s,.:;!?-]*\\b${escapeRegExp(send)}\\b[\\s,.:;!?-]*$`, 'i');
      const cleanedPayload = combinedRaw.replace(stripPattern, '').trim();
      return {
        nextState: 'LISTENING',
        nextBuffer: cleanedPayload,
        event: 'arm_send',
        payloadToSubmit: cleanedPayload,
        earcon: 'none',
      };
    }
  }

  return {
    nextState: 'LISTENING',
    nextBuffer: combinedRaw,
    event: 'append',
    earcon: 'none',
  };
}

/**
 * Strips the wake phrase only if present at start, useful for quick single-shot text commands.
 */
export function isExplicitCancelOnly(text: string, cancelPhrase = "don't listen"): boolean {
  const norm = normalizeSpeech(text);
  const c = normalizeSpeech(cancelPhrase);
  return Boolean(c) && norm === c;
}

export const VOICE_IDLE_CLEAR_MS = 1000;

export interface VoicePatchState {
  /** Full accumulated speech buffer submitted when the user says "send". Never cleared by idle pause. */
  buffer: string;
  /** Accumulated text currently shown in the upper transcript bar. Cleared after 1s idle pause. */
  displayBase: string;
  /** Most recent spoken patch kept visible in the upper bar after 1s of silence. */
  lastPatch: string;
  /** True right after the 1s idle reset, until the next new spoken phrase begins. */
  pendingDisplayReset: boolean;
}

export function isSendOnlyChunk(chunk: string, sendPhrase = 'send'): boolean {
  const normChunk = normalizeSpeech(chunk);
  const normSend = normalizeSpeech(sendPhrase);
  return Boolean(normSend) && normChunk === normSend;
}

/**
 * Resolves the display base for the upper transcript bar before showing the next chunk.
 * After a 1s idle pause, new speech starts fresh in the upper bar while the full send buffer
 * continues accumulating everything spoken until "send" or cancel.
 */
export function resolveDisplayBaseAfterIdle(
  state: VoicePatchState,
  incomingChunk: string,
  sendPhrase = 'send',
): string {
  if (state.pendingDisplayReset && !isSendOnlyChunk(incomingChunk, sendPhrase)) {
    return '';
  }
  return state.displayBase;
}

/**
 * After 1s of no new word input, clears older text from the upper display bar and shows
 * only the most recent patch — while preserving the full accumulated send buffer intact.
 */
export function applyIdlePatchReset(state: VoicePatchState): {
  nextState: VoicePatchState;
  displayText: string;
} {
  const lastPatch = state.lastPatch.trim();
  return {
    nextState: {
      buffer: state.buffer,
      displayBase: '',
      lastPatch,
      pendingDisplayReset: Boolean(lastPatch),
    },
    displayText: lastPatch,
  };
}


