// Chiosco (mini PC con schermo touch, nessun desktop): pannelli accanto a sofIA e la musica che suona lei.
//  - calendario: gli impegni dei prossimi giorni, disegnati qui (li manda il backend con show_calendar);
//  - pagina web: un sito, la dashboard di Home Assistant, un video, in una vista del processo principale che
//    copre il corpo del pannello;
//  - brano in corso: titolo e comandi (pausa, avanti, stop) in basso;
//  - pulsante del microfono, in basso a sinistra: un tocco e non ascolta più (nemmeno il suo nome), un altro e
//    riprende. La scelta resta anche se sofIA si riavvia;
//  - avvio: la stessa schermata della barra di Plymouth (installa_chiosco.sh), che continua mentre sofIA carica;
//    poi si dissolve e lei, che dormiva seduta sul tappeto, si sveglia (app.js);
//  - orologio (più stili, un tocco cambia stile) e meteo attuale in alto: vedi widgets.js;
//  - aggiornamenti di sistema: l'etichetta in alto e il tema Matrix mentre installa, vedi aggiornamenti.js;
//  - sfondi: una stanza, un bosco, il Natale (con la neve), il mare, o la tinta unita. «Automatico» mette quello
//    di Natale dal 1° dicembre all'Epifania e la stanza nel resto dell'anno. Si sceglie a voce o dal menu.
// Con un pannello aperto lei si sposta nella colonna a destra e continua a parlare; toccandola si torna a lei.

import { initKaraoke } from './karaoke.js';
import { initWidgets } from './widgets.js';
import { initSofiaUpdate, initSystemUpdates } from './aggiornamenti.js';

const DAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre',
  'ottobre', 'novembre', 'dicembre'];
const PERSON_COLORS = ['#e2588f', '#8e6bb8', '#2f9e8f', '#e08a2e', '#3a7bd5', '#b5476b'];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export const SFONDI = ['automatico', 'stanza', 'bosco', 'natale', 'mare', 'circuito', 'tinta'];

function resolveBackground(name) {
  if (name !== 'automatico') return name;
  const d = new Date();
  return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6) ? 'natale' : 'stanza';
}

// Neve che cade dietro di lei (solo con lo sfondo di Natale).
function snowfall() {
  const canvas = el('canvas');
  canvas.id = 'neve';
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  let flakes = [];
  let running = false;
  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  const make = (y) => ({
    x: Math.random() * canvas.width,
    y: y ?? Math.random() * canvas.height,
    r: 1 + Math.random() * 3,
    v: 0.4 + Math.random() * 1.1,
    drift: Math.random() * Math.PI * 2,
  });
  function frame() {
    if (!running) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (const f of flakes) {
      f.y += f.v;
      f.drift += 0.01;
      f.x += Math.sin(f.drift) * 0.4;
      if (f.y > canvas.height + 5) Object.assign(f, make(-5));
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
    requestAnimationFrame(frame);
  }
  window.addEventListener('resize', resize);
  return (on) => {
    canvas.classList.toggle('hidden', !on);
    if (on && !running) {
      resize();
      flakes = Array.from({ length: 140 }, () => make());
      running = true;
      requestAnimationFrame(frame);
    } else if (!on) {
      running = false;
    }
  };
}

const LOGO_SVG = '<svg viewBox="0 0 512 512" aria-hidden="true"><defs><linearGradient id="avvio-g" x1="0" y1="0" '
  + 'x2="0" y2="1"><stop offset="0" stop-color="#ee5f8f"/><stop offset="1" stop-color="#cc3576"/></linearGradient></defs>'
  + '<rect x="20" y="20" width="472" height="472" rx="100" fill="url(#avvio-g)"/>'
  + '<text x="256" y="362" text-anchor="middle" font-family="DejaVu Sans, Verdana, sans-serif" font-weight="700" '
  + 'font-size="290" fill="#fff">S</text>'
  + '<path d="M380 88 L392 124 L428 136 L392 148 L380 184 L368 148 L332 136 L368 124 Z" fill="#ffe08a"/></svg>';

// Schermata di avvio: logo, nome e barra negli stessi punti di quella di Plymouth, così il passaggio non si vede.
// La barra di Plymouth arriva a metà (il sistema); qui va dalla metà alla fine: il modello 3D e il backend.
function bootScreen() {
  const box = el('div');
  box.id = 'avvio';
  // Il logo (assets/icon-512.png) disegnato qui: nel pacchetto dell'app c'è solo l'icona piccola.
  const logo = el('div', 'avvio-logo');
  logo.innerHTML = LOGO_SVG;
  const bar = el('div', 'avvio-bar');
  const fill = el('div', 'avvio-fill');
  bar.append(fill);
  const caption = el('div', 'avvio-text', '');
  box.append(logo, el('div', 'avvio-name', 'sofIA'), bar, caption);
  document.body.append(box);
  document.body.classList.add('avvio-in-corso');  // niente stato e microfono sotto la barra
  const parts = { model: 0, backend: 0 };
  let done = false;
  const show = () => {
    const p = 0.5 + 0.5 * (0.2 * parts.model + 0.8 * parts.backend);
    fill.style.width = `${(p * 100).toFixed(1)}%`;
    if (parts.model >= 1 && parts.backend >= 1 && !done) {
      done = true;
      setTimeout(() => box.classList.add('finita'), 700);   // la barra arriva in fondo, poi sparisce
      setTimeout(() => { box.remove(); document.body.classList.remove('avvio-in-corso'); }, 2500);
    }
  };
  show();
  // Se dopo due minuti non è ancora pronta, torna a vedersi lo stato (es. «backend non collegato»).
  setTimeout(() => document.body.classList.remove('avvio-in-corso'), 120 * 1000);
  return {
    model(p) {
      parts.model = p;
      if (p >= 1) box.classList.add('trasparente');  // si vede lei che dorme; la barra scende in basso
      show();
    },
    backend(p, text) {
      parts.backend = Math.max(parts.backend, Number(p) || 0);
      if (text) caption.textContent = text;
      show();
    },
    error(text) {
      caption.textContent = text;
      box.classList.add('errore');
      document.body.classList.remove('avvio-in-corso');
    },
  };
}

export function initKiosk({ send, fit, onWeather }) {
  document.body.classList.add('kiosk');
  const boot = bootScreen();

  // Per il registro della grafica (main.js): ogni secondo, quanti fotogrammi sono stati disegnati.
  let frames = 0;
  const countFrame = () => { frames++; requestAnimationFrame(countFrame); };
  requestAnimationFrame(countFrame);
  setInterval(() => { window.sofia.frameStats?.(frames); frames = 0; }, 1000);

  // ------------------------------------------------------------ sfondo
  const snow = snowfall();
  let background = 'automatico';
  function setBackground(name, save = true) {
    background = SFONDI.includes(name) ? name : 'automatico';
    if (save) localStorage.setItem('sofia-sfondo', background);
    const real = resolveBackground(background);
    document.body.dataset.sfondo = real;
    snow(real === 'natale');
    window.sofia.backgroundChanged?.(background, real);
  }
  setBackground(localStorage.getItem('sofia-sfondo') || 'automatico', false);
  setInterval(() => { if (background === 'automatico') setBackground('automatico', false); }, 3600 * 1000);

  const widgets = initWidgets({ onWeather });
  const systemUpdates = initSystemUpdates({ send });
  initSofiaUpdate();

  // ------------------------------------------------------------ pannello
  const panel = el('section', 'hidden');
  panel.id = 'panel';
  const head = el('header');
  const back = el('button', 'panel-btn', '‹');
  back.title = 'Indietro';
  const title = el('div', 'panel-title');
  const close = el('button', 'panel-btn', '×');
  close.title = 'Chiudi';
  head.append(back, title, close);
  const body = el('div', 'panel-body');
  panel.append(head, body);
  document.body.append(panel);

  let kind = null; // 'calendar' | 'page' | null

  const pageRect = () => {
    const r = body.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  };

  function open(k, titleText) {
    kind = k;
    title.textContent = titleText || '';
    back.classList.toggle('hidden', k !== 'page');
    panel.classList.remove('hidden');
    document.body.classList.add('panel-open');
    fit();
  }

  function closePanel() {
    if (!kind) return;
    if (kind === 'page') window.sofia.closePage();
    kind = null;
    body.replaceChildren();
    panel.classList.add('hidden');
    document.body.classList.remove('panel-open');
    fit();
  }

  back.onclick = () => window.sofia.pageBack();
  close.onclick = closePanel;
  window.addEventListener('resize', () => { if (kind === 'page') window.sofia.pageBounds(pageRect()); });
  window.sofia.onPageInfo?.((info) => {
    if (kind !== 'page') return;
    title.textContent = info.title || info.url || '';
    back.disabled = !info.canGoBack;
  });

  // Un documento di sofIA (PDF o HTML in ~/Documenti) nel pannello: main.js controlla il percorso.
  function showDoc(file) {
    body.replaceChildren(el('div', 'panel-loading', 'Apro il documento…'));
    open('page', file.split(/[\\/]/).pop());
    back.disabled = true;
    requestAnimationFrame(() => window.sofia.docShow(file, pageRect()));
  }

  function showPage(url) {
    body.replaceChildren(el('div', 'panel-loading', 'Carico la pagina…'));
    open('page', url);
    back.disabled = true;
    // La vista della pagina si appoggia sul corpo del pannello: aspetta che il layout sia fatto.
    requestAnimationFrame(() => window.sofia.openPage(url, pageRect()));
  }

  function showCalendar(msg) {
    if (kind === 'page') window.sofia.closePage();
    body.replaceChildren();
    const people = [...new Set((msg.events || []).map((e) => e.person))];
    const color = (p) => PERSON_COLORS[Math.max(0, people.indexOf(p)) % PERSON_COLORS.length];
    const start = new Date(`${msg.start}T00:00:00`);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.max(1, Number(msg.days) || 7);
    for (let i = 0; i < days; i++) {
      const day = new Date(start);
      day.setDate(start.getDate() + i);
      const key = day.toDateString();
      const events = (msg.events || []).filter((e) => {
        const s = new Date(e.start);
        const end = new Date(e.end);
        // Gli eventi di più giorni compaiono in ogni giorno che toccano.
        const dayEnd = new Date(day);
        dayEnd.setDate(day.getDate() + 1);
        return s.toDateString() === key || (s < day && end > day && end <= new Date(dayEnd.getTime() + 1));
      });
      const box = el('div', 'cal-day');
      const diff = Math.round((day - today) / 86400000);
      const label = diff === 0 ? 'Oggi' : diff === 1 ? 'Domani' : DAYS[day.getDay()];
      box.append(el('div', 'cal-date', `${label} ${day.getDate()} ${MONTHS[day.getMonth()]}`));
      if (!events.length) box.append(el('div', 'cal-empty', 'Nessun impegno'));
      for (const e of events) {
        const row = el('div', 'cal-event');
        row.style.borderLeftColor = color(e.person);
        const s = new Date(e.start);
        const t = new Date(e.end);
        const hhmm = (d) => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
        row.append(el('div', 'cal-time', e.all_day ? 'tutto il giorno' : `${hhmm(s)} – ${hhmm(t)}`));
        const what = el('div', 'cal-title', e.title || '(senza titolo)');
        row.append(what);
        const meta = [e.location, people.length > 1 ? e.person : ''].filter(Boolean).join(' · ');
        if (meta) row.append(el('div', 'cal-meta', meta));
        box.append(row);
      }
      body.append(box);
    }
    open('calendar', msg.title || 'Calendario');
  }

  // ------------------------------------------------------------ brano in corso
  const music = el('div', 'hidden');
  music.id = 'now-playing';
  const note = el('span', 'np-title');
  const mkBtn = (text, action, label) => {
    const b = el('button', 'np-btn', text);
    b.title = label;
    b.onclick = (e) => { e.stopPropagation(); send({ type: 'music_control', action }); };
    return b;
  };
  const pauseBtn = mkBtn('⏸', 'play_pausa', 'Pausa');
  const karaoke = initKaraoke(send, (on) => {
    if (on) closePanel();
    document.body.classList.toggle('karaoke-on', on);
    fit(); // lei si sposta a destra, come con i pannelli
  });
  music.append(note, karaoke.button, pauseBtn, mkBtn('⏭', 'successivo', 'Brano successivo'), mkBtn('⏹', 'stop', 'Ferma la musica'));
  document.body.append(music);

  function nowPlaying(msg) {
    const on = !!(msg.title || msg.playing);
    music.classList.toggle('hidden', !on);
    note.textContent = `♪ ${msg.title || msg.query || ''}` + (msg.account ? ` · ${msg.account}` : '');
    pauseBtn.textContent = msg.playing ? '⏸' : '▶';
    pauseBtn.title = msg.playing ? 'Pausa' : 'Riprendi';
  }

  // ------------------------------------------------------------ microfono
  const MIC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 '
    + '0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/>'
    + '<path class="mic-slash" d="M4 3l17 17-1.4 1.4L2.6 4.4z"/></svg>';
  const micBtn = el('button');
  micBtn.id = 'mic-btn';
  micBtn.innerHTML = `${MIC_ICON}<span class="mic-label">Non ascolto</span>`;
  document.body.append(micBtn);
  let micOn = true;
  let micSynced = false;
  function micState(on) {
    // Al primo stato dal backend (anche dopo un riavvio): rispetta la scelta salvata.
    if (!micSynced) {
      micSynced = true;
      if (on && localStorage.getItem('sofia-microfono') === 'spento') {
        send({ type: 'mic', enabled: false });
        return;
      }
    }
    micOn = on;
    micBtn.classList.toggle('off', !on);
    micBtn.title = on ? 'Smetti di ascoltare' : 'Riprendi ad ascoltare';
  }
  micBtn.onclick = (e) => {
    e.stopPropagation();
    localStorage.setItem('sofia-microfono', micOn ? 'spento' : 'acceso');
    send({ type: 'mic', enabled: !micOn });
  };
  function flashMic() {
    micBtn.classList.remove('flash');
    void micBtn.offsetWidth; // riparte l'animazione
    micBtn.classList.add('flash');
  }

  // ------------------------------------------------------------ menu (toccando lo sfondo)
  // Il menu nativo sotto cage non compare: lo stesso menu (voci da main.js) disegnato qui, a pulsanti grandi.
  // Menu e schede lasciati aperti si chiudono da soli dopo un po' senza tocchi.
  function autoClose(box, close, ms = 45000) {
    let t = setTimeout(close, ms);
    box.addEventListener('pointerdown', () => { clearTimeout(t); t = setTimeout(close, ms); }, true);
    new MutationObserver((_m, obs) => { if (!box.isConnected) { clearTimeout(t); obs.disconnect(); } })
      .observe(document.body, { childList: true });
  }
  let menuBox = null;
  function closeMenu() {
    const box = menuBox;
    menuBox = null;
    if (!box) return;
    box.classList.add('closing');
    setTimeout(() => box.remove(), 200);
  }
  async function openMenu() {
    closeMenu();
    const items = await window.sofia.kioskMenu();
    if (!items?.length) return;
    menuBox = el('div', 'kmenu');
    menuBox.addEventListener('pointerdown', (e) => { if (e.target === menuBox) { e.preventDefault(); closeMenu(); } });
    const card = el('div', 'kmenu-card');
    // Sta sopra di lei: col pannello aperto la pagina web copre la parte sinistra dello schermo.
    const r = document.getElementById('scene').getBoundingClientRect();
    card.style.left = `${r.left + 12}px`;
    card.style.width = `${r.width - 24}px`;
    menuBox.append(card);
    document.body.append(menuBox);
    autoClose(menuBox, () => { if (menuBox) closeMenu(); });
    const show = (list, title) => {
      card.replaceChildren();
      if (title) {
        const back = el('button', 'kmenu-back', `‹ ${title}`);
        back.onclick = () => show(items, null);
        card.append(back);
      }
      const grid = el('div', 'kmenu-grid');
      for (const it of list) {
        if (it.type === 'separator') continue;
        const mark = it.type === 'checkbox' ? (it.checked ? '☑ ' : '☐ ') : it.type === 'radio' && it.checked ? '● ' : '';
        const b = el('button', `kmenu-item${it.checked ? ' on' : ''}`, mark + it.label + (it.submenu ? ' ›' : ''));
        b.onclick = () => {
          if (it.submenu) return show(it.submenu, it.label);
          closeMenu();
          window.sofia.kioskMenuClick(it.id);
        };
        grid.append(b);
      }
      card.append(grid);
    };
    show(items, null);
  }

  // ------------------------------------------------------------ informazioni
  // Stesso testo del riquadro del PC (main.js, showAbout), in una scheda di vetro; i termini si leggono qui dentro
  // e «Novità e versioni» apre la pagina delle release nel pannello accanto a lei.
  window.sofia.onKioskAbout?.((info) => {
    closeMenu();
    const box = el('div', 'kmenu kabout');
    const card = el('div', 'kmenu-card kabout-card');
    const r = document.getElementById('scene').getBoundingClientRect();
    card.style.left = `${Math.max(12, r.left + r.width / 2 - 300)}px`;
    card.style.width = `${Math.min(600, r.width - 24)}px`;
    const close = () => { box.classList.add('closing'); setTimeout(() => box.remove(), 200); };
    box.addEventListener('pointerdown', (e) => { if (e.target === box) { e.preventDefault(); close(); } });
    const body = el('div', 'kabout-body');
    const intro = [
      el('h2', '', `sofIA ${info.version}`),
      el('p', '', 'Assistente vocale con avatar 3D.'),
      el('p', 'kabout-author', `Autore: ${info.author}`),
      el('p', '', 'Rilasciata con licenza GNU GPL versione 3 o successiva: puoi usarla, studiarla, modificarla e '
        + 'ridistribuirla, purché chi la ridistribuisce dia anche il codice sorgente con la stessa licenza. '
        + "Non c'è alcuna garanzia."),
    ];
    body.append(...intro);
    const buttons = el('div', 'kabout-buttons');
    const terms = el('button', '', 'Termini di rilascio');
    terms.onclick = () => {
      const showing = body.classList.toggle('license');
      body.replaceChildren(...(showing ? [el('pre', 'kabout-license', info.license)] : intro));
      body.scrollTop = 0;
      terms.textContent = showing ? '‹ Informazioni' : 'Termini di rilascio';
    };
    const news = el('button', '', 'Novità e versioni');
    news.onclick = () => { close(); showPage(info.releases); };
    const ok = el('button', 'kabout-ok', 'Chiudi');
    ok.onclick = close;
    buttons.append(terms, news, ok);
    card.append(el('div', 'kabout-title', 'Informazioni su sofIA'), body, buttons);
    box.append(card);
    document.body.append(box);
    autoClose(box, () => { if (box.isConnected && !box.classList.contains('closing')) close(); }, 90000);
  });

  // ------------------------------------------------------------ documento pronto
  // Un file creato da sofIA (in ~/Documenti): una scheda a sinistra con il codice QR per scaricarlo sul telefono
  // (main.js apre per 15 minuti una paginetta sulla rete di casa). Più file (es. .pptx e .pdf): uno per volta.
  const ICON = { pdf: '📕', docx: '📘', xlsx: '📗', csv: '📗', pptx: '📙', html: '🌐', ics: '📅' };
  let docBox = null;
  async function showDocument(msg) {
    const files = (msg.files || []).filter(Boolean);
    if (!files.length) return;
    docBox?.remove();
    const box = el('div', 'kmenu kdoc');
    docBox = box;
    const card = el('div', 'kmenu-card kdoc-card');
    const close = () => {
      if (!box.isConnected || box.classList.contains('closing')) return;
      box.classList.add('closing');
      setTimeout(() => box.remove(), 200);
      if (docBox === box) { docBox = null; window.sofia.docQrStop?.(); }
    };
    box.addEventListener('pointerdown', (e) => { if (e.target === box) { e.preventDefault(); close(); } });
    const title = el('div', 'kabout-title', 'Ecco il file!');
    const name = el('div', 'kdoc-name');
    const qr = el('div', 'kdoc-qr', 'Preparo il codice…');
    const hint = el('p', 'kdoc-hint', 'Inquadralo col telefono per scaricarlo (vale 15 minuti, sulla rete di casa).');
    const tabs = el('div', 'kdoc-tabs');
    const ok = el('button', 'kabout-ok', 'Chiudi');
    ok.onclick = close;
    const see = el('button', 'kdoc-see', 'Guarda');
    let current = null;
    see.onclick = () => { close(); showDoc(current); };
    const pick = async (file) => {
      current = file;
      see.classList.toggle('hidden', !/\.(pdf|html?)$/i.test(file));
      const base = file.split(/[\/]/).pop();
      const ext = base.split('.').pop().toLowerCase();
      name.textContent = `${ICON[ext] || '📄'} ${base}`;
      for (const b of tabs.children) b.classList.toggle('on', b.dataset.file === file);
      qr.textContent = 'Preparo il codice…';
      try {
        const r = await window.sofia.docQr(file);
        if (docBox !== box) return;
        qr.innerHTML = r.qr; // SVG generato da main.js (libreria qrcode), non testo esterno
      } catch (e) {
        qr.textContent = /rete/.test(e.message) ? 'Il chiosco non è collegato alla rete di casa.' : 'Non riesco a preparare il codice.';
      }
    };
    if (files.length > 1) {
      for (const f of files) {
        const b = el('button', '', f.split('.').pop().toUpperCase());
        b.dataset.file = f;
        b.onclick = () => pick(f);
        tabs.append(b);
      }
    }
    const buttons = el('div', 'kdoc-buttons');
    buttons.append(see, ok);
    card.append(title, name, qr, hint, tabs, buttons);
    box.append(card);
    document.body.append(box);
    autoClose(box, close, 180000);
    pick(files[files.length > 1 && files.some((f) => f.endsWith('.pdf')) ? files.findIndex((f) => f.endsWith('.pdf')) : 0]);
  }

  return {
    boot,
    document: showDocument,
    openMenu,
    closeMenu,
    setBackground,
    setClockStyle: widgets.setClockStyle,
    setWeatherPlace: widgets.setWeatherPlace,
    showWeatherTile: widgets.showWeatherTile,
    micState,
    micOff: () => !micOn,
    flashMic,
    isOpen: () => kind !== null,
    close: closePanel,
    panel(msg) {
      if (msg.kind === 'calendar') showCalendar(msg);
      else if (msg.kind === 'page' && msg.url) showPage(msg.url);
      else if (msg.kind === 'doc' && msg.file) showDoc(msg.file);
      else if (msg.kind === 'close') closePanel();
    },
    nowPlaying,
    karaoke,
    systemUpdates,
  };
}
