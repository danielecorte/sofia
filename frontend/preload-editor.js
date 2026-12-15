// Ponte sicuro per l'editor dell'avatar.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('editor', {
  info: () => ipcRenderer.invoke('editor:info'),
  readModel: () => ipcRenderer.invoke('editor:read-model'),
  save: (look) => ipcRenderer.invoke('editor:save', look),
});
