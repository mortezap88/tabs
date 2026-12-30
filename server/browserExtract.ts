import dns from 'node:dns/promises';
import net from 'node:net';
import type { BrowserExtractedPage, SearchResultItem } from '../src/shared/types.ts';

function isPrivateOrBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe80:')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, n: string) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function extractReadableFromHtml(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : 'Untitled Page';

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const cleaned = decodeHtmlEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');

  const capped = cleaned.slice(0, 6000);
  return { title, text: capped };
}

/**
 * Safely fetches an external http/https URL after blocking loopback/private/link-local hosts
 * and extracts capped readable plain text for Chat context injection.
 */
export async function extractBrowserPageText(rawUrl: string): Promise<BrowserExtractedPage> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL provided for extraction.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hostnames cannot be fetched.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('Private or loopback IP addresses are blocked.');
    }
  } else {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) {
      throw new Error('Could not resolve target hostname.');
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        throw new Error('Target host resolves to a restricted network address.');
      }
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'BenchOS-Reader/1.0',
        Accept: 'text/html, text/plain;q=0.9',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while fetching page.`);
    }

    const contentType = response.headers.get('content-type') || '';
    const rawBody = (await response.text()).slice(0, 250_000);

    if (contentType.includes('text/plain')) {
      return {
        title: parsed.hostname,
        url: response.url || parsed.toString(),
        text: rawBody.slice(0, 6000).trim(),
        extractedAt: new Date().toISOString(),
      };
    }

    const { title, text } = extractReadableFromHtml(rawBody);
    return {
      title,
      url: response.url || parsed.toString(),
      text: text || '(No readable body text found.)',
      extractedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Checks whether an external URL forbids iframe embedding via X-Frame-Options or CSP frame-ancestors.
 */
export async function checkUrlEmbeddable(rawUrl: string): Promise<{ embeddable: boolean; reason?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { embeddable: false, reason: 'Invalid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { embeddable: false, reason: 'Only http/https URLs allowed' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return { embeddable: false, reason: 'Restricted local host' };
  }

  // Known sites that block iframes unconditionally
  const blockedHosts = ['duckduckgo.com', 'google.com', 'www.google.com', 'youtube.com', 'www.youtube.com', 'reddit.com', 'www.reddit.com', 'ifixit.com', 'www.ifixit.com', 'repair.wiki'];
  if (blockedHosts.some((b) => host === b || host.endsWith(`.${b}`))) {
    return { embeddable: false, reason: `${host} blocks iframe embedding in web browsers.` };
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      return { embeddable: false, reason: 'Restricted IP address' };
    }
  } else {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length || records.some((r) => isPrivateOrBlockedIp(r.address))) {
        return { embeddable: false, reason: 'Restricted network address' };
      }
    } catch {
      return { embeddable: false, reason: 'Host lookup failed' };
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(parsed.toString(), {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'BenchOS-Reader/1.0' },
    });
    const xfo = (res.headers.get('x-frame-options') || '').toLowerCase();
    const csp = (res.headers.get('content-security-policy') || '').toLowerCase();
    if (xfo.includes('deny') || xfo.includes('sameorigin')) {
      return { embeddable: false, reason: `${host} sets X-Frame-Options: ${xfo}.` };
    }
    if (csp.includes('frame-ancestors')) {
      const faMatch = csp.match(/frame-ancestors\s+([^;]+)/);
      if (faMatch && !faMatch[1].includes('*')) {
        return { embeddable: false, reason: `${host} restricts embedding via CSP frame-ancestors.` };
      }
    }
    return { embeddable: true };
  } catch {
    return { embeddable: false, reason: `Could not verify embedding policy for ${host}.` };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fetches clean search results from fixed HTTPS public endpoints (DuckDuckGo HTML lite + Wikipedia fallback)
 * so plain queries render cleanly inside the dark browser pane without iframe blocking.
 */
export async function searchWebLite(query: string): Promise<SearchResultItem[]> {
  const clean = query.trim().slice(0, 200);
  if (!clean) return [];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  const results: SearchResultItem[] = [];

  try {
    // 1. DuckDuckGo Lite HTML (fixed trusted host)
    const isNonLatinQuery = /[\u0600-\u06ff\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(clean);
    const localeParams = isNonLatinQuery ? '' : '&kl=us-en&kad=en_US';
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(clean)}${localeParams}`;
    const res = await fetch(ddgUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': 'BenchOS-Reader/1.0',
        Accept: 'text/html',
        'Accept-Language': isNonLatinQuery ? '*' : 'en-US,en;q=0.9',
      },
    });

    if (res.ok) {
      const html = (await res.text()).slice(0, 250_000);
      const linkRegex = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const snippetRegex = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;

      const snippets: string[] = [];
      let sMatch: RegExpExecArray | null;
      while ((sMatch = snippetRegex.exec(html)) !== null) {
        const raw = sMatch[1] || sMatch[2] || '';
        snippets.push(decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
      }

      let match: RegExpExecArray | null;
      let idx = 0;
      while ((match = linkRegex.exec(html)) !== null && results.length < 10) {
        let href = decodeHtmlEntities(match[1]);
        const uddg = href.match(/[?&]uddg=([^&]+)/);
        if (uddg) {
          try {
            href = decodeURIComponent(uddg[1]);
          } catch {
            // keep href
          }
        }
        if (href.startsWith('//')) href = `https:${href}`;
        if (!/^https?:\/\//i.test(href)) continue;
        const title = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
        if (!title) continue;
        results.push({
          title,
          url: href,
          snippet: snippets[idx] || '',
        });
        idx++;
      }
    }
  } catch {
    // Fall through to Wikipedia API fallback
  } finally {
    clearTimeout(timeout);
  }

  // 2. Fallback / supplement via Wikipedia Search API (fixed trusted host)
  if (results.length < 3) {
    try {
      const wpUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(clean)}&srlimit=6&format=json`;
      const wpRes = await fetch(wpUrl, { headers: { 'User-Agent': 'BenchOS-Reader/1.0' } });
      if (wpRes.ok) {
        const data = (await wpRes.json()) as {
          query?: { search?: Array<{ title: string; snippet: string }> };
        };
        for (const item of data.query?.search || []) {
          const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`;
          if (results.some((r) => r.url === url)) continue;
          results.push({
            title: `${item.title} — Wikipedia`,
            url,
            snippet: decodeHtmlEntities((item.snippet || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()),
          });
        }
      }
    } catch {
      // Ignore fallback error
    }
  }

  return results;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hostnames cannot be loaded.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('Private or loopback IP addresses are blocked.');
    }
  } else {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) {
      throw new Error('Could not resolve target hostname.');
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        throw new Error('Target host resolves to a restricted network address.');
      }
    }
  }
  return parsed;
}

function isBotBlockOrChallenge(status: number, cfMitigated: string | null, html: string): boolean {
  if (cfMitigated && cfMitigated.toLowerCase().includes('challenge')) return true;
  const sample = html.slice(0, 12_000);
  const wider = html.slice(0, 260_000);
  if (
    /<title[^>]*>\s*(?:just a moment|attention required|access denied|robot or human|verify you are human)/i.test(sample) ||
    /cf-browser-verification|challenge-platform|cdn-cgi\/challenge-platform/i.test(sample) ||
    /you'?ve been blocked by network security/i.test(wider) ||
    /enable javascript and cookies to continue/i.test(wider)
  ) {
    return true;
  }
  if ((status === 403 || status === 429 || status === 451 || status === 503) && html.length < 60_000) {
    return true;
  }
  // Tiny JS-cookie / anti-bot interstitial pages whose entire body is just "Loading..."
  if (html.length < 20_000) {
    const plain = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (/^(?:loading|please wait|redirecting|checking your browser|verifying)\.{0,3}$/i.test(plain)) {
      return true;
    }
  }
  return false;
}

function buildBlockedFallbackHtml(finalUrl: string, status: number): string {
  const safeHref = /^https?:\/\//i.test(finalUrl) ? escapeAttr(finalUrl) : '';
  let host = finalUrl;
  try {
    host = new URL(finalUrl).hostname;
  } catch {
    // keep raw
  }
  const safeHost = escapeAttr(host);
  const statusLabel = status >= 400 ? ` (HTTP ${status})` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;padding:24px;box-sizing:border-box;">
  <div style="max-width:380px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:22px;box-shadow:0 1px 3px rgba(15,23,42,0.06);">
    <div style="font-size:15px;font-weight:600;margin-bottom:6px;">${safeHost} blocked preview loading</div>
    <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#475569;">This website uses bot or network protection${statusLabel} that rejects embedded proxy requests.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${safeHref ? `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;padding:7px 12px;border-radius:8px;background:#0f172a;color:#ffffff;font-size:12px;font-weight:500;text-decoration:none;">Open in new tab</a>` : ''}
    </div>
  </div>
</body></html>`;
}

/**
 * Fetches a real public webpage server-side (validating every redirect hop for SSRF),
 * preserves its original layout/CSS/images via <base href>, strips frame-blocking meta tags,
 * and injects a tiny sandboxed postMessage bridge so voice scroll, forms, & link clicks stay in-pane.
 */
export async function fetchProxiedWebPage(
  rawUrl: string,
  slotIdRaw: string,
  options?: { safeStatic?: boolean },
): Promise<{ html: string; finalUrl: string; contentType: string; ok: boolean; status: number }> {
  const safeSlotId = /^slot-[a-z0-9-]+$/i.test(slotIdRaw) ? slotIdRaw : 'slot-2';
  const safeStatic = Boolean(options?.safeStatic);
  let currentUrl = await assertPublicHttpUrl(rawUrl);

  // Pin English locale on Google pages unless caller already requested a language
  if (/(^|\.)google\.(com|[a-z]{2}|co\.[a-z]{2})$/i.test(currentUrl.hostname) && !currentUrl.searchParams.has('hl')) {
    currentUrl.searchParams.set('hl', 'en');
    if (!currentUrl.searchParams.has('gl')) {
      currentUrl.searchParams.set('gl', 'us');
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    let response: Response | null = null;
    for (let hop = 0; hop < 5; hop++) {
      const isWikimedia = /(^|\.)(wikipedia|wikimedia|wiktionary|wikidata)\.org$/i.test(currentUrl.hostname);
      const res = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': isWikimedia
            ? 'BenchOS-Browser/1.0 (https://github.com/mortezap88/mortezaos)'
            : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          response = res;
          break;
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = await assertPublicHttpUrl(nextUrl);
        continue;
      }
      response = res;
      break;
    }

    if (!response) {
      throw new Error('Too many redirects while loading page.');
    }

    const contentType = response.headers.get('content-type') || 'text/html; charset=utf-8';
    const finalUrl = currentUrl.toString();

    if (!contentType.toLowerCase().includes('text/html') && !contentType.toLowerCase().includes('application/xhtml+xml')) {
      return {
        html: '',
        finalUrl,
        contentType,
        ok: false,
        status: response.status,
      };
    }

    let html = (await response.text()).slice(0, 4_000_000);

    // Replace bot-challenge / firewall block pages with a clean fallback instead of a broken screen
    if (isBotBlockOrChallenge(response.status, response.headers.get('cf-mitigated'), html)) {
      return {
        html: buildBlockedFallbackHtml(finalUrl, response.status),
        finalUrl,
        contentType: 'text/html; charset=utf-8',
        ok: false,
        status: response.status,
      };
    }

    // Remove meta tags that could block or escape rendering inside our sandboxed preview frame
    html = html
      .replace(/<meta[^>]+http-equiv=["']?(?:content-security-policy|x-frame-options|refresh)["']?[^>]*>/gi, '')
      .replace(/<base[^>]*>/gi, '')
      .replace(/\btarget\s*=\s*["']?_(?:top|parent)["']?/gi, 'target="_self"');

    // Safe static mode strips page scripts while preserving full HTML, CSS, images, forms, and links
    if (safeStatic) {
      html = html
        .replace(/<script\b[\s\S]*?<\/script>/gi, '')
        .replace(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi, '$1');
    }

    // Add <base href> so relative stylesheets, images, and icons load directly from the origin site
    const baseTag = `<base href="${escapeAttr(finalUrl)}">`;

    // Tiny sandboxed bridge script injected at the TOP of <head> so even huge pages always register it
    const bridgeScript = `<script>(function(){
  var SLOT = ${JSON.stringify(safeSlotId)};
  var EL_MAP = {};

  // Prevent Next.js / SPA hydration crashes inside a sandboxed opaque-origin proxy frame
  try {
    var origPushState = window.history.pushState;
    var origReplaceState = window.history.replaceState;
    if (origPushState) {
      window.history.pushState = function() {
        try { return origPushState.apply(this, arguments); } catch (e) { return undefined; }
      };
    }
    if (origReplaceState) {
      window.history.replaceState = function() {
        try { return origReplaceState.apply(this, arguments); } catch (e) { return undefined; }
      };
    }
  } catch (e) {}

  function createMemoryStorage() {
    var data = Object.create(null);
    return {
      get length() { return Object.keys(data).length; },
      key: function(i) { var k = Object.keys(data); return i >= 0 && i < k.length ? k[i] : null; },
      getItem: function(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function(k, v) { data[String(k)] = String(v); },
      removeItem: function(k) { delete data[String(k)]; },
      clear: function() { data = Object.create(null); }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function(prop) {
    try {
      var s = window[prop];
      void s.length;
    } catch (e) {
      try {
        var mem = createMemoryStorage();
        Object.defineProperty(window, prop, { configurable: true, get: function() { return mem; } });
      } catch (e2) {}
    }
  });
  try {
    void document.cookie;
  } catch (e) {
    try {
      var cookieMap = Object.create(null);
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: function() {
          return Object.keys(cookieMap).map(function(k) { return k + '=' + cookieMap[k]; }).join('; ');
        },
        set: function(val) {
          var part = String(val || '').split(';')[0] || '';
          var idx = part.indexOf('=');
          if (idx > 0) cookieMap[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
        }
      });
    } catch (e2) {}
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    try {
      var cs = window.getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
    } catch (e) {}
    return true;
  }

  function getElLabel(el) {
    var raw =
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.getAttribute('name') ||
      el.textContent ||
      '';
    return String(raw).replace(/\\s+/g, ' ').trim().slice(0, 64);
  }

  function collectViewportText() {
    var lines = [];
    var seen = {};
    var vh = window.innerHeight || 800;
    var nodes;
    try {
      nodes = document.querySelectorAll('h1, h2, h3, h4, p, li, th, td, a, button, span, div');
    } catch (e) {
      nodes = [];
    }
    var totalLen = 0;
    for (var i = 0; i < nodes.length && totalLen < 3200; i++) {
      var el = nodes[i];
      if (!el || !el.getBoundingClientRect) continue;
      // Prefer leaf-ish text containers so parent divs don't duplicate entire sections
      if (el.tagName === 'DIV' || el.tagName === 'SPAN') {
        if (el.children && el.children.length > 2) continue;
      }
      var r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom < -60 || r.top > vh + 220) continue;
      try {
        var cs = window.getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue;
      } catch (e) {}
      var t = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!t || t.length < 2 || t.length > 320) continue;
      if (seen[t]) continue;
      seen[t] = 1;
      lines.push(t);
      totalLen += t.length + 1;
    }
    return lines.join('\\n').slice(0, 3200);
  }

  function collectPageText() {
    try {
      var raw = String((document.body && document.body.innerText) || '');
      return raw
        .split(/\\n+/)
        .map(function(line) { return line.replace(/\\s+/g, ' ').trim(); })
        .filter(Boolean)
        .join('\\n')
        .slice(0, 4500);
    } catch (e) {
      return '';
    }
  }

  function collectDomSnapshot() {
    EL_MAP = {};
    var elements = [];
    var seen = 0;
    var selector = 'textarea, input:not([type="hidden"]):not([type="password"]), [contenteditable="true"], [role="searchbox"], [role="textbox"], button, [role="button"], select, a[href]';
    var nodes;
    try { nodes = document.querySelectorAll(selector); } catch (e) { nodes = []; }
    for (var i = 0; i < nodes.length && elements.length < 35; i++) {
      var el = nodes[i];
      if (!isVisible(el)) continue;
      var tag = (el.tagName || '').toLowerCase();
      var inputType = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : '';
      var isEditable =
        tag === 'textarea' ||
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('role') === 'searchbox' ||
        el.getAttribute('role') === 'textbox' ||
        (tag === 'input' && ['submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset'].indexOf(inputType) === -1);
      var label = getElLabel(el);
      if (!isEditable && !label) continue;
      var isSearch =
        isEditable &&
        (inputType === 'search' ||
          el.getAttribute('role') === 'searchbox' ||
          el.getAttribute('name') === 'q' ||
          /search|zoek|vraag|query|find/i.test(label));
      seen++;
      var id = 'e' + seen;
      EL_MAP[id] = el;
      var val = isEditable ? String(typeof el.value === 'string' ? el.value : (el.textContent || '')).slice(0, 60) : undefined;
      elements.push({
        id: id,
        tag: tag,
        inputType: inputType || undefined,
        label: label || (isEditable ? 'text box' : tag),
        value: val || undefined,
        editable: isEditable,
        isSearch: isSearch || undefined
      });
    }
    try {
      window.parent.postMessage({
        type: 'benchos:dom_snapshot',
        slotId: SLOT,
        url: ${JSON.stringify(finalUrl)},
        title: String(document.title || '').slice(0, 120),
        elements: elements,
        viewportText: collectViewportText(),
        pageText: collectPageText()
      }, '*');
    } catch (e) {}
  }

  function setNativeValue(el, value) {
    if (el.getAttribute && el.getAttribute('contenteditable') === 'true') {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    var proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
    try { el.focus(); } catch (e) {}
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function submitElementForm(el, value) {
    var form = el.form || (el.closest ? el.closest('form') : null);
    if (form) {
      var method = String(form.getAttribute('method') || 'get').toLowerCase();
      var action = form.getAttribute('action') || '';
      if (method === 'get' && action) {
        try {
          var target = new URL(action, document.baseURI);
          var fd = new FormData(form);
          fd.forEach(function(v, k) {
            if (typeof v === 'string') target.searchParams.set(k, v);
          });
          if (el.name && value !== undefined) target.searchParams.set(el.name, value);
          if (/^https?:\\/\\//i.test(target.toString())) {
            window.parent.postMessage({ type: 'benchos:navigate', slotId: SLOT, url: target.toString() }, '*');
            return true;
          }
        } catch (e) {}
      }
      try { form.requestSubmit ? form.requestSubmit() : form.submit(); return true; } catch (e) {}
    }
    try {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    } catch (e) {}
    return false;
  }

  function findFallbackEditable() {
    var all = Object.keys(EL_MAP);
    for (var i = 0; i < all.length; i++) {
      var el = EL_MAP[all[i]];
      var name = el.getAttribute && el.getAttribute('name');
      var type = el.getAttribute && el.getAttribute('type');
      if (name === 'q' || type === 'search' || (el.getAttribute && el.getAttribute('role') === 'searchbox')) return el;
    }
    for (var j = 0; j < all.length; j++) {
      var c = EL_MAP[all[j]];
      var t = (c.tagName || '').toLowerCase();
      if (t === 'textarea' || (t === 'input' && ['submit','button','checkbox','radio','file','image','reset','hidden'].indexOf(String(c.type || 'text').toLowerCase()) === -1)) return c;
    }
    return document.querySelector('input[name="q"], input[type="search"], textarea, input[type="text"]');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      setTimeout(collectDomSnapshot, 120);
    });
  } else {
    setTimeout(collectDomSnapshot, 120);
  }
  window.addEventListener('load', function() {
    setTimeout(collectDomSnapshot, 200);
    setTimeout(collectDomSnapshot, 1200);
  });

  var scrollSnapTimer = null;
  window.addEventListener('scroll', function() {
    if (scrollSnapTimer) clearTimeout(scrollSnapTimer);
    scrollSnapTimer = setTimeout(collectDomSnapshot, 400);
  }, { passive: true });

  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'benchos:request_dom') {
      collectDomSnapshot();
      return;
    }
    if (d.type === 'benchos:scroll') {
      var step = typeof d.step === 'number' && d.step > 0 ? d.step : Math.max(240, Math.round(window.innerHeight * 0.7));
      var top = d.direction === 'up' ? -step : step;
      var scroller = document.scrollingElement || document.documentElement || document.body;
      try {
        window.scrollBy({ top: top, behavior: 'smooth' });
      } catch (e) {
        if (scroller) scroller.scrollTop += top;
      }
      return;
    }
    if (d.type === 'benchos:fill') {
      if (!Object.keys(EL_MAP).length) collectDomSnapshot();
      var el = (d.targetId && EL_MAP[d.targetId]) || findFallbackEditable();
      if (!el) {
        window.parent.postMessage({ type: 'benchos:action_ack', slotId: SLOT, ok: false, message: 'No text box found on this page.' }, '*');
        return;
      }
      var val = typeof d.value === 'string' ? d.value : '';
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      setNativeValue(el, val);
      var lbl = getElLabel(el) || 'text box';
      if (d.submit) {
        submitElementForm(el, val);
        window.parent.postMessage({ type: 'benchos:action_ack', slotId: SLOT, ok: true, label: 'Submitted "' + val + '" in ' + lbl }, '*');
      } else {
        window.parent.postMessage({ type: 'benchos:action_ack', slotId: SLOT, ok: true, label: 'Typed "' + val + '" into ' + lbl }, '*');
      }
      setTimeout(collectDomSnapshot, 180);
      return;
    }
    if (d.type === 'benchos:click_el') {
      if (!Object.keys(EL_MAP).length) collectDomSnapshot();
      var target = d.targetId ? EL_MAP[d.targetId] : null;
      if (!target) {
        window.parent.postMessage({ type: 'benchos:action_ack', slotId: SLOT, ok: false, message: 'Target element not found.' }, '*');
        return;
      }
      var tLbl = getElLabel(target) || 'element';
      try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      var tHref = target.getAttribute && target.getAttribute('href');
      if (tHref && tHref.charAt(0) !== '#' && !/^javascript:/i.test(tHref) && !/^mailto:/i.test(tHref)) {
        try {
          var tResolved = new URL(tHref, document.baseURI).toString();
          if (/^https?:\\/\\//i.test(tResolved)) {
            window.parent.postMessage({ type: 'benchos:click_ack', slotId: SLOT, ok: true, label: tLbl }, '*');
            window.parent.postMessage({ type: 'benchos:navigate', slotId: SLOT, url: tResolved }, '*');
            return;
          }
        } catch (e) {}
      }
      try { target.click(); } catch (e) {}
      window.parent.postMessage({ type: 'benchos:click_ack', slotId: SLOT, ok: true, label: tLbl }, '*');
      setTimeout(collectDomSnapshot, 220);
      return;
    }
    if (d.type === 'benchos:click_text' && typeof d.query === 'string') {
      var norm = function(s) {
        return String(s || '').toLowerCase().replace(/[^a-z0-9\\u0600-\\u06ff\\s]/g, ' ').replace(/\\s+/g, ' ').trim();
      };
      var q = norm(d.query);
      if (!q) return;
      var qStem = q.length > 4 && q.endsWith('es') ? q.slice(0, -2) : (q.length > 3 && q.endsWith('s') ? q.slice(0, -1) : q);
      var candidates = document.querySelectorAll('a[href], button, [role="link"], [role="button"]');
      var bestEl = null;
      var bestScore = 0;
      var bestLabel = '';
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (rect && (rect.width === 0 && rect.height === 0)) continue;
        var label = (el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
        if (!label || label.length > 140) continue;
        var t = norm(label);
        if (!t) continue;
        var score = 0;
        if (t === q) score = 100;
        else if (t.indexOf(q + ' ') === 0 || t.indexOf(q) === 0) score = 85;
        else if ((' ' + t + ' ').indexOf(' ' + q + ' ') !== -1) score = 75;
        else if (t.indexOf(q) !== -1) score = 60;
        else if (qStem.length >= 3 && (' ' + t + ' ').indexOf(' ' + qStem) !== -1) score = 45;
        if (score > bestScore) {
          bestScore = score;
          bestEl = el;
          bestLabel = label.replace(/\\s+/g, ' ').slice(0, 60);
        }
      }
      if (bestEl && bestScore >= 45) {
        try { bestEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
        var href = bestEl.getAttribute && bestEl.getAttribute('href');
        if (href && href.charAt(0) !== '#' && !/^javascript:/i.test(href) && !/^mailto:/i.test(href)) {
          try {
            var resolved = new URL(href, document.baseURI).toString();
            if (/^https?:\\/\\//i.test(resolved)) {
              window.parent.postMessage({ type: 'benchos:click_ack', slotId: SLOT, ok: true, label: bestLabel }, '*');
              window.parent.postMessage({ type: 'benchos:navigate', slotId: SLOT, url: resolved }, '*');
              return;
            }
          } catch (e) {}
        }
        try { bestEl.click(); } catch (e) {}
        window.parent.postMessage({ type: 'benchos:click_ack', slotId: SLOT, ok: true, label: bestLabel }, '*');
      } else {
        window.parent.postMessage({ type: 'benchos:click_ack', slotId: SLOT, ok: false, query: d.query }, '*');
      }
    }
  });
  document.addEventListener('submit', function(ev) {
    var form = ev.target;
    if (!form || form.tagName !== 'FORM') return;
    var method = String(form.getAttribute('method') || 'get').toLowerCase();
    if (method !== 'get') return;
    var action = form.getAttribute('action') || document.baseURI;
    try {
      var target = new URL(action, document.baseURI);
      var fd = new FormData(form);
      fd.forEach(function(v, k) {
        if (typeof v === 'string') target.searchParams.set(k, v);
      });
      if (/^https?:\\/\\//i.test(target.toString())) {
        ev.preventDefault();
        window.parent.postMessage({ type: 'benchos:navigate', slotId: SLOT, url: target.toString() }, '*');
      }
    } catch (e) {}
  }, true);

  try {
    if (window.navigation && window.navigation.addEventListener) {
      window.navigation.addEventListener('navigate', function(ev) {
        try {
          var dest = ev && ev.destination && ev.destination.url;
          if (!dest || !/^https?:\\/\\//i.test(dest)) return;
          if (dest.indexOf('/api/browser/proxy') !== -1) return;
          ev.preventDefault();
          window.parent.postMessage({ type: 'benchos:navigate', slotId: SLOT, url: dest }, '*');
        } catch (e) {}
      });
    }
  } catch (e) {}

  ${safeStatic ? '' : `
  var reportedUnstable = false;
  function checkHydrationCrash() {
    if (reportedUnstable) return;
    var txt = String((document.body && document.body.innerText) || '').trim();
    if (
      txt.length < 320 &&
      /application error:\\s*a client-side exception|this page couldn.?t load|something went wrong.*reload/i.test(txt)
    ) {
      reportedUnstable = true;
      window.parent.postMessage({ type: 'benchos:page_unstable', slotId: SLOT, reason: 'client_error_boundary' }, '*');
    }
  }
  window.addEventListener('load', function() {
    setTimeout(checkHydrationCrash, 900);
    setTimeout(checkHydrationCrash, 2400);
  });
  `}

  document.addEventListener('click', function(ev) {
    var target = ev.target;
    while (target && target.tagName !== 'A') target = target.parentElement;
    if (!target) return;
    var rawHref = target.getAttribute('href');
    if (!rawHref || rawHref.charAt(0) === '#' || /^javascript:/i.test(rawHref) || /^mailto:/i.test(rawHref)) return;
    try {
      var resolved = new URL(rawHref, document.baseURI).toString();
      if (/^https?:\\/\\//i.test(resolved)) {
        ev.preventDefault();
        window.parent.postMessage({ type: 'benchos:navigate', slotId: SLOT, url: resolved }, '*');
      }
    } catch (e) {}
  }, true);
})();</script>`;

    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${baseTag}\n${bridgeScript}`);
    } else if (/<html[^>]*>/i.test(html)) {
      html = html.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${baseTag}\n${bridgeScript}</head>`);
    } else {
      html = `<head>${baseTag}\n${bridgeScript}</head>\n${html}`;
    }

    return {
      html,
      finalUrl,
      contentType: 'text/html; charset=utf-8',
      ok: response.ok,
      status: response.status,
    };
  } finally {
    clearTimeout(timeout);
  }
}
