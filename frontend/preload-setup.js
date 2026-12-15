// Ponte sicuro per la procedura guidata (primo avvio e Impostazioni).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  info: () => ipcRenderer.invoke('setup:info'),
  pickModel: () => ipcRenderer.invoke('setup:pick-model'),
  verifyKey: (key) => ipcRenderer.invoke('setup:verify-key', key),
  verifyHa: (opts) => ipcRenderer.invoke('setup:verify-ha', opts),
  openKeysPage: () => ipcRenderer.invoke('setup:open-keys-page'),
  run: (opts) => ipcRenderer.invoke('setup:run', opts),
  finish: () => ipcRenderer.invoke('setup:finish'),
  onEvent: (cb) => ipcRenderer.on('setup:event', (_e, ev) => cb(ev)),
});
