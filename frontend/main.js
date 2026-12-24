// Processo principale Electron: finestra trasparente sempre in primo piano, icona nella tray,
// avvio del backend e procedura guidata (primo avvio e "Impostazioni…").
const { app, BrowserWindow, WebContentsView, Tray, Menu, ipcMain, screen, nativeImage, session, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { initUpdates, checkForUpdates, RELEASES_PAGE } = require('./updates');
const telefono = require('./telefono');

const ROOT = path.resolve(__dirname, '..');
// Variabili per lo sviluppo: SOFIA_*, oppure il nome storico WAIFU_*.
const devEnv = (name) => process.env[`SOFIA_${name}`] ?? process.env[`WAIFU_${name}`];
const WS_URL = devEnv('WS_URL') || 'ws://127.0.0.1:8765';
const IS_LINUX = process.platform === 'linux';
const IS_WIN = process.platform === 'win32';
// App installata (setup .exe, AppImage, .deb): backend congelato nelle risorse e dati dell'utente
// nella sua cartella dati. Dai sorgenti: Python del venv e file nella cartella del progetto.
// SOFIA_DATA_DIR, dai sorgenti, simula l'app installata con quella cartella dati (utile per le prove).
const PACKAGED = app.isPackaged;
const SEPARATE_DATA = PACKAGED || !!process.env.SOFIA_DATA_DIR;
const DATA_DIR = PACKAGED ? app.getPath('userData') : process.env.SOFIA_DATA_DIR || ROOT;
const AVATAR_DIR = SEPARATE_DATA ? path.join(DATA_DIR, 'avatar') : path.join(__dirname, 'models');
const MIN_HEIGHT = 220;
// Chiosco: un dispositivo dedicato a sofIA (mini PC con schermo touch, senza desktop, sotto cage). Una sola finestra
// a tutto schermo, niente tray; calendario e pagine web in un pannello accanto a lei. Lo eredita anche il backend.
// È un'edizione a parte (pacchetto sofia-chiosco, release chiosco-v…: vedi chiosco.config.js); dai sorgenti si prova
// con --kiosk.
const EDITION = require('./package.json').sofiaEdition || 'pc';
const KIOSK = EDITION === 'chiosco' || process.argv.includes('--kiosk') || devEnv('KIOSK') === '1';
if (KIOSK) process.env.SOFIA_KIOSK = '1';

// Su Linux le finestre trasparenti richiedono le "transparent visuals" (X11 + compositor).
if (KIOSK) {
  // Sotto cage (Wayland, senza X11): niente trasparenza, e il tocco non deve diventare un trascinamento.
  if (process.env.WAYLAND_DISPLAY) app.commandLine.appendSwitch('ozone-platform', 'wayland');
  app.commandLine.appendSwitch('touch-events', 'enabled');
  if (devEnv('DISABLE_GPU') === '1') app.disableHardwareAcceleration();
} else if (IS_LINUX) {
  app.commandLine.appendSwitch('enable-transparent-visuals');
  if (devEnv('DISABLE_GPU') === '1') app.disableHardwareAcceleration();
}

let win = null;
let setupWin = null;
let tray = null;
let backend = null;
let quitting = false;
let cursorTimer = null;
let micOn = true;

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
  const { x, y, width, height } = win.getBounds();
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
  return IS_WIN ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
}

// Comando del backend: eseguibile congelato (app installata) o `python -m sofia` (sorgenti).
function backendCommand(args = []) {
  const env = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
  if (PACKAGED) {
    const exe = path.join(process.resourcesPath, 'backend', IS_WIN ? 'sofia-backend.exe' : 'sofia-backend');
    env.SOFIA_DATA_DIR = DATA_DIR;
    return { cmd: exe, args, cwd: path.dirname(exe), env };
  }
  if (SEPARATE_DATA) env.SOFIA_DATA_DIR = DATA_DIR;
  return { cmd: pythonPath(), args: ['-m', 'sofia', ...args], cwd: path.join(ROOT, 'backend'), env };
}

function startBackend() {
  if (devEnv('NO_BACKEND') === '1' || quitting || backend) return; // backend avviato a mano
  const { cmd, args, cwd, env } = backendCommand();
  if (!fs.existsSync(cmd)) {
    console.error(`Backend non trovato in ${cmd}: esegui prima l'installazione.`);
    return;
  }
  const proc = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  backend = proc;
  proc.on('exit', (code) => {
    console.log(`Backend terminato (codice ${code})`);
    if (backend === proc) backend = null;
    if (!quitting && !proc.stopped) setTimeout(startBackend, 3000); // riavvio automatico se si blocca
  });
}

function stopBackend() {
  if (!backend) return Promise.resolve();
  const proc = backend;
  backend = null;
  proc.stopped = true;
  return new Promise((resolve) => {
    proc.once('exit', resolve);
    proc.kill();
    setTimeout(resolve, 4000);
  });
}

// Esegue un comando della procedura guidata (profile, setup, verify-key, list-models…) passando `input` su stdin
// (la chiave non va mai sulla riga di comando). onLine riceve ogni riga di stdout.
function runBackendTool(args, input, onLine) {
  return new Promise((resolve, reject) => {
    const { cmd, args: full, cwd, env } = backendCommand(args);
    if (!fs.existsSync(cmd)) return reject(new Error(`backend non trovato in ${cmd}`));
    const proc = spawn(cmd, full, { cwd, env, windowsHide: true });
    let out = '';
    let err = '';
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      out += d;
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line && onLine) onLine(line);
      }
    });
    proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(lastLine(err) || `codice ${code}`))));
    proc.stdin.end(input || '');
  });
}

const lastLine = (s) => s.trim().split('\n').pop() || '';

// ---------------------------------------------------------------- avatar: finestra

function createKioskWindow() {
  win = new BrowserWindow({
    fullscreen: true,
    kiosk: true,
    frame: false,
    backgroundColor: '#2b1c36', // come la schermata di avvio (Plymouth): niente lampi chiari all'accensione
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Nel log del chiosco (~/.cache/sofia-chiosco.log) finiscono sempre avvisi ed errori della pagina; tutto con DEBUG=1.
  const debug = devEnv('DEBUG') === '1';
  win.webContents.on('console-message', (e) => {
    if (debug || e.level === 'warning' || e.level === 'error') {
      logGrafica(`[renderer:${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
    }
  });
  win.on('close', (e) => { if (!quitting) e.preventDefault(); }); // nel chiosco non si chiude
  win.webContents.on('unresponsive', () => logGrafica('[grafica] la pagina non risponde'));
  win.webContents.on('responsive', () => logGrafica('[grafica] la pagina risponde di nuovo'));
  // Se il renderer si chiude, riparte da solo.
  win.webContents.on('render-process-gone', (_e, d) => {
    logGrafica(`[grafica] renderer chiuso: ${d.reason} (codice ${d.exitCode}), lo ricarico`);
    setTimeout(() => win && !win.isDestroyed() && win.reload(), 1000);
  });
  win.webContents.on('did-finish-load', () => { frameWatch.lastTick = Date.now(); });
}

// ---------------------------------------------------------------- registro della grafica (chiosco)
// La pagina manda ogni secondo quanti fotogrammi ha disegnato (requestAnimationFrame). Così nel log si distingue:
// - segnali che arrivano ma zero fotogrammi: la pagina è viva, ma il compositore (cage) non le fa più disegnare;
// - nessun segnale: la pagina stessa è bloccata.

function logGrafica(text) {
  const t = new Date().toLocaleTimeString('it-IT', { hour12: false });
  console.log(`${t} ${text}`);
}

const frameWatch = { lastTick: Date.now(), still: 0, silent: false };

ipcMain.on('frame-stats', (e, frames) => {
  if (!fromAvatar(e)) return;
  frameWatch.lastTick = Date.now();
  if (frameWatch.silent) {
    frameWatch.silent = false;
    logGrafica('[grafica] la pagina manda di nuovo segnali');
  }
  if (Number(frames) > 0) {
    if (frameWatch.still >= 3) logGrafica(`[grafica] fotogrammi ripartiti dopo ${frameWatch.still} s fermi`);
    frameWatch.still = 0;
  } else if (++frameWatch.still === 3) {
    logGrafica('[grafica] nessun fotogramma da 3 s: la pagina è viva ma lo schermo non si aggiorna');
  }
});

if (KIOSK) {
  setInterval(() => {
    const quiet = Date.now() - frameWatch.lastTick;
    if (!frameWatch.silent && quiet > 5000 && win && !win.isDestroyed()) {
      frameWatch.silent = true;
      logGrafica(`[grafica] nessun segnale dalla pagina da ${Math.round(quiet / 1000)} s: la pagina è bloccata`);
    }
  }, 2000);
  app.on('child-process-gone', (_e, d) => logGrafica(`[grafica] processo ${d.type} chiuso: ${d.reason} (codice ${d.exitCode})`));
}

// ---------------------------------------------------------------- pannello delle pagine (chiosco)

let pageView = null;

function pageSession() {
  const ses = session.fromPartition('persist:pagine');
  if (!pageSession.ready) {
    pageSession.ready = true;
    // Le pagine aperte da sofIA non usano microfono, webcam o posizione: quelli servono a lei.
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
  }
  return ses;
}

// Tastiera a schermo anche nelle pagine web (es. l'accesso a Spotify): lì quella di sofIA non arriva. Gira in un mondo
// JavaScript isolato: la pagina non vede il suo codice, e quello che si scrive va solo nel campo della pagina.
const PAGE_KEYBOARD_CSS = `
  #tastiera, #tastiera *, .tk-popup, .tk-popup * { box-sizing: border-box; letter-spacing: normal; text-transform: none; }
  #tastiera, .tk-popup { z-index: 2147483647 !important; }
  #tastiera button, .tk-popup button { min-width: 0; margin: 0; box-shadow: none; }
  body.tastiera-aperta { padding-bottom: var(--tastiera-h, 0px) !important; }`;
async function addPageKeyboard(wc) {
  if (!/^https?:/i.test(wc.getURL())) return;
  const read = (f) => fs.promises.readFile(path.join(__dirname, 'renderer', f), 'utf8');
  try {
    const [code, css] = await Promise.all([read('tastiera.js'), read('tastiera.css')]);
    await wc.insertCSS(css + PAGE_KEYBOARD_CSS);
    await wc.executeJavaScriptInIsolatedWorld(1717, [{ code: `${code}\nwindow.Tastiera.init(); true;` }]);
  } catch (e) {
    if (!wc.isDestroyed()) console.error('[pagina] tastiera a schermo:', e.message);
  }
}

function sendPageInfo() {
  if (!pageView || !win || win.isDestroyed()) return;
  const wc = pageView.webContents;
  win.webContents.send('page-info', { title: wc.getTitle(), url: wc.getURL(), canGoBack: wc.navigationHistory.canGoBack() });
}

function openPage(url, rect, localDoc = false) {
  if (!win || win.isDestroyed()) return;
  let u;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  // file:// solo per un documento di ~/Documenti già controllato (doc-show), mai per indirizzi dal renderer.
  if (u.protocol !== 'https:' && u.protocol !== 'http:' && !(localDoc && u.protocol === 'file:')) return;
  if (!pageView) {
    // plugins: il visore dei PDF di Chromium, per i documenti creati da sofIA.
    pageView = new WebContentsView({ webPreferences: { session: pageSession(), sandbox: true, contextIsolation: true, plugins: true } });
    pageView.setBackgroundColor('#ffffff');
    const wc = pageView.webContents;
    // Link che aprirebbero una nuova finestra: nello stesso pannello.
    wc.setWindowOpenHandler(({ url: next }) => {
      if (/^https?:/i.test(next)) wc.loadURL(next);
      return { action: 'deny' };
    });
    for (const ev of ['page-title-updated', 'did-navigate', 'did-navigate-in-page']) wc.on(ev, sendPageInfo);
    wc.on('dom-ready', () => addPageKeyboard(wc));
    win.contentView.addChildView(pageView);
  }
  setPageBounds(rect);
  pageView.webContents.loadURL(u.toString()).catch(() => {});
}

function setPageBounds(rect) {
  if (!pageView || !rect) return;
  const r = (v) => Math.max(0, Math.round(Number(v) || 0));
  pageView.setBounds({ x: r(rect.x), y: r(rect.y), width: r(rect.width), height: r(rect.height) });
}

function closePage() {
  if (!pageView) return;
  if (win && !win.isDestroyed()) win.contentView.removeChildView(pageView);
  pageView.webContents.close();
  pageView = null;
}

function createWindow() {
  if (KIOSK) return createKioskWindow();
  const area = screen.getPrimaryDisplay().workArea;
  const saved = loadWindowState();
  const height = Math.max(MIN_HEIGHT, Math.min(saved.height || 640, area.height));
  const width = Math.round(height * (420 / 640));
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
    resizable: false, // le finestre trasparenti non si ridimensionano dai bordi: c'è la maniglia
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
  keepOnTop();
  win.setVisibleOnAllWorkspaces(true);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (devEnv('DEBUG') === '1') {
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`));
  }

  // Sempre in primo piano: alcuni sistemi lo tolgono quando un'altra finestra prende il fuoco.
  win.on('blur', keepOnTop);
  win.on('show', keepOnTop);
  win.on('always-on-top-changed', (_e, onTop) => { if (!onTop) setTimeout(keepOnTop, 100); });
  win.on('moved', saveWindowState);
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      hideAvatar();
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

function keepOnTop() {
  if (win && !win.isDestroyed() && win.isVisible()) win.setAlwaysOnTop(true, 'floating');
}

function showAvatar() {
  if (!win || win.isDestroyed()) return;
  win.showInactive();
  keepOnTop();
  updateTray();
}

function hideAvatar() {
  if (!win || win.isDestroyed()) return;
  win.hide();
  updateTray();
}

// Ridimensiona tenendo fermo l'angolo in alto a sinistra e le proporzioni della finestra.
function resizeAvatar(height) {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const h = Math.round(Math.max(MIN_HEIGHT, Math.min(height, area.height)));
  const w = Math.round(h * (b.width / b.height));
  if (h === b.height) return;
  // Su Linux una finestra non ridimensionabile ha dimensioni minime e massime bloccate.
  win.setResizable(true);
  win.setBounds({ x: b.x, y: b.y, width: w, height: h });
  win.setResizable(false);
  clearTimeout(resizeAvatar.saveTimer);
  resizeAvatar.saveTimer = setTimeout(saveWindowState, 400);
}

// ---------------------------------------------------------------- tray e menu

function trayIcon() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  return img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 22, height: 22 });
}

// Chiosco: niente nascondi, dimensioni, aggiornamenti o esci; in più la scelta dello sfondo e dell'orologio.
let kioskBackground = 'automatico';
let kioskBackgroundReal = 'stanza'; // lo sfondo che si vede davvero («automatico» risolto): le finestre lo riprendono
// Impostazioni ed editor riprendono lo sfondo di lei, sfocato dietro pannelli di vetro (renderer/vetro.js).
const glassQuery = () => (KIOSK ? { query: { kiosk: '1', sfondo: kioskBackgroundReal } } : {});
let kioskClock = 'digitale';
const CLOCKS = [
  ['digitale', 'Digitale'], ['analogico', 'Analogico'], ['flip', 'A palette'], ['neon', 'Neon'],
  ['parole', 'A parole'], ['nascosto', 'Nascosto'],
];
const BACKGROUNDS = [
  ['automatico', 'Automatico (Natale a dicembre)'], ['stanza', 'Stanza'], ['bosco', 'Bosco'], ['natale', 'Natale'],
  ['mare', 'Mare'], ['circuito', 'Circuito elettronico'], ['tinta', 'Tinta unita'],
];

// Spegne e riavvia il servizio di root del chiosco (installa_chiosco.sh, sistema.py): basta un file vuoto in richieste/.
// Si chiede da qui e non dal backend, così i pulsanti vanno anche se il backend è bloccato.
const KIOSK_REQUESTS = '/var/lib/sofia-chiosco/richieste';
function kioskPower(what) { // 'spegni' o 'riavvia'
  try {
    fs.writeFileSync(path.join(KIOSK_REQUESTS, what), '');
    console.log(`[chiosco] «${what}» chiesto dal menu`);
  } catch (e) {
    console.error(`[chiosco] «${what}» non riuscito:`, e.message);
  }
}

// Aggiornamento di sofIA in corso (lo scrive installa_chiosco.sh --aggiorna). Lo legge la grafica e non il backend,
// che durante l'installazione viene sostituito. Uno stato vecchio (spento a metà) non conta.
ipcMain.handle('sofia-update', () => {
  if (!KIOSK) return null;
  try {
    const s = JSON.parse(fs.readFileSync('/var/lib/sofia-chiosco/sofia.json', 'utf8'));
    return Date.now() / 1000 - s.aggiornato < 180 ? s : null;
  } catch {
    return null;
  }
});

function kioskMenuTemplate() {
  return [
    { label: 'Parla adesso', click: () => win.webContents.send('tray', 'wake') },
    { label: '📅 Calendario', click: () => win.webContents.send('tray', 'calendario') },
    { label: 'Scrivi un messaggio', click: () => { win.focus(); win.webContents.send('tray', 'text'); } },
    { label: 'Interrompi', click: () => win.webContents.send('tray', 'stop') },
    { type: 'separator' },
    {
      label: 'Sfondo',
      submenu: BACKGROUNDS.map(([name, label]) => ({
        label,
        type: 'radio',
        checked: kioskBackground === name,
        click: () => win.webContents.send('tray', `sfondo:${name}`),
      })),
    },
    {
      label: 'Orologio',
      submenu: CLOCKS.map(([name, label]) => ({
        label,
        type: 'radio',
        checked: kioskClock === name,
        click: () => win.webContents.send('tray', `orologio:${name}`),
      })),
    },
    {
      label: 'Microfono attivo',
      type: 'checkbox',
      checked: micOn,
      click: (item) => { micOn = item.checked; win.webContents.send('tray', micOn ? 'mic-on' : 'mic-off'); },
    },
    { type: 'separator' },
    { label: 'Ricarica avatar', click: () => win.webContents.reload() },
    { label: 'Personalizza avatar…', click: openEditor },
    { label: 'Impostazioni…', click: () => openSetup(false) },
    // Sotto cage il riquadro di GTK finisce in un angolo e la finestra della licenza non si chiuderebbe più:
    // le informazioni le mostra la pagina (renderer/kiosk.js).
    {
      label: 'Informazioni su sofIA…',
      click: () => win.webContents.send('kiosk-about', {
        version: app.getVersion(), author: AUTHOR, releases: RELEASES_PAGE, license: licenseText(),
      }),
    },
    // Il sottomenu fa da conferma: un tocco per sbaglio non spegne né riavvia.
    ...(fs.existsSync(KIOSK_REQUESTS) ? [['⟳ Riavvia', 'riavvia'], ['⏻ Spegni', 'spegni']] : []).map(([label, what]) => ({
      label,
      submenu: [
        { label: `Sì, ${what}`, click: () => kioskPower(what) },
        { label: 'Annulla', click: () => {} },
      ],
    })),
  ];
}

function buildKioskMenu() {
  return Menu.buildFromTemplate(kioskMenuTemplate());
}

// Sotto cage il menu nativo (GTK) non compare, tanto meno col dito: il chiosco lo disegna nella pagina
// (renderer/kiosk.js) con le stesse voci. Qui si passano le voci senza le funzioni e si eseguono per id.
let kioskMenuClicks = new Map();
function kioskMenuData() {
  kioskMenuClicks = new Map();
  const conv = (items, prefix) => items.map((it, i) => {
    if (it.type === 'separator') return { type: 'separator' };
    const id = `${prefix}${i}`;
    if (it.click) kioskMenuClicks.set(id, { click: it.click, type: it.type, checked: !!it.checked });
    return {
      id, label: it.label, type: it.type || 'normal', checked: !!it.checked,
      submenu: it.submenu ? conv(it.submenu, `${id}.`) : undefined,
    };
  });
  return conv(kioskMenuTemplate(), '');
}

function buildMenu() {
  if (KIOSK) return buildKioskMenu();
  const visible = win && !win.isDestroyed() && win.isVisible();
  return Menu.buildFromTemplate([
    { label: 'Parla adesso', click: () => { showAvatar(); win.webContents.send('tray', 'wake'); } },
    { label: 'Scrivi un messaggio', click: () => { showAvatar(); win.focus(); win.webContents.send('tray', 'text'); } },
    { label: 'Interrompi', click: () => win.webContents.send('tray', 'stop') },
    { type: 'separator' },
    visible ? { label: 'Nascondi', click: hideAvatar } : { label: 'Mostra', click: showAvatar },
    {
      label: 'Microfono attivo',
      type: 'checkbox',
      checked: micOn,
      click: (item) => { micOn = item.checked; win.webContents.send('tray', micOn ? 'mic-on' : 'mic-off'); },
    },
    { label: 'Dimensione originale', click: () => resizeAvatar(640) },
    { label: 'Ricarica avatar', click: () => win.webContents.reload() },
    { label: 'Personalizza avatar…', click: openEditor },
    { label: 'Impostazioni…', click: () => openSetup(false) },
    { label: 'Controlla aggiornamenti…', click: () => checkForUpdates(true) },
    { label: 'Informazioni su sofIA…', click: showAbout },
    { type: 'separator' },
    { label: 'Esci', click: () => { quitting = true; app.quit(); } },
  ]);
}

// ---------------------------------------------------------------- informazioni e licenza

const AUTHOR = 'ProgettiSpicci';

async function showAbout() {
  const opts = {
    type: 'info',
    title: 'Informazioni su sofIA',
    message: `sofIA ${app.getVersion()}`,
    detail: `Assistente vocale con avatar 3D.\n\nAutore: ${AUTHOR}\n` +
      'Rilasciata con licenza GNU GPL versione 3 o successiva: puoi usarla, studiarla, modificarla e ' +
      'ridistribuirla, purché chi la ridistribuisce dia anche il codice sorgente con la stessa licenza. ' +
      'Non c\'è alcuna garanzia.',
    buttons: ['Leggi i termini di rilascio', 'Novità e versioni', 'Chiudi'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  };
  const parent = win && !win.isDestroyed() && win.isVisible() ? win : undefined;
  const { response } = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
  if (response === 0) showLicense();
  if (response === 1) shell.openExternal(RELEASES_PAGE);
}

let licenseWin = null;

function licenseText() {
  // Pacchetto: resources/LICENSE.txt; dai sorgenti: LICENSE nella cartella del progetto.
  for (const p of [path.join(process.resourcesPath || '', 'LICENSE.txt'), path.join(ROOT, 'LICENSE')]) {
    try { return fs.readFileSync(p, 'utf8'); } catch {}
  }
  return 'Licenza GNU GPL versione 3: https://www.gnu.org/licenses/gpl-3.0.html';
}

function showLicense() {
  if (licenseWin && !licenseWin.isDestroyed()) { licenseWin.show(); licenseWin.focus(); return; }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Termini di rilascio di sofIA</title>
<style>
  body { margin: 0; font: 14px system-ui, sans-serif; color: #2b2330; background: #fbf6f9; }
  header { padding: 16px 22px; background: #e0457b; color: #fff; }
  header h1 { margin: 0; font-size: 17px; } header p { margin: 4px 0 0; font-size: 13px; opacity: .9; }
  pre { margin: 0; padding: 18px 22px; font: 12.5px/1.45 ui-monospace, monospace; white-space: pre-wrap; user-select: text; }
</style></head><body>
<header><h1>sofIA ${esc(app.getVersion())} · ${AUTHOR}</h1>
<p>Licenza GNU General Public License, versione 3 o successiva (testo ufficiale in inglese)</p></header>
<pre>${esc(licenseText())}</pre></body></html>`;
  licenseWin = new BrowserWindow({
    width: 720, height: 640, title: 'Termini di rilascio di sofIA', autoHideMenuBar: true, backgroundColor: '#fbf6f9',
    icon: trayIcon(), webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
  });
  licenseWin.setMenu(null);
  licenseWin.on('closed', () => { licenseWin = null; });
  licenseWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

function updateTray() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildMenu());
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('sofIA');
  updateTray();
  tray.on('click', () => (win.isVisible() ? hideAvatar() : showAvatar()));
}

// ---------------------------------------------------------------- avvio automatico

// L'app installata e quella dai sorgenti hanno file diversi, così non si sovrascrivono a vicenda.
function linuxAutostartFile() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'autostart', PACKAGED ? 'sofia.desktop' : 'sofia-sorgenti.desktop');
}

// Versioni precedenti: anche dai sorgenti l'avvio automatico si chiamava sofia.desktop. Se punta ad avvia.sh
// lo rinomina, così l'app installata può usare quel nome.
function migrateAutostart() {
  if (!IS_LINUX || PACKAGED) return;
  const old = path.join(path.dirname(linuxAutostartFile()), 'sofia.desktop');
  try {
    if (fs.readFileSync(old, 'utf8').includes('avvia.sh') && !fs.existsSync(linuxAutostartFile())) {
      fs.renameSync(old, linuxAutostartFile());
    }
  } catch {}
}

function launcherCommand() {
  if (process.env.APPIMAGE) return [process.env.APPIMAGE]; // AppImage: il file scaricato
  if (PACKAGED) return [process.execPath]; // .deb / setup di Windows
  return IS_WIN ? [process.execPath, __dirname] : [path.join(ROOT, 'avvia.sh')];
}

// L'AppImage si monta in una cartella temporanea: l'icona va copiata in un posto stabile.
function autostartIcon() {
  if (!PACKAGED) return path.join(__dirname, 'assets', 'icon-512.png');
  const dest = path.join(DATA_DIR, 'icon.png');
  try {
    fs.copyFileSync(path.join(process.resourcesPath, 'icon.png'), dest);
    return dest;
  } catch {
    return 'sofia';
  }
}

function getAutostart() {
  if (IS_LINUX) return fs.existsSync(linuxAutostartFile());
  const [exe, ...args] = launcherCommand();
  return app.getLoginItemSettings({ path: exe, args }).openAtLogin;
}

function setAutostart(enabled) {
  if (!IS_LINUX) {
    const [exe, ...args] = launcherCommand();
    app.setLoginItemSettings({ openAtLogin: enabled, path: exe, args });
    return;
  }
  const file = linuxAutostartFile();
  if (!enabled) {
    fs.rmSync(file, { force: true });
    return;
  }
  const q = (s) => `"${s.replace(/(["`$\\])/g, '\\$1')}"`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    '[Desktop Entry]', 'Type=Application', 'Name=sofIA', 'Comment=Assistente vocale con avatar 3D',
    `Exec=${launcherCommand().map(q).join(' ')}`,
    `Icon=${autostartIcon()}`,
    'Terminal=false', 'X-GNOME-Autostart-enabled=true', 'X-GNOME-Autostart-Delay=5', '',
  ].join('\n'));
}

// ---------------------------------------------------------------- procedura guidata

function hasAvatar() {
  try {
    return fs.readdirSync(AVATAR_DIR).some((f) => f.toLowerCase().endsWith('.vrm'));
  } catch {
    return false;
  }
}

const isConfigured = () => fs.existsSync(path.join(DATA_DIR, 'config.yaml')) && hasAvatar();

function openSetup(firstRun) {
  if (setupWin && !setupWin.isDestroyed()) {
    setupWin.show();
    setupWin.focus();
    return;
  }
  setupWin = new BrowserWindow({
    width: 720,
    height: 660,
    minWidth: 620,
    minHeight: 600,
    title: firstRun ? 'Benvenuto in sofIA' : 'sofIA: impostazioni',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#fbf7fa',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload-setup.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  setupWin.removeMenu();
  setupWin.setupMode = firstRun ? 'first-run' : 'settings';
  setupWin.unlocked = firstRun || !hasPassword();
  setupWin.loadFile(path.join(__dirname, 'renderer', 'setup.html'), glassQuery());
  setupWin.once('ready-to-show', () => setupWin.show());
  setupWin.on('closed', () => {
    setupWin = null;
    telefono.stop();
    // Primo avvio chiuso senza finire: se manca la configurazione non c'è niente da mostrare.
    if (firstRun && !win && !quitting) app.quit();
  });
}

// ---------------------------------------------------------------- password delle Impostazioni
// Facoltativa: chi apre le Impostazioni deve scriverla. Ne resta solo l'impronta (scrypt con sale), accanto ai
// dati di Electron. Dimenticata? Si cancella il file (dal chiosco: via SSH) e le Impostazioni tornano libere.
const crypto = require('crypto');
// Chiosco: come mostrare il meteo (la scheda in alto, il meteo disegnato sulla scena o tutti e due) e se e quando
// sofIA va a dormire. Le legge la scena (kiosk-prefs) e le cambiano le Impostazioni.
const KIOSK_PREFS_DEFAULT = { meteo: 'entrambi', nanna: true, ora: '23:00' };
const kioskPrefsFile = () => path.join(app.getPath('userData'), 'chiosco.json');
function kioskPrefs() {
  let p = {};
  try { p = JSON.parse(fs.readFileSync(kioskPrefsFile(), 'utf8')); } catch {}
  return cleanKioskPrefs({ ...KIOSK_PREFS_DEFAULT, ...p });
}
function cleanKioskPrefs(p) {
  return {
    meteo: ['scheda', 'grafico', 'entrambi'].includes(p?.meteo) ? p.meteo : KIOSK_PREFS_DEFAULT.meteo,
    nanna: p?.nanna !== false,
    ora: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(p?.ora)) ? String(p.ora) : KIOSK_PREFS_DEFAULT.ora,
  };
}
function saveKioskPrefs(p) {
  const clean = cleanKioskPrefs(p);
  fs.writeFileSync(kioskPrefsFile(), JSON.stringify(clean));
  if (win && !win.isDestroyed()) win.webContents.send('kiosk-prefs', clean);
}
ipcMain.handle('kiosk-prefs', (e) => (fromAvatar(e) ? kioskPrefs() : null));

const passwordFile = () => path.join(app.getPath('userData'), 'impostazioni-password.json');
function hasPassword() {
  try {
    const p = JSON.parse(fs.readFileSync(passwordFile(), 'utf8'));
    return typeof p.salt === 'string' && typeof p.hash === 'string';
  } catch {
    return false;
  }
}
function setPassword(pw) {
  if (pw === null) { fs.rmSync(passwordFile(), { force: true }); return; }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32);
  fs.writeFileSync(passwordFile(), JSON.stringify({ salt: salt.toString('hex'), hash: hash.toString('hex') }), { mode: 0o600 });
}
function checkPassword(pw) {
  try {
    const p = JSON.parse(fs.readFileSync(passwordFile(), 'utf8'));
    const want = Buffer.from(p.hash, 'hex');
    const got = crypto.scryptSync(String(pw), Buffer.from(p.salt, 'hex'), want.length);
    return crypto.timingSafeEqual(want, got);
  } catch {
    return false;
  }
}

function senderIsSetup(e) {
  return setupWin && !setupWin.isDestroyed() && e.sender === setupWin.webContents;
}

function setupHandle(channel, fn, { locked = false } = {}) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!senderIsSetup(e)) throw new Error('non consentito');
    if (!locked && !setupWin.unlocked) throw new Error('Impostazioni protette da password');
    return fn(e, ...args);
  });
}

// Con la password la finestra parte bloccata: finché non la sblocca qui, nessun'altra richiesta passa.
setupHandle('setup:lock-state', () => ({ locked: !setupWin.unlocked, kiosk: KIOSK }), { locked: true });
setupHandle('setup:unlock', async (_e, pw) => {
  if (checkPassword(pw)) { setupWin.unlocked = true; return true; }
  await new Promise((r) => setTimeout(r, 800)); // niente tentativi a raffica
  return false;
}, { locked: true });

setupHandle('setup:info', async () => {
  const profile = JSON.parse(await runBackendTool(['profile']));
  return {
    ...profile, mode: setupWin.setupMode, autostart: getAutostart(), platform: process.platform, dataDir: DATA_DIR,
    kiosk: KIOSK, has_password: hasPassword(), kiosk_prefs: KIOSK ? kioskPrefs() : null,
  };
});

setupHandle('setup:pick-model', async () => {
  const r = await dialog.showOpenDialog(setupWin, {
    title: 'Scegli un modello VRM',
    filters: [{ name: 'Modelli VRM', extensions: ['vrm'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const file = r.filePaths[0];
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(4);
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== 'glTF') throw new Error('Il file scelto non è un modello VRM valido.');
  return file;
});

setupHandle('setup:verify-key', async (_e, key) => {
  if (typeof key !== 'string') throw new Error('chiave non valida');
  return JSON.parse(await runBackendTool(['verify-key'], key));
});

setupHandle('setup:verify-ha', async (_e, opts) => {
  const req = { url: String(opts?.url || ''), token: String(opts?.token || '') }; // token vuoto = quello salvato
  return JSON.parse(await runBackendTool(['verify-ha'], JSON.stringify(req)));
});

// Cervello: elenco dei modelli (OpenAI o server locale) e prova di un modello. Chiavi sempre su stdin.
const PROVIDERS = ['claude', 'openai', 'local'];
const brainRequest = (opts) => ({
  provider: PROVIDERS.includes(opts?.provider) ? opts.provider : '',
  key: String(opts?.key || ''),
  url: String(opts?.url || ''),
  model: String(opts?.model || ''),
});
setupHandle('setup:list-models', async (_e, opts) => JSON.parse(await runBackendTool(['list-models'], JSON.stringify(brainRequest(opts)))));
setupHandle('setup:test-model', async (_e, opts) => JSON.parse(await runBackendTool(['test-model'], JSON.stringify(brainRequest(opts)))));

const KEYS_PAGES = {
  claude: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
};
setupHandle('setup:open-keys-page', (_e, provider) => shell.openExternal(KEYS_PAGES[provider] || KEYS_PAGES.claude));

setupHandle('setup:run', async (e, opts) => {
  const req = {
    name: String(opts.name || ''),
    avatar: String(opts.avatar || ''),
    model: String(opts.model || ''),
    voice: String(opts.voice || ''),
  };
  if (typeof opts.key === 'string') req.key = opts.key; // assente = mantieni la chiave salvata
  const brain = opts.brain;
  if (brain && typeof brain === 'object' && PROVIDERS.includes(brain.provider)) {
    req.brain = { provider: brain.provider, model: String(brain.model || ''), url: String(brain.url || '') };
    if (typeof brain.key === 'string') req.brain.key = brain.key; // assente = mantieni la chiave di OpenAI
  }
  if (opts.network && typeof opts.network === 'object') {
    req.network = { enabled: !!opts.network.enabled, name: String(opts.network.name || ''), code: String(opts.network.code || '') };
  }
  if (Array.isArray(opts.calendars)) {
    req.calendars = opts.calendars.slice(0, 20).map((c) => ({ name: String(c?.name || ''), url: String(c?.url || '') }));
  }
  const ha = opts.homeAssistant;
  if (ha && typeof ha === 'object') {
    req.home_assistant = { enabled: !!ha.enabled, url: String(ha.url || '') };
    if (typeof ha.token === 'string') req.home_assistant.token = ha.token; // assente = mantieni il token
  }
  const send = (ev) => { if (!e.sender.isDestroyed()) e.sender.send('setup:event', ev); };
  let result = null;
  try {
    await runBackendTool(['setup'], JSON.stringify(req), (line) => {
      let ev;
      try { ev = JSON.parse(line); } catch { ev = { event: 'log', text: line }; }
      if (ev.event === 'done' || ev.event === 'error') result = ev;
      send(ev);
    });
  } catch (err) {
    if (!result) send({ event: 'error', message: err.message });
    return { ok: false };
  }
  try {
    setAutostart(!!opts.autostart);
  } catch (err) {
    send({ event: 'log', text: `Avvio automatico non impostato: ${err.message}` });
  }
  // Password: { enabled: false } la toglie, { enabled: true, value } la cambia, senza value resta quella che c'è.
  const pw = opts.password;
  if (pw && typeof pw === 'object' && result?.event === 'done') {
    try {
      if (!pw.enabled) setPassword(null);
      else if (typeof pw.value === 'string' && pw.value.length >= 4) setPassword(pw.value);
    } catch (err) {
      send({ event: 'log', text: `Password delle Impostazioni non salvata: ${err.message}` });
    }
  }
  if (KIOSK && opts.kioskPrefs && typeof opts.kioskPrefs === 'object' && result?.event === 'done') {
    try {
      saveKioskPrefs(opts.kioskPrefs);
    } catch (err) {
      send({ event: 'log', text: `Preferenze del chiosco non salvate: ${err.message}` });
    }
  }
  return { ok: result?.event === 'done' };
});

// Chiosco: un campo scritto dal telefono (codice QR). Il testo arriva alla procedura come evento «phone-value».
setupHandle('setup:phone-start', async (e, opts) => {
  if (!KIOSK) throw new Error('solo nel chiosco');
  const send = (ev) => { if (!e.sender.isDestroyed()) e.sender.send('setup:event', ev); };
  return telefono.start(
    { label: String(opts?.label || ''), secret: !!opts?.secret },
    (value) => send({ event: 'phone-value', value }),
    () => send({ event: 'phone-closed' }),
  );
});
setupHandle('setup:phone-stop', () => telefono.stop());

setupHandle('setup:finish', async () => {
  const mode = setupWin.setupMode;
  setupWin.destroy();
  setupWin = null;
  if (!isConfigured()) {
    if (!win) app.quit();
    return;
  }
  if (mode === 'first-run' || !win) {
    startApp();
  } else {
    // Nuove impostazioni: riavvia il backend (nome, voce, chiave) e ricarica l'avatar.
    await stopBackend();
    startBackend();
    win.webContents.reload();
    showAvatar();
  }
});

// ---------------------------------------------------------------- editor dell'avatar

let editorWin = null;

function openEditor() {
  if (editorWin && !editorWin.isDestroyed()) {
    editorWin.show();
    editorWin.focus();
    return;
  }
  editorWin = new BrowserWindow({
    width: 980,
    height: 680,
    minWidth: 760,
    minHeight: 520,
    title: "Editor dell'avatar",
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload-editor.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  editorWin.removeMenu();
  editorWin.loadFile(path.join(__dirname, 'renderer', 'editor.html'), glassQuery());
  editorWin.once('ready-to-show', () => editorWin.show());
  editorWin.on('closed', () => { editorWin = null; });
}

function editorHandle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!editorWin || editorWin.isDestroyed() || e.sender !== editorWin.webContents) throw new Error('non consentito');
    return fn(e, ...args);
  });
}

editorHandle('editor:info', () => {
  const model = currentModel();
  return { model, name: model ? path.basename(model) : '', look: readLook(model), kiosk: KIOSK };
});

editorHandle('editor:read-model', () => {
  const model = currentModel();
  if (!model) throw new Error('nessun modello');
  const buf = fs.readFileSync(model);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

// Salva il look accanto al modello: solo i campi previsti, con valori controllati (il renderer li normalizza di nuovo).
function saveLook(look) {
  const model = currentModel();
  if (!model) throw new Error('nessun modello');
  const clean = { colors: {}, head: 1, smile: 0 };
  for (const [k, v] of Object.entries(look?.colors || {})) {
    if (typeof k === 'string' && k.length <= 120 && /^#[0-9a-f]{6}$/i.test(v)) clean.colors[k] = v;
  }
  const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  clean.head = num(look?.head, 0.8, 1.3, 1);
  clean.smile = num(look?.smile, 0, 0.5, 0);
  const pick = (v, allowed) => (allowed.includes(v) ? v : '');
  clean.ears = pick(look?.ears, ['cat', 'fox', 'bunny', 'bear']);
  clean.tail = pick(look?.tail, ['cat', 'fox']);
  clean.horns = pick(look?.horns, ['devil']);
  clean.extraColor = /^#[0-9a-f]{6}$/i.test(look?.extraColor) ? look.extraColor : '#e8a05c';
  clean.accessori = look?.accessori !== false;
  fs.writeFileSync(lookFile(model), JSON.stringify(clean, null, 1));
}

editorHandle('editor:save', (_e, look) => {
  saveLook(look);
  if (win && !win.isDestroyed()) win.webContents.reload(); // l'avatar riparte col nuovo aspetto
  return true;
});

// ---------------------------------------------------------------- IPC dell'avatar

function fromAvatar(e) {
  return win && !win.isDestroyed() && e.sender === win.webContents;
}

function currentModel() {
  try {
    const files = fs.readdirSync(AVATAR_DIR).filter((f) => f.toLowerCase().endsWith('.vrm')).sort();
    if (files.length) return path.join(AVATAR_DIR, files[0]);
  } catch {}
  return null;
}

// Aspetto personalizzato con l'editor: JSON accanto al modello (il .vrm non viene toccato).
const lookFile = (model) => `${model}.look.json`;

function readLook(model) {
  if (!model) return null;
  try {
    return JSON.parse(fs.readFileSync(lookFile(model), 'utf8'));
  } catch {
    return null;
  }
}

ipcMain.handle('get-config', () => {
  const model = currentModel();
  return { wsUrl: WS_URL, model, look: readLook(model), platform: process.platform, kiosk: KIOSK };
});

ipcMain.handle('read-model', (_e, file) => {
  // Legge solo file .vrm (il renderer non ha accesso al filesystem).
  if (typeof file !== 'string' || !file.toLowerCase().endsWith('.vrm')) throw new Error('File non valido');
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('import-model', (_e, name, data) => {
  // Modello trascinato sulla finestra: lo copia nella cartella degli avatar e lo rende quello predefinito.
  if (typeof name !== 'string' || !name.toLowerCase().endsWith('.vrm')) throw new Error('Serve un file .vrm');
  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  for (const f of fs.readdirSync(AVATAR_DIR)) {
    if (f.toLowerCase().endsWith('.vrm')) fs.renameSync(path.join(AVATAR_DIR, f), path.join(AVATAR_DIR, f + '.bak'));
  }
  const dest = path.join(AVATAR_DIR, path.basename(name));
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

ipcMain.on('move-by', (e, dx, dy) => {
  if (!fromAvatar(e)) return;
  const [x, y] = win.getPosition();
  win.setPosition(Math.round(x + dx), Math.round(y + dy));
});

// Maniglia nell'angolo: dh = pixel in più (o in meno) di altezza. Ctrl+rotellina: factor.
ipcMain.on('resize-by', (e, dh) => {
  if (!fromAvatar(e) || !Number.isFinite(dh)) return;
  resizeAvatar(win.getBounds().height + dh);
});
ipcMain.on('resize-scale', (e, factor) => {
  if (!fromAvatar(e) || !Number.isFinite(factor) || factor <= 0) return;
  resizeAvatar(win.getBounds().height * factor);
});

ipcMain.on('ignore-mouse', (e, ignore) => {
  // Click-through sulle zone trasparenti: "forward" funziona solo su Windows/macOS.
  if (!fromAvatar(e) || IS_LINUX) return;
  win.setIgnoreMouseEvents(!!ignore, { forward: true });
});

ipcMain.on('context-menu', (e) => { if (fromAvatar(e)) buildMenu().popup({ window: win }); });
// Chiosco: un documento creato da sofIA (sempre in ~/Documenti) da scaricare sul telefono col codice QR.
ipcMain.handle('doc-qr', async (e, file) => {
  if (!fromAvatar(e) || !KIOSK) throw new Error('non consentito');
  const docs = fs.realpathSync(path.join(os.homedir(), 'Documenti'));
  const real = fs.realpathSync(String(file));
  if (!real.startsWith(docs + path.sep) || !fs.statSync(real).isFile()) throw new Error('file non consentito');
  return telefono.offerFile(real);
});
ipcMain.on('doc-qr-stop', (e) => { if (fromAvatar(e)) telefono.stopOffer(); });
// Chiosco: «Guarda» nella scheda del documento: il PDF (o la pagina HTML) nel pannello accanto a lei.
ipcMain.on('doc-show', (e, file, rect) => {
  if (!fromAvatar(e) || !KIOSK) return;
  try {
    const docs = fs.realpathSync(path.join(os.homedir(), 'Documenti'));
    const real = fs.realpathSync(String(file));
    if (!real.startsWith(docs + path.sep) || !/\.(pdf|html?)$/i.test(real)) return;
    // PDF adattato alla larghezza del pannello e senza barra (stampa e download qui non servono: c'è il QR).
    const view = /\.pdf$/i.test(real) ? '#toolbar=0&view=FitH' : '';
    openPage(require('url').pathToFileURL(real).toString() + view, rect, true);
  } catch {}
});
ipcMain.handle('kiosk-menu', (e) => (fromAvatar(e) && KIOSK ? kioskMenuData() : []));
ipcMain.on('kiosk-menu-click', (e, id) => {
  const item = fromAvatar(e) && KIOSK && kioskMenuClicks.get(String(id));
  if (!item) return;
  item.click({ checked: item.type === 'checkbox' ? !item.checked : true });
});
ipcMain.on('panel-page', (e, url, rect) => { if (fromAvatar(e) && KIOSK) openPage(String(url), rect); });
ipcMain.on('panel-bounds', (e, rect) => { if (fromAvatar(e)) setPageBounds(rect); });
ipcMain.on('panel-back', (e) => { if (fromAvatar(e) && pageView?.webContents.navigationHistory.canGoBack()) pageView.webContents.navigationHistory.goBack(); });
ipcMain.on('panel-close', (e) => { if (fromAvatar(e)) closePage(); });
ipcMain.on('background-changed', (e, name, real) => {
  if (!fromAvatar(e)) return;
  kioskBackground = String(name);
  kioskBackgroundReal = /^[a-z]+$/.test(String(real)) ? String(real) : 'stanza';
});
// Look cambiato a voce: l'avatar l'ha già applicato, qui si salva (niente ricarica).
ipcMain.on('look-save', (e, look) => {
  if (!fromAvatar(e)) return;
  try {
    saveLook(look);
  } catch (err) {
    console.error('Impossibile salvare il look:', err.message);
  }
});
ipcMain.on('clock-changed', (e, name) => { if (fromAvatar(e)) kioskClock = String(name); });
ipcMain.on('mic-state', (e, on) => { if (fromAvatar(e)) micOn = !!on; });

ipcMain.on('focus-input', (e) => {
  if (!fromAvatar(e)) return;
  win.show();
  win.focus();
});

// ---------------------------------------------------------------- avvio

// Stato degli aggiornamenti: suggerimento dell'icona nella tray e barra nella taskbar (progress 0-1, 2 = indefinita).
function setUpdateStatus(text, progress) {
  if (tray && !tray.isDestroyed()) tray.setToolTip(text ? `sofIA: ${text}` : 'sofIA');
  if (win && !win.isDestroyed()) win.setProgressBar(text ? progress ?? 2 : -1);
}

let updatesStarted = false;

function startApp() {
  startBackend();
  if (!win) createWindow();
  if (KIOSK) return; // niente tray né aggiornamenti automatici: il chiosco lo aggiorna il suo script
  if (!tray) createTray();
  if (!updatesStarted) {
    updatesStarted = true;
    initUpdates({
      getWin: () => win,
      setStatus: setUpdateStatus,
      beforeInstall: async () => { quitting = true; await stopBackend(); },
    });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    migrateAutostart();
    if (!isConfigured()) {
      openSetup(true); // primo avvio: chiave, avatar, voce, nome, avvio automatico
      return;
    }
    // Piccolo ritardo: su Linux evita lo sfondo nero delle finestre trasparenti.
    setTimeout(startApp, IS_LINUX && !KIOSK ? 400 : 0);
  });
  app.on('second-instance', () => {
    if (setupWin && !setupWin.isDestroyed()) setupWin.focus();
    else showAvatar();
  });
  app.on('before-quit', () => {
    quitting = true;
    clearInterval(cursorTimer);
    saveWindowState();
    stopBackend();
  });
  app.on('window-all-closed', () => {});
}
