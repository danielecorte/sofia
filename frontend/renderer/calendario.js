// Calendario da parete del chiosco: appeso a un chiodo, con gli anelli e il foglio del mese. Mostra una settimana
// (da lunedì a domenica) in sette riquadri; nell'ottavo c'è il mese intero, con la settimana evidenziata.
// Il backend manda gli impegni di più settimane insieme: ‹ e › le sfogliano senza richiederli.
// Un tocco su un giorno lo apre in grande, con luogo e note.

const DAYS = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre',
  'ottobre', 'novembre', 'dicembre'];
// Colori della testata e figure del mese.
const LOOK = [
  ['#5b8fc7', '#a9cdea', '❄️ ⛄'], ['#8a63b8', '#d3a6d8', '🎭 🎉'], ['#4f9d69', '#b5d99c', '🌱 🌷'],
  ['#d4709a', '#f3bcd0', '🌸 🐣'], ['#3f9c7a', '#a6dcae', '🌿 🌹'], ['#e0912f', '#f8d67a', '☀️ 🍒'],
  ['#1f8fb5', '#8fdbe0', '🌊 🍉'], ['#e2703a', '#fbc56d', '🏖️ 🍦'], ['#a8772f', '#e5c173', '🍇 🎒'],
  ['#b9572b', '#eda45c', '🍂 🎃'], ['#7a6a58', '#c7b299', '🍄 ☔'], ['#a8323e', '#d9776a', '🎄 🎁'],
];
const PERSON_COLORS = ['#d23f7c', '#7a52a8', '#1f8577', '#b8650f', '#2c66bb', '#8f5a3c'];
const FAMILY_COLOR = '#6d6478';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const dateOf = (iso) => new Date(`${iso}T00:00:00`);
const plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monday = (d) => plus(d, -((d.getDay() + 6) % 7));
const same = (a, b) => a.toDateString() === b.toDateString();
const hhmm = (d) => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

export function wallCalendar({ onClose }) {
  const root = el('div', 'parete');
  let events = [];
  let colors = new Map();
  let week = monday(new Date());
  let first = week;
  let last = week;
  let who = '';

  const onDay = (day) => events.filter((e) => e.s < plus(day, 1) && (e.t > day || e.s >= day));
  // Il colore dell'evento in Google Calendar; gli altri calendari (iCal, Home Assistant) ne hanno uno per persona.
  const color = (e) => e.color || (e.named ? colors.get(e.person) : FAMILY_COLOR);

  function line(e, day, full) {
    const row = el('div', 'par-imp');
    row.style.setProperty('--chi', color(e));
    // Un impegno di più giorni: l'ora solo dove comincia.
    const time = e.all_day || e.s < day ? '' : full ? `${hhmm(e.s)} – ${hhmm(e.t)}` : hhmm(e.s);
    const top = el('div', 'par-chi');
    if (e.icon) top.append(el('span', 'par-icona', e.icon));
    if (time) top.append(el('span', 'par-ora', time));
    if (e.named) top.append(el('b', '', e.person));
    if (top.childNodes.length) row.append(top);
    row.append(el('div', 'par-cosa', e.title || '(senza titolo)'));
    if (full && e.location) row.append(el('div', 'par-nota', `📍 ${e.location}`));
    if (full && e.notes) row.append(el('div', 'par-nota', e.notes));
    return row;
  }

  function openDay(day) {
    const veil = el('div', 'par-velo');
    const card = el('div', 'par-giorno');
    card.append(el('h2', '', `${DAYS[(day.getDay() + 6) % 7]} ${day.getDate()} ${MONTHS[day.getMonth()]}`));
    const list = onDay(day);
    if (!list.length) card.append(el('p', 'par-vuoto', 'Nessun impegno'));
    for (const e of list) card.append(line(e, day, true));
    veil.append(card);
    veil.onclick = () => veil.remove();
    root.append(veil);
  }

  function miniMonth(ref, today) {
    const box = el('div', 'par-mese');
    const grid = el('div', 'par-griglia');
    for (const d of DAYS) grid.append(el('i', '', d[0].toUpperCase()));
    const from = monday(new Date(ref.getFullYear(), ref.getMonth(), 1));
    for (let i = 0; i < 42; i++) {
      const d = plus(from, i);
      if (i >= 35 && i % 7 === 0 && d.getMonth() !== ref.getMonth()) break;
      const c = el('span', '', d.getDate());
      c.classList.toggle('fuori', d.getMonth() !== ref.getMonth());
      c.classList.toggle('qui', same(monday(d), week));
      c.classList.toggle('oggi', same(d, today));
      c.classList.toggle('pieno', onDay(d).length > 0);
      grid.append(c);
    }
    box.append(grid);
    return box;
  }

  function draw() {
    const now = new Date();
    const today = plus(now, 0);
    const ref = plus(week, 3); // il mese del giovedì: quello con più giorni nella settimana
    const [dark, light, pics] = LOOK[ref.getMonth()];
    root.style.setProperty('--scuro', dark);
    root.style.setProperty('--chiaro', light);

    const button = (text, label, fn, off = false) => {
      const b = el('button', 'par-btn', text);
      b.title = label;
      b.disabled = off;
      b.onclick = fn;
      return b;
    };
    const go = (n) => () => { week = plus(week, n * 7); draw(); };
    const head = el('div', 'par-testa');
    const name = el('div', 'par-nome');
    name.append(el('strong', '', MONTHS[ref.getMonth()]), el('span', '', ref.getFullYear()));
    const diff = Math.round((week - monday(today)) / (7 * 86400000));
    const when = { '-1': 'settimana scorsa', 0: 'questa settimana', 1: 'settimana prossima' }[diff]
      || `${week.getDate()} ${MONTHS[week.getMonth()].slice(0, 3)} – ${plus(week, 6).getDate()} ${MONTHS[plus(week, 6).getMonth()].slice(0, 3)}`;
    name.append(el('small', '', who ? `${when} · ${who}` : when));
    head.append(name, el('div', 'par-figure', pics), button('‹', 'Settimana prima', go(-1), week <= first),
      button('›', 'Settimana dopo', go(1), week >= last), button('×', 'Chiudi', onClose));

    const grid = el('div', 'par-settimana');
    for (let i = 0; i < 7; i++) {
      const day = plus(week, i);
      const cell = el('div', 'par-casella');
      cell.classList.toggle('oggi', same(day, today));
      cell.classList.toggle('passato', day < today);
      cell.classList.toggle('festa', i === 6);
      const h = el('div', 'par-data');
      h.append(el('b', '', day.getDate()), el('span', '', DAYS[i]));
      const list = el('div', 'par-lista');
      for (const e of onDay(day)) list.append(line(e, day, false));
      cell.append(h, list);
      cell.onclick = () => openDay(day);
      grid.append(cell);
    }
    grid.append(miniMonth(ref, today));

    const rings = el('div', 'par-anelli');
    for (let i = 0; i < 16; i++) rings.append(el('i'));
    const sheet = el('div', 'par-foglio');
    sheet.append(head, grid);
    const hung = el('div', 'par-appeso');
    hung.append(el('div', 'par-filo'), rings, sheet);
    root.replaceChildren(hung);
    requestAnimationFrame(trim);
  }

  /** Gli impegni che non ci stanno diventano «+2 altri»: il giorno si apre con un tocco. */
  function trim() {
    for (const list of root.querySelectorAll('.par-lista')) {
      const rows = [...list.children];
      let hidden = 0;
      const more = el('div', 'par-altri');
      while (rows.length > 1 && list.scrollHeight > list.clientHeight + 1) {
        rows.pop().remove();
        hidden += 1;
        more.textContent = hidden === 1 ? '+1 altro' : `+${hidden} altri`;
        list.append(more);
      }
    }
  }

  function load(msg) {
    events = (msg.events || []).map((e) => ({ ...e, s: new Date(e.start), t: new Date(e.end) }));
    // In ordine alfabetico: ognuno tiene il suo colore da una volta all'altra.
    const people = [...new Set(events.filter((e) => e.named).map((e) => e.person))]
      .sort((a, b) => a.split(' e ').length - b.split(' e ').length || a.localeCompare(b));
    colors = new Map(people.map((p, i) => [p, PERSON_COLORS[i % PERSON_COLORS.length]]));
    first = monday(dateOf(msg.from));
    last = monday(dateOf(msg.to));
    who = msg.who || '';
  }

  window.addEventListener('resize', () => { if (root.isConnected) draw(); });

  return {
    root,
    show(msg) {
      load(msg);
      week = monday(dateOf(msg.start));
      draw();
      root.classList.remove('arriva');
      void root.offsetWidth; // fa ripartire l'animazione
      root.classList.add('arriva');
    },
    /** Impegni cambiati mentre è aperto: resta sulla settimana che si sta guardando. */
    refresh(msg) {
      load(msg);
      root.classList.remove('arriva');
      draw();
    },
  };
}
