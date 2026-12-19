// Ponte sicuro per la procedura guidata (primo avvio e Impostazioni).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  lockState: () => ipcRenderer.invoke('setup:lock-state'),
  unlock: (pw) => ipcRenderer.invoke('setup:unlock', pw),
  info: () => ipcRenderer.invoke('setup:info'),
  pickModel: () => ipcRenderer.invoke('setup:pick-model'),
  verifyKey: (key) => ipcRenderer.invoke('setup:verify-key', key),
  verifyHa: (opts) => ipcRenderer.invoke('setup:verify-ha', opts),
  listModels: (opts) => ipcRenderer.invoke('setup:list-models', opts),
  testModel: (opts) => ipcRenderer.invoke('setup:test-model', opts),
  openKeysPage: (provider) => ipcRenderer.invoke('setup:open-keys-page', provider),
  run: (opts) => ipcRenderer.invoke('setup:run', opts),
  finish: () => ipcRenderer.invoke('setup:finish'),
  phoneStart: (opts) => ipcRenderer.invoke('setup:phone-start', opts),
  phoneStop: () => ipcRenderer.invoke('setup:phone-stop'),
  onEvent: (cb) => ipcRenderer.on('setup:event', (_e, ev) => cb(ev)),
});
