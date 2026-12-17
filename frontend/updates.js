// Aggiornamenti: controlla le Release di GitHub e, se c'è una versione nuova, chiede se aggiornare.
//
// - App installata (setup di Windows, AppImage, .deb): electron-updater scarica il pacchetto e lo
//   installa (sul .deb chiede la password), poi riavvia sofIA.
// - Dai sorgenti (git clone): `git pull` e poi l'installer dai sorgenti, che aggiorna le librerie.
//
// Le beta (versioni con "-", es. 0.2.0-beta.1) le riceve solo chi ha già una beta.
const { app, dialog, shell, net, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const semver = require('semver');

const OWNER = 'danielecorte';
const REPO = 'sofia';
const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases`;
const FIRST_CHECK_MS = 30 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;
const ROOT = path.resolve(__dirname, '..');

let ctx = null; // { getWin, setStatus, beforeInstall }
let updater = null;
let busy = false;
let manualCheck = false;

const stateFile = () => path.join(app.getPath('userData'), 'updates.json');

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return {};
  }
}

function saveState(patch) {
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ ...loadState(), ...patch }));
  } catch (e) {
    console.error('[aggiornamenti] stato non salvato:', e.message);
  }
}

function parent() {
  const w = ctx?.getWin();
  return w && !w.isDestroyed() && w.isVisible() ? w : undefined;
}

function message(opts) {
  const w = parent();
  return w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts);
}

function notesText(notes) {
  if (Array.isArray(notes)) notes = notes.map((n) => n.note || '').join('\n');
  const text = String(notes || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > 700 ? text.slice(0, 700) + '…' : text;
}

// Chiede cosa fare. Restituisce 'update', 'later' o 'skip'.
async function ask(version, notes, howTo) {
  const { response } = await message({
    type: 'info',
    title: 'Aggiornamento di sofIA',
    message: `È disponibile sofIA ${version}. Vuoi aggiornare?`,
    detail: `Hai la versione ${app.getVersion()}. ${howTo}` + (notes ? `\n\nNovità:\n${notes}` : ''),
    buttons: ['Aggiorna', 'Più tardi', 'Salta questa versione'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return ['update', 'later', 'skip'][response];
}

function shouldAsk(version) {
  return manualCheck || loadState().skip !== version;
}

async function upToDate() {
  if (manualCheck) await message({ type: 'info', title: 'sofIA', message: `Hai già l'ultima versione (${app.getVersion()}).` });
}

async function failed(err) {
  console.error('[aggiornamenti]', err?.message || err);
  if (!manualCheck) return;
  await message({
    type: 'warning',
    title: 'sofIA',
    message: 'Non riesco a controllare gli aggiornamenti.',
    detail: `${err?.message || err}\n\nPuoi scaricare l'ultima versione da ${RELEASES_PAGE}`,
  });
}

// ---------------------------------------------------------------- finestra di avanzamento

// Una finestrella sempre in primo piano con barra, percentuale, MB, velocità e tempo che manca.
// Se la chiudi il download continua (lo stato resta anche nel suggerimento dell'icona nella tray).
let progressWin = null;

const PROGRESS_HTML = `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  body { margin: 0; padding: 18px 20px; font: 14px system-ui, sans-serif; color: #2b2330; background: #fbf6f9; user-select: none; }
  h1 { font-size: 15px; margin: 0 0 12px; }
  .bar { height: 10px; border-radius: 5px; background: #eadbe4; overflow: hidden; }
  .fill { height: 100%; width: 0; background: #e0457b; border-radius: 5px; transition: width .3s; }
  .fill.indef { width: 30%; animation: indef 1.2s ease-in-out infinite; }
  @keyframes indef { 0% { margin-left: -30%; } 100% { margin-left: 100%; } }
  .row { display: flex; justify-content: space-between; margin-top: 8px; color: #6b5d66; font-size: 13px; }
  #pct { font-weight: 600; color: #2b2330; }
</style></head><body>
<h1 id="title">Aggiornamento di sofIA</h1>
<div class="bar"><div id="fill" class="fill indef"></div></div>
<div class="row"><span id="pct"></span><span id="detail">Mi collego…</span></div>
</body></html>`;

function mb(bytes) {
  return (bytes / 1048576).toLocaleString('it-IT', { maximumFractionDigits: bytes < 10485760 ? 1 : 0 });
}

function eta(seconds) {
  if (!isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `ancora ${Math.max(1, Math.round(seconds / 5) * 5)} s`;
  const m = Math.round(seconds / 60);
  return m === 1 ? 'ancora circa 1 minuto' : `ancora circa ${m} minuti`;
}

function showProgress(title) {
  if (!progressWin || progressWin.isDestroyed()) {
    progressWin = new BrowserWindow({
      width: 420, height: 100, useContentSize: true, resizable: false, minimizable: true, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, show: false, title: 'Aggiornamento di sofIA', autoHideMenuBar: true,
      backgroundColor: '#fbf6f9', webPreferences: { sandbox: true, contextIsolation: true, javascript: true },
    });
    progressWin.setMenu(null);
    progressWin.on('closed', () => { progressWin = null; });
    progressWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PROGRESS_HTML));
    progressWin.once('ready-to-show', () => progressWin?.show());
  }
  setProgress({ title });
}

// fields: { title, percent (0-100, assente = indefinita), detail, pct }
function setProgress(fields) {
  const w = progressWin;
  if (!w || w.isDestroyed()) return;
  const js = `(() => { const f = ${JSON.stringify(fields)}; const $ = (i) => document.getElementById(i);
    if (f.title !== undefined) $('title').textContent = f.title;
    if (f.detail !== undefined) $('detail').textContent = f.detail;
    if (f.pct !== undefined) $('pct').textContent = f.pct;
    if (f.percent !== undefined) { $('fill').classList.toggle('indef', f.percent === null); $('fill').style.width = f.percent === null ? '' : f.percent + '%'; }
  })()`;
  const run = () => !w.isDestroyed() && w.webContents.executeJavaScript(js).catch(() => {});
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', run);
  else run();
}

function hideProgress() {
  if (progressWin && !progressWin.isDestroyed()) progressWin.destroy();
  progressWin = null;
}

// ---------------------------------------------------------------- app installata

function packagedUpdater() {
  if (updater) return updater;
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = false; // prima si chiede
  updater.autoInstallOnAppQuit = false;
  updater.logger = { info: () => {}, warn: console.warn, error: console.error, debug: () => {} };

  updater.on('update-available', async (info) => {
    if (!shouldAsk(info.version)) return;
    const how = process.platform === 'linux' && !process.env.APPIMAGE
      ? 'Scarico il pacchetto e lo installo: ti verrà chiesta la password del computer.'
      : 'Scarico il pacchetto, lo installo e riavvio sofIA.';
    const choice = await ask(info.version, notesText(info.releaseNotes), how);
    if (choice === 'skip') saveState({ skip: info.version });
    if (choice !== 'update') return;
    busy = true;
    ctx.setStatus(`Scarico sofIA ${info.version}…`, 0);
    showProgress(`Scarico sofIA ${info.version}`);
    updater.downloadUpdate().catch(async (e) => {
      busy = false;
      ctx.setStatus(null);
      hideProgress();
      manualCheck = true; // l'utente ha chiesto di aggiornare: l'errore va mostrato
      await failed(e);
    });
  });
  updater.on('update-not-available', () => upToDate());
  updater.on('download-progress', (p) => {
    const pct = Math.floor(p.percent);
    ctx.setStatus(`Scarico l'aggiornamento: ${pct}%`, p.percent / 100);
    const speed = p.bytesPerSecond > 0 ? `${mb(p.bytesPerSecond)} MB/s` : '';
    const left = p.bytesPerSecond > 0 ? eta((p.total - p.transferred) / p.bytesPerSecond) : '';
    setProgress({
      percent: Math.min(100, p.percent),
      pct: `${pct}%`,
      detail: [`${mb(p.transferred)} di ${mb(p.total)} MB`, speed, left].filter(Boolean).join(' · '),
    });
  });
  updater.on('update-downloaded', async (info) => {
    ctx.setStatus(null);
    hideProgress(); // sta sempre in primo piano: coprirebbe la domanda qui sotto
    await message({
      type: 'info',
      title: 'sofIA',
      message: `sofIA ${info.version} è pronta.`,
      detail: 'Chiudo sofIA, installo l\'aggiornamento e la riapro.',
      buttons: ['Installa adesso'],
      noLink: true,
    });
    showProgress(`Installo sofIA ${info.version}`);
    setProgress({ detail: process.platform === 'linux' && !process.env.APPIMAGE
      ? 'Ti verrà chiesta la password del computer…' : 'Chiudo sofIA e la riapro aggiornata…' });
    await ctx.beforeInstall(); // ferma il backend: su Windows i suoi file devono essere liberi
    setImmediate(() => updater.quitAndInstall(true, true)); // silenzioso, poi riapre l'app
  });
  // Gli errori arrivano anche come promesse rifiutate (checkForUpdates, downloadUpdate): li gestiscono loro.
  updater.on('error', (e) => console.error('[aggiornamenti]', e?.message || e));
  return updater;
}

// ---------------------------------------------------------------- dai sorgenti

function git(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: ROOT, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split('\n').pop()));
      else resolve(stdout.trim());
    });
  });
}

async function latestRelease() {
  const res = await net.fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases?per_page=20`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sofIA-updater' },
  });
  if (!res.ok) throw new Error(`GitHub ha risposto ${res.status}`);
  const current = app.getVersion();
  const betas = !!semver.prerelease(current);
  return (await res.json())
    // Solo le release del PC (v…): quelle del chiosco (chiosco-v…) sono un'altra edizione.
    .filter((r) => !r.draft && /^v\d/.test(r.tag_name) && (betas || !r.prerelease))
    .map((r) => ({ ...r, version: semver.valid(semver.coerce(r.tag_name, { includePrerelease: true })) }))
    .filter((r) => r.version)
    .sort((a, b) => semver.rcompare(a.version, b.version))[0];
}

async function sourceUpdate(release) {
  // Solo se la cartella è un clone pulito: modifiche locali non vanno mai toccate.
  let dirty = '';
  try {
    await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    dirty = await git(['status', '--porcelain', '--untracked-files=no']);
  } catch (e) {
    dirty = 'no-git';
  }
  if (dirty) {
    await message({
      type: 'info',
      title: 'sofIA',
      message: 'Aggiorna a mano i sorgenti.',
      detail: dirty === 'no-git'
        ? `La cartella non è un clone git collegato a GitHub. Scarica la nuova versione da ${RELEASES_PAGE}`
        : 'Ci sono file modificati nella cartella del progetto: non li tocco. Usa «git pull» e poi ./installa.sh (Windows: installa.bat).',
    });
    return;
  }
  ctx.setStatus('Scarico i sorgenti aggiornati…', 2);
  showProgress(`Scarico sofIA ${release.tag_name}`);
  setProgress({ detail: 'Scarico i sorgenti (git pull)…' });
  try {
    await git(['pull', '--ff-only']);
  } catch (e) {
    ctx.setStatus(null);
    hideProgress();
    manualCheck = true;
    await failed(e);
    return;
  }
  ctx.setStatus(null);
  hideProgress();
  await message({
    type: 'info',
    title: 'sofIA',
    message: `Sorgenti aggiornati a ${release.tag_name}.`,
    detail: 'Ora si apre l\'installer per aggiornare le librerie: alla fine premi «Avvia sofIA».',
    buttons: ['Continua'],
    noLink: true,
  });
  const py = process.platform === 'win32' ? 'python' : 'python3';
  spawn(py, [path.join(ROOT, 'installer', 'installa_gui.py')], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref();
  await ctx.beforeInstall();
  app.quit();
}

async function checkSources() {
  const release = await latestRelease();
  if (!release || !semver.gt(release.version, app.getVersion())) return upToDate();
  if (!shouldAsk(release.version)) return;
  const choice = await ask(release.version, notesText(release.body), 'Scarico i sorgenti nuovi (git pull) e aggiorno le librerie.');
  if (choice === 'skip') saveState({ skip: release.version });
  if (choice === 'update') await sourceUpdate(release);
}

// ---------------------------------------------------------------- API

async function checkForUpdates(manual = false) {
  if (busy) {
    if (manual) await message({ type: 'info', title: 'sofIA', message: 'Sto già aggiornando sofIA.' });
    return;
  }
  manualCheck = manual;
  try {
    if (!app.isPackaged) {
      busy = true;
      await checkSources();
    } else if (process.platform === 'linux' && !process.env.APPIMAGE
      && !fs.existsSync(path.join(process.resourcesPath, 'package-type'))) {
      await failed(new Error('questo tipo di pacchetto non si aggiorna da solo'));
    } else {
      await packagedUpdater().checkForUpdates();
    }
  } catch (e) {
    await failed(e);
  } finally {
    if (!app.isPackaged) busy = false;
  }
}

function initUpdates(options) {
  ctx = options;
  if (process.env.SOFIA_NO_UPDATES === '1') return;
  setTimeout(() => checkForUpdates(false), FIRST_CHECK_MS);
  setInterval(() => checkForUpdates(false), EVERY_MS).unref?.();
}

module.exports = { initUpdates, checkForUpdates, RELEASES_PAGE };
