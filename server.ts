import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { WorkspaceDB } from './server/db.ts';
import { ActionBusHub } from './server/actionBus.ts';
import { checkUrlEmbeddable, extractBrowserPageText, fetchProxiedWebPage, searchWebLite } from './server/browserExtract.ts';
import type { WorkspaceAction } from './src/shared/types.ts';

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const db = new WorkspaceDB();
  const bus = new ActionBusHub(db);

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, db: 'sqlite+fts5' });
  });

  // Initial state snapshot for any pane or future pop-out window
  app.get('/api/state', (_req, res) => {
    res.json(bus.getState());
  });

  // Single live Server-Sent Events hub driving all panes in sync
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendState = (state: unknown) => {
      res.write(`data: ${JSON.stringify(state)}\n\n`);
    };

    // Push immediate current state
    sendState(bus.getState());

    const unsubscribe = bus.subscribe(sendState);
    const unsubscribeBrowserCmd = bus.subscribeBrowserCmd((cmd) => {
      res.write(`event: browser_cmd\ndata: ${JSON.stringify(cmd)}\n\n`);
    });
    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      unsubscribeBrowserCmd();
    });
  });

  // Single typed Action Bus endpoint
  app.post('/api/action', async (req, res) => {
    const action = req.body as WorkspaceAction | undefined;
    if (!action || typeof action.type !== 'string') {
      res.status(400).json({ ok: false, error: 'Missing or invalid action payload.', state: bus.getState() });
      return;
    }

    const result = await bus.dispatch(action);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // SSRF-safe readable page text extraction for built-in browser pane
  app.post('/api/browser/extract', async (req, res) => {
    const { slotId, url } = (req.body || {}) as { slotId?: string; url?: string };
    if (!url || typeof url !== 'string') {
      res.status(400).json({ ok: false, error: 'URL is required.' });
      return;
    }
    try {
      const extracted = await extractBrowserPageText(url);
      if (slotId && typeof slotId === 'string') {
        await bus.dispatch({ type: 'browser/set_extracted', slotId, extracted });
      }
      res.json({ ok: true, extracted });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: message });
    }
  });

  // Check if a URL allows iframe embedding before displaying a blank/sad-face frame
  app.post('/api/browser/check-embed', async (req, res) => {
    const { url } = (req.body || {}) as { url?: string };
    if (!url || typeof url !== 'string') {
      res.status(400).json({ embeddable: false, reason: 'URL is required.' });
      return;
    }
    const result = await checkUrlEmbeddable(url);
    res.json(result);
  });

  // Built-in dark-mode web search endpoint for plain queries in the browser pane
  app.post('/api/browser/search', async (req, res) => {
    const { query } = (req.body || {}) as { query?: string };
    if (!query || typeof query !== 'string') {
      res.status(400).json({ ok: false, error: 'Search query is required.', results: [] });
      return;
    }
    const results = await searchWebLite(query);
    res.json({ ok: true, results });
  });

  // Live DOM snapshot from sandboxed webpage iframe for decision-model routing and grounded chat awareness
  app.post('/api/browser/dom', (req, res) => {
    const body = (req.body || {}) as {
      slotId?: string;
      url?: string;
      title?: string;
      viewportText?: string;
      pageText?: string;
      elements?: Array<{
        id?: string;
        tag?: string;
        inputType?: string;
        label?: string;
        value?: string;
        editable?: boolean;
        isSearch?: boolean;
      }>;
    };
    if (!body.slotId || typeof body.slotId !== 'string' || !Array.isArray(body.elements)) {
      res.status(400).json({ ok: false, error: 'Invalid DOM snapshot payload.' });
      return;
    }
    const safeElements = body.elements
      .filter((el) => el && typeof el.id === 'string' && typeof el.tag === 'string')
      .slice(0, 35)
      .map((el) => ({
        id: String(el.id).slice(0, 16),
        tag: String(el.tag).slice(0, 24),
        inputType: el.inputType ? String(el.inputType).slice(0, 24) : undefined,
        label: String(el.label || '').slice(0, 64),
        value: el.value ? String(el.value).slice(0, 60) : undefined,
        editable: Boolean(el.editable),
        isSearch: Boolean(el.isSearch) || undefined,
      }));
    bus.setDomSnapshot({
      slotId: body.slotId,
      url: String(body.url || '').slice(0, 500),
      title: String(body.title || '').slice(0, 120),
      elements: safeElements,
      viewportText: typeof body.viewportText === 'string' ? body.viewportText.slice(0, 3500) : undefined,
      pageText: typeof body.pageText === 'string' ? body.pageText.slice(0, 4500) : undefined,
      updatedAt: new Date().toISOString(),
    });
    res.json({ ok: true });
  });

  // SSRF-safe visual webpage proxy so real sites render in-pane with working voice scroll
  app.get('/api/browser/proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const slotId = typeof req.query.slotId === 'string' ? req.query.slotId : 'slot-2';
    const safeStatic = req.query.safe === '1';
    if (!rawUrl) {
      res.status(400).type('text/plain').send('Missing url query parameter.');
      return;
    }
    try {
      const page = await fetchProxiedWebPage(rawUrl, slotId, { safeStatic });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (!page.html) {
        res.status(502).type('text/html; charset=utf-8').send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:24px;color:#334155;">
            <p>This address did not return an HTML webpage (${page.contentType}).</p>
            <a href="${page.finalUrl.replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">Open in new tab</a>
          </body></html>`,
        );
        return;
      }
      res.status(200).type('text/html; charset=utf-8').send(page.html);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load webpage.';
      const safeMsg = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const safeHref = /^https?:\/\//i.test(rawUrl) ? rawUrl.replace(/"/g, '&quot;') : '';
      res.status(502).type('text/html; charset=utf-8').send(
        `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:24px;color:#334155;line-height:1.5;">
          <h3 style="margin:0 0 8px;">Could not load page inline</h3>
          <p style="margin:0 0 14px;color:#64748b;">${safeMsg}</p>
          ${safeHref ? `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="color:#0f766e;">Open in new tab</a>` : ''}
        </body></html>`,
      );
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`BenchOS Workspace listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start BenchOS server:', err);
  process.exit(1);
});
