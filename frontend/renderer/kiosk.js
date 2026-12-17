// Chiosco (mini PC con schermo touch, nessun desktop): pannelli accanto a sofIA e la musica che suona lei.
//  - calendario: gli impegni dei prossimi giorni, disegnati qui (li manda il backend con show_calendar);
//  - pagina web: un sito, la dashboard di Home Assistant, un video, in una vista del processo principale che
//    copre il corpo del pannello;
//  - brano in corso: titolo e comandi (pausa, avanti, stop) in basso.
// Con un pannello aperto lei si sposta nella colonna a destra e continua a parlare; toccandola si torna a lei.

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

export function initKiosk({ send, fit }) {
  document.body.classList.add('kiosk');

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
  music.append(note, pauseBtn, mkBtn('⏭', 'successivo', 'Brano successivo'), mkBtn('⏹', 'stop', 'Ferma la musica'));
  document.body.append(music);

  function nowPlaying(msg) {
    const on = !!(msg.title || msg.playing);
    music.classList.toggle('hidden', !on);
    note.textContent = `♪ ${msg.title || msg.query || ''}` + (msg.account ? ` · ${msg.account}` : '');
    pauseBtn.textContent = msg.playing ? '⏸' : '▶';
    pauseBtn.title = msg.playing ? 'Pausa' : 'Riprendi';
  }

  return {
    isOpen: () => kind !== null,
    close: closePanel,
    panel(msg) {
      if (msg.kind === 'calendar') showCalendar(msg);
      else if (msg.kind === 'page' && msg.url) showPage(msg.url);
      else if (msg.kind === 'close') closePanel();
    },
    nowPlaying,
  };
}
