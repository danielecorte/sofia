// Fumetto per il Wi-Fi (solo Android): sofIA lo apre quando manca la connessione, o dal menu.
// Riceve wifi_setup / wifi_status dall'app (vedi Wifi.kt) e risponde con wifi_connect / wifi_scan / wifi_cancel / wifi_settings.
(() => {
  const native = window.SofiaNative;
  const send = (msg) => native.send(JSON.stringify(msg));
  let panel = null;
  let chosen = null;
  let state = null;

  const BARS = ['▂', '▂▃', '▂▃▄', '▂▃▄▅', '▂▃▄▅▆'];
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  function ensurePanel() {
    if (panel) return panel;
    panel = el('div', 'hidden');
    panel.id = 'wifi';
    // Tocchi e tastiera restano nel fumetto: niente «tocca per parlare» sotto.
    for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'contextmenu']) panel.addEventListener(ev, (e) => e.stopPropagation());
    document.body.appendChild(panel);
    return panel;
  }

  function close() {
    if (panel) panel.classList.add('hidden');
    chosen = null;
    state = null;
  }

  function renderList(msg) {
    const p = ensurePanel();
    p.replaceChildren();
    p.appendChild(el('div', 'wifi-title', msg.message));
    if (msg.note) p.appendChild(el('div', 'wifi-note', msg.note));
    const list = el('div', 'wifi-list');
    if (msg.scanning) list.appendChild(el('div', 'wifi-note', 'Cerco le reti…'));
    else if (!msg.networks.length && msg.canConnect) list.appendChild(el('div', 'wifi-note', 'Non vedo reti Wi-Fi.'));
    for (const n of msg.networks) {
      const b = el('button', 'wifi-net');
      b.appendChild(el('span', 'wifi-ssid', n.ssid));
      b.appendChild(el('span', 'wifi-meta', (n.security === 'open' ? '' : '🔒 ') + BARS[Math.max(0, Math.min(4, n.bars))]));
      b.onclick = () => (msg.canConnect ? choose(n) : send({ type: 'wifi_settings' }));
      list.appendChild(b);
    }
    p.appendChild(list);
    const row = el('div', 'wifi-row');
    if (!msg.canConnect) row.appendChild(button('Impostazioni Wi-Fi', () => send({ type: 'wifi_settings' }), true));
    row.appendChild(button('Aggiorna', () => send({ type: 'wifi_scan' })));
    row.appendChild(button('Chiudi', () => { send({ type: 'wifi_cancel' }); close(); }));
    p.appendChild(row);
    p.classList.remove('hidden');
  }

  function button(label, onclick, primary = false) {
    const b = el('button', primary ? 'wifi-btn primary' : 'wifi-btn', label);
    b.onclick = onclick;
    return b;
  }

  function choose(n) {
    chosen = n;
    state = 'form';
    if (n.security === 'open') { send({ type: 'wifi_connect', ssid: n.ssid, password: '', security: 'open' }); return; }
    const p = ensurePanel();
    p.replaceChildren();
    p.appendChild(el('div', 'wifi-title', `Password di «${n.ssid}»`));
    const form = el('form', 'wifi-form');
    const input = el('input', 'wifi-pass');
    input.type = 'password';
    input.autocomplete = 'off';
    input.enterKeyHint = 'go';
    const show = el('label', 'wifi-show');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.onchange = () => (input.type = cb.checked ? 'text' : 'password');
    show.append(cb, ' mostra');
    form.append(input, show);
    form.onsubmit = (e) => {
      e.preventDefault();
      send({ type: 'wifi_connect', ssid: n.ssid, password: input.value, security: n.security });
    };
    p.appendChild(form);
    const status = el('div', 'wifi-status');
    status.id = 'wifi-status';
    p.appendChild(status);
    const row = el('div', 'wifi-row');
    row.appendChild(button('Collegati', () => form.requestSubmit(), true));
    row.appendChild(button('Indietro', () => { state = 'list'; chosen = null; send({ type: 'wifi_scan' }); }));
    p.appendChild(row);
    p.classList.remove('hidden');
    native.focusInput();
    setTimeout(() => input.focus(), 150);
  }

  function setStatus(msg) {
    if (msg.state === 'closed') {
      close();
      return;
    }
    const s = document.getElementById('wifi-status');
    if (!s) return;
    s.textContent = msg.message;
    s.dataset.state = msg.state;
    for (const b of panel.querySelectorAll('button')) b.disabled = msg.state === 'connecting';
  }

  window.__sofiaWifi = (msg) => {
    if (msg.type === 'wifi_setup') {
      // Mentre si scrive la password, una nuova scansione non deve cancellare quello che si sta facendo.
      if (state === 'form') return;
      state = 'list';
      renderList(msg);
    } else if (msg.type === 'wifi_status') {
      setStatus(msg);
    }
  };
})();
