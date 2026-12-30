/**
 * Electron main process wrapper for BenchOS Workspace (multi-monitor ready).
 * Runs against the local Express Action Bus on http://localhost:3000.
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const APP_URL = process.env.BENCHOS_URL || 'http://localhost:3000';
const poppedWindows = new Map();

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0c0e12',
    title: 'BenchOS Workspace',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  win.loadURL(APP_URL);
}

// Future multi-monitor pop-out hook (shares the same SSE Action Bus)
ipcMain.handle('slot:pop-out', async (_event, slotId) => {
  if (poppedWindows.has(slotId)) {
    poppedWindows.get(slotId).focus();
    return { ok: true, reused: true };
  }
  const child = new BrowserWindow({
    width: 720,
    height: 760,
    backgroundColor: '#0c0e12',
    title: `BenchOS — ${slotId}`,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  poppedWindows.set(slotId, child);
  child.on('closed', () => poppedWindows.delete(slotId));
  child.loadURL(`${APP_URL}/?slot=${encodeURIComponent(slotId)}`);
  return { ok: true, reused: false };
});

app.whenReady().then(() => {
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
