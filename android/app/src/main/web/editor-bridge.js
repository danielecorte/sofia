// Ponte tra l'editor dell'avatar del desktop (editor.js) e l'app Android (EditorActivity).
(() => {
  const native = window.SofiaEditor;
  let modelUrl = '';
  window.editor = {
    info: async () => {
      const info = JSON.parse(native.info());
      modelUrl = info.model || '';
      return info;
    },
    readModel: async () => {
      const r = await fetch(modelUrl, { cache: 'no-store' });
      if (!r.ok) throw new Error(`modello non trovato (${r.status})`);
      return r.arrayBuffer();
    },
    save: async (look) => {
      const error = native.save(JSON.stringify(look));
      if (error) throw new Error(error);
      return true;
    },
  };
  // editor.js chiude la finestra con window.close(): qui chiude la schermata.
  window.close = () => native.close();
})();
