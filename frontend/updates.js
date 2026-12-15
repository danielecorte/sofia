// Aggiornamenti: controlla le Release di GitHub e, se c'è una versione nuova, chiede se aggiornare.
//
// - App installata (setup di Windows, AppImage, .deb): electron-updater scarica il pacchetto e lo
//   installa (sul .deb chiede la password), poi riavvia sofIA.
// - Dai sorgenti (git clone): `git pull` e poi l'installer dai sorgenti, che aggiorna le librerie.
//
// Le beta (versioni con "-", es. 0.2.0-beta.1) le riceve solo chi ha già una beta.
const { app, dialog, shell, net } = require('electron');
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
    updater.downloadUpdate().catch(async (e) => {
      busy = false;
      ctx.setStatus(null);
      manualCheck = true; // l'utente ha chiesto di aggiornare: l'errore va mostrato
      await failed(e);
    });
  });
  updater.on('update-not-available', () => upToDate());
  updater.on('download-progress', (p) => ctx.setStatus(`Scarico l'aggiornamento: ${Math.round(p.percent)}%`, p.percent / 100));
  updater.on('update-downloaded', async (info) => {
    ctx.setStatus(null);
    await message({
      type: 'info',
      title: 'sofIA',
      message: `sofIA ${info.version} è pronta.`,
      detail: 'Chiudo sofIA, installo l\'aggiornamento e la riapro.',
      buttons: ['Installa adesso'],
      noLink: true,
    });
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
    .filter((r) => !r.draft && (betas || !r.prerelease))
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
  try {
    await git(['pull', '--ff-only']);
  } catch (e) {
    ctx.setStatus(null);
    manualCheck = true;
    await failed(e);
    return;
  }
  ctx.setStatus(null);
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
