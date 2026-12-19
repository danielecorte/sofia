// Ponte sicuro tra renderer e processo principale.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('sofia', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  readModel: (file) => ipcRenderer.invoke('read-model', file),
  importModel: (name, data) => ipcRenderer.invoke('import-model', name, data),
  // File o cartella trascinati: percorso reale e controllo che sia una cartella.
  pathForFile: (file) => webUtils.getPathForFile(file),
  isDirectory: (p) => ipcRenderer.invoke('is-dir', p),
  htmlToPdf: (html) => ipcRenderer.invoke('html-to-pdf', html),
  moveBy: (dx, dy) => ipcRenderer.send('move-by', dx, dy),
  resizeBy: (dh) => ipcRenderer.send('resize-by', dh),
  resizeScale: (factor) => ipcRenderer.send('resize-scale', factor),
  ignoreMouse: (ignore) => ipcRenderer.send('ignore-mouse', ignore),
  contextMenu: () => ipcRenderer.send('context-menu'),
  kioskMenu: () => ipcRenderer.invoke('kiosk-menu'),
  kioskMenuClick: (id) => ipcRenderer.send('kiosk-menu-click', id),
  docQr: (file) => ipcRenderer.invoke('doc-qr', file),
  docQrStop: () => ipcRenderer.send('doc-qr-stop'),
  docShow: (file, rect) => ipcRenderer.send('doc-show', file, rect),
  kioskPrefs: () => ipcRenderer.invoke('kiosk-prefs'),
  onKioskPrefs: (cb) => ipcRenderer.on('kiosk-prefs', (_e, p) => cb(p)),
  onKioskAbout: (cb) => ipcRenderer.on('kiosk-about', (_e, info) => cb(info)),
  focusInput: () => ipcRenderer.send('focus-input'),
  onCursor: (cb) => ipcRenderer.on('cursor', (_e, p) => cb(p)),
  onTray: (cb) => ipcRenderer.on('tray', (_e, action) => cb(action)),
  // Chiosco: pagine web nel pannello accanto a lei (rect = dove disegnarle, in pixel CSS della finestra).
  openPage: (url, rect) => ipcRenderer.send('panel-page', url, rect),
  pageBounds: (rect) => ipcRenderer.send('panel-bounds', rect),
  pageBack: () => ipcRenderer.send('panel-back'),
  closePage: () => ipcRenderer.send('panel-close'),
  onPageInfo: (cb) => ipcRenderer.on('page-info', (_e, info) => cb(info)),
  backgroundChanged: (name, real) => ipcRenderer.send('background-changed', name, real),
  saveLook: (look) => ipcRenderer.send('look-save', look),
  clockChanged: (name) => ipcRenderer.send('clock-changed', name),
  micState: (on) => ipcRenderer.send('mic-state', on),
  frameStats: (frames) => ipcRenderer.send('frame-stats', frames),
});
