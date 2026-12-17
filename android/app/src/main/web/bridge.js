// Ponte tra la scena 3D (la stessa del desktop, app.js) e l'app Android.
// Sostituisce sia il preload di Electron sia il WebSocket verso il backend Python:
// l'app nativa riceve i messaggi con SofiaNative.send() e risponde con window.__sofiaReceive().
(() => {
  const native = window.SofiaNative;
  let handler = null;
  let trayHandler = null;
  const pending = [];

  window.__sofiaReceive = (msg) => {
    if (typeof msg.type === 'string' && msg.type.startsWith('wifi_')) {  // fumetto del Wi-Fi (wifi.js)
      if (window.__sofiaWifi) window.__sofiaWifi(msg);
      return;
    }
    if (handler) handler(msg);
    else pending.push(msg);
  };
  window.__sofiaTray = (action) => trayHandler && trayHandler(action);

  const unsupported = async () => { throw new Error('non disponibile su Android'); };

  window.sofia = {
    getConfig: async () => JSON.parse(native.getConfig()),
    readModel: async (url) => {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(`modello non trovato (${r.status})`);
      return r.arrayBuffer();
    },
    send: (msg) => native.send(JSON.stringify(msg)),
    onMessage: (cb) => {
      handler = cb;
      for (const m of pending.splice(0)) cb(m);
    },
    contextMenu: () => native.menu(),
    focusInput: () => native.focusInput(),
    onTray: (cb) => { trayHandler = cb; },
    onCursor: () => {},
    // Funzioni della finestra desktop che sul telefono non servono.
    moveBy: () => {},
    resizeBy: () => {},
    resizeScale: () => {},
    ignoreMouse: () => {},
    pathForFile: () => '',
    isDirectory: async () => false,
    importModel: unsupported,
    htmlToPdf: unsupported,
  };
})();
