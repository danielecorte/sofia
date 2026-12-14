// Processo principale Electron: finestra trasparente sempre in primo piano,
// icona nella tray, avvio automatico del backend Python.
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MODELS_DIR = path.join(__dirname, 'models');
const WS_URL = process.env.WAIFU_WS_URL || 'ws://127.0.0.1:8765';
const IS_LINUX = process.platform === 'linux';

// Su Linux le finestre trasparenti richiedono le "transparent visuals" (X11 + compositor).
if (IS_LINUX) {
  app.commandLine.appendSwitch('enable-transparent-visuals');
  if (process.env.WAIFU_DISABLE_GPU === '1') app.disableHardwareAcceleration();
}

let win = null;
let tray = null;
let backend = null;
let quitting = false;
let cursorTimer = null;

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return {};
  }
}

function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  const [width, height] = win.getSize();
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ x, y, width, height }));
  } catch (e) {
    console.error('Impossibile salvare la posizione della finestra:', e);
  }
}

// ---------------------------------------------------------------- backend

function pythonPath() {
  const venv = path.join(ROOT, 'backend', '.venv');
  return process.platform === 'win32'
    ? path.join(venv, 'Scripts', 'python.exe')
    : path.join(venv, 'bin', 'python');
}

function startBackend() {
  if (process.env.WAIFU_NO_BACKEND === '1') return; // backend avviato a mano
  const py = pythonPath();
  if (!fs.existsSync(py)) {
    console.error(`Python del backend non trovato in ${py}: esegui prima lo script di installazione.`);
    return;
  }
  backend = spawn(py, ['-m', 'waifu'], {
    cwd: path.join(ROOT, 'backend'),
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
  });
  backend.on('exit', (code) => {
    console.log(`Backend terminato (codice ${code})`);
    backend = null;
    if (!quitting) setTimeout(startBackend, 3000); // riavvio automatico
  });
}

function stopBackend() {
  if (backend) {
    backend.kill();
    backend = null;
  }
}

// ---------------------------------------------------------------- finestra

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const saved = loadWindowState();
  const width = saved.width || 420;
  const height = saved.height || 640;
  const onScreen =
    saved.x !== undefined &&
    screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return saved.x >= b.x - 50 && saved.x < b.x + b.width && saved.y >= b.y - 50 && saved.y < b.y + b.height;
    });

  win = new BrowserWindow({
    width,
    height,
    x: onScreen ? saved.x : area.x + area.width - width - 20,
    y: onScreen ? saved.y : area.y + area.height - height,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.env.WAIFU_DEBUG === '1') {
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`));
  }

  win.on('moved', saveWindowState);
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  // Posizione del cursore (relativa alla finestra) per far seguire lo sguardo.
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    win.webContents.send('cursor', { x: p.x - b.x, y: p.y - b.y, w: b.width, h: b.height });
  }, 50);
}

// ---------------------------------------------------------------- impostazioni

let settingsProc = null;

function openSettings() {
  // Riapre l'installer grafico in modalità impostazioni (chiave, avatar, voce, nome, avvio automatico).
  // Usa il Python del venv: ha tkinter come quello di sistema da cui è stato creato.
  if (settingsProc) return;
  const py = process.platform === 'win32'
    ? path.join(ROOT, 'backend', '.venv', 'Scripts', 'pythonw.exe')
    : pythonPath();
  settingsProc = spawn(py, [path.join(ROOT, 'installer', 'installa_gui.py'), '--impostazioni'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  settingsProc.on('error', (e) => { console.error('Impossibile aprire le impostazioni:', e); settingsProc = null; });
  settingsProc.on('exit', (code) => {
    settingsProc = null;
    if (code !== 0 || quitting) return; // annullato
    // Nuove impostazioni salvate: chiude il backend (il gestore di 'exit' lo riavvia) e ricarica l'avatar.
    stopBackend();
    if (win && !win.isDestroyed()) win.webContents.reload();
  });
}

// ---------------------------------------------------------------- tray

function trayIcon() {
  const file = path.join(__dirname, 'assets', 'icon.png');
  const img = nativeImage.createFromPath(file);
  return img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 22, height: 22 });
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'Parla adesso', click: () => win.webContents.send('tray', 'wake') },
    { label: 'Scrivi un messaggio', click: () => { win.show(); win.focus(); win.webContents.send('tray', 'text'); } },
    { label: 'Interrompi', click: () => win.webContents.send('tray', 'stop') },
    { type: 'separator' },
    {
      label: 'Mostra / nascondi',
      click: () => (win.isVisible() ? win.hide() : win.showInactive()),
    },
    {
      label: 'Sempre in primo piano',
      type: 'checkbox',
      checked: true,
      click: (item) => win.setAlwaysOnTop(item.checked, 'floating'),
    },
    {
      label: 'Microfono attivo',
      type: 'checkbox',
      checked: true,
      click: (item) => win.webContents.send('tray', item.checked ? 'mic-on' : 'mic-off'),
    },
    { label: 'Ricarica avatar', click: () => win.webContents.reload() },
    { label: 'Impostazioni…', click: openSettings },
    { type: 'separator' },
    { label: 'Esci', click: () => { quitting = true; app.quit(); } },
  ]);
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('sofIA');
  tray.setContextMenu(buildMenu());
  tray.on('click', () => (win.isVisible() ? win.hide() : win.showInactive()));
}

// ---------------------------------------------------------------- IPC

ipcMain.handle('get-config', () => {
  let model = null;
  try {
    const files = fs.readdirSync(MODELS_DIR).filter((f) => f.toLowerCase().endsWith('.vrm')).sort();
    if (files.length) model = path.join(MODELS_DIR, files[0]);
  } catch {}
  return { wsUrl: WS_URL, model, platform: process.platform };
});

ipcMain.handle('read-model', (_e, file) => {
  // Legge solo file .vrm (il renderer non ha accesso al filesystem).
  if (typeof file !== 'string' || !file.toLowerCase().endsWith('.vrm')) throw new Error('File non valido');
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('import-model', (_e, name, data) => {
  // Modello trascinato sulla finestra: lo copia in models/ e lo rende quello predefinito.
  if (typeof name !== 'string' || !name.toLowerCase().endsWith('.vrm')) throw new Error('Serve un file .vrm');
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  for (const f of fs.readdirSync(MODELS_DIR)) {
    if (f.toLowerCase().endsWith('.vrm')) fs.renameSync(path.join(MODELS_DIR, f), path.join(MODELS_DIR, f + '.bak'));
  }
  const dest = path.join(MODELS_DIR, path.basename(name));
  fs.writeFileSync(dest, Buffer.from(data));
  return dest;
});

ipcMain.handle('is-dir', (_e, p) => {
  try { return typeof p === 'string' && fs.statSync(p).isDirectory(); } catch { return false; }
});

// HTML -> PDF con Chromium: finestra nascosta, senza JavaScript, senza rete (solo file locali e data:).
let pdfSessionReady = false;
ipcMain.handle('html-to-pdf', async (_e, html) => {
  if (typeof html !== 'string') throw new Error('HTML non valido');
  const ses = session.fromPartition('pdf-render');
  if (!pdfSessionReady) {
    ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !/^(file|data):/.test(details.url) }));
    pdfSessionReady = true;
  }
  const tmp = path.join(os.tmpdir(), `sofia-pdf-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, session: ses },
  });
  try {
    await pdfWin.loadFile(tmp);
    const pdf = await pdfWin.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
    return new Uint8Array(pdf);
  } finally {
    pdfWin.destroy();
    fs.rmSync(tmp, { force: true });
  }
});

ipcMain.on('move-by', (_e, dx, dy) => {
  if (!win) return;
  const [x, y] = win.getPosition();
  win.setPosition(Math.round(x + dx), Math.round(y + dy));
});

ipcMain.on('ignore-mouse', (_e, ignore) => {
  // Click-through sulle zone trasparenti: "forward" funziona solo su Windows/macOS.
  if (!win || IS_LINUX) return;
  win.setIgnoreMouseEvents(!!ignore, { forward: true });
});

ipcMain.on('context-menu', () => buildMenu().popup({ window: win }));

ipcMain.on('focus-input', () => {
  if (!win) return;
  win.show();
  win.focus();
});

// ---------------------------------------------------------------- avvio

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    // Piccolo ritardo: su Linux evita lo sfondo nero delle finestre trasparenti.
    setTimeout(() => {
      startBackend();
      createWindow();
      createTray();
    }, IS_LINUX ? 400 : 0);
  });
  app.on('second-instance', () => win && win.show());
  app.on('before-quit', () => {
    quitting = true;
    clearInterval(cursorTimer);
    saveWindowState();
    stopBackend();
  });
  app.on('window-all-closed', () => {});
}
