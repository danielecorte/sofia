// Karaoke (chiosco): il testo della canzone in corso, con la riga da cantare in evidenza.
// Il backend (karaoke.py) manda il testo quando cambia canzone e, ogni secondo, il punto in cui è la musica.

const el = (tag, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const EARLY = 250; // ms: la riga si accende un attimo prima, per avere il tempo di attaccare

const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 2a6.5 6.5 0 0 0-6.4 5.4l7.5 7.5A6.5 6.5 0 0 0 '
  + '15.5 2zM8.9 9.6 2.6 18.7a1.6 1.6 0 0 0 .2 2l.5.5a1.6 1.6 0 0 0 2 .2l9.1-6.3z"/></svg>';

/** Indice della riga da cantare al tempo t (ms), -1 prima dell'inizio. */
export function lineAt(lines, t) {
  let i = -1;
  while (i + 1 < lines.length && lines[i + 1].t <= t) i += 1;
  return i;
}

/** Le vocali da cantare in una riga, una per sillaba (i gruppi come «io» o «ue» contano una volta, sull'ultima). */
export function vowels(text) {
  const plain = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return (plain.match(/[aeiouy]+/g) || []).map((g) => g[g.length - 1].replace('y', 'i'));
}

const SYLLABLE = 330; // ms: durata massima di una sillaba, così a riga finita la bocca si chiude

/** Cosa canta al tempo t: {vowel, open 0-1}, o null se in quel punto non si canta. */
export function mouthAt(lines, t) {
  const i = lineAt(lines, t);
  if (i < 0) return null;
  const v = lines[i].vowels ||= vowels(lines[i].text);
  if (!v.length) return null;
  const room = (lines[i + 1]?.t ?? lines[i].t + 4000) - lines[i].t;
  const each = Math.min(SYLLABLE, (room * 0.92) / v.length);
  const x = (t - lines[i].t) / each;
  if (x >= v.length) return null;
  return { vowel: v[Math.floor(x)], open: Math.sin(Math.PI * (x % 1)) ** 0.6 };
}

export function initKaraoke(send, onToggle = () => {}) {
  const button = el('button', 'np-btn np-karaoke');
  button.innerHTML = MIC;
  button.title = 'Karaoke';
  button.onclick = (e) => { e.stopPropagation(); send({ type: 'karaoke' }); };

  const box = el('section', 'hidden');
  box.id = 'karaoke';
  const title = el('div', 'kar-title');
  const view = el('div', 'kar-view');
  const text = el('div', 'kar-text');
  view.append(text);
  box.append(title, view);
  document.body.append(box);

  let lines = [];
  let rows = [];
  let current = -2;
  let base = 0;      // punto della canzone (ms) all'istante `at`
  let at = 0;
  let playing = false;
  let timer = null;
  let shown = false;
  let seen = 0;      // ultimo messaggio dal backend: se tace (si è riavviato) il karaoke si chiude

  const position = () => base + (playing ? performance.now() - at : 0);

  function time(msg) {
    if (!shown) return;
    seen = performance.now();
    const drift = msg.position - position();
    // Spotify dà la posizione con qualche decimo di errore: si corregge solo se è vero, o il testo tremerebbe.
    if (Math.abs(drift) > 400 || playing !== msg.playing) {
      base = msg.position;
      at = performance.now();
    }
    playing = msg.playing;
    draw();
  }

  function draw() {
    if (!lines.length) return;
    const i = lineAt(lines, position() + EARLY);
    if (i === current) return;
    current = i;
    rows.forEach((r, n) => {
      r.classList.toggle('now', n === i);
      r.classList.toggle('past', n < i);
    });
    const row = rows[Math.max(i, 0)];
    text.style.transform = `translateY(${view.clientHeight * 0.4 - row.offsetTop - row.offsetHeight / 2}px)`;
  }

  function show(msg) {
    clearInterval(timer);
    const on = !!msg.on;
    box.classList.toggle('hidden', !on);
    button.classList.toggle('on', on);
    if (on !== shown) {
      shown = on;
      onToggle(on);
    }
    seen = performance.now();
    lines = [];
    rows = [];
    current = -2;
    text.style.transform = '';
    text.replaceChildren();
    if (!on) return;
    title.textContent = `🎤 ${msg.song}${msg.artist ? ` – ${msg.artist}` : ''}`;
    view.classList.toggle('still', !msg.lines);
    if (msg.lines) {
      lines = msg.lines;
      rows = lines.map((l) => el('div', 'kar-line', l.text || '♪'));
      text.append(...rows);
      base = msg.position;
      at = performance.now();
      playing = msg.playing;
      draw();
      timer = setInterval(draw, 100);
      return;
    }
    if (msg.plain) {
      text.append(el('div', 'kar-note', 'Questo testo non ha i tempi: scorrilo con il dito'),
        ...msg.plain.split('\n').map((l) => el('div', 'kar-line', l || '\u00a0')));
      view.scrollTop = 0;
      return;
    }
    text.append(el('div', 'kar-note', msg.loading ? 'Cerco il testo…'
      : msg.instrumental ? 'È un brano strumentale: niente da cantare ♪'
        : msg.error ? 'L’archivio dei testi non risponde: riprova tra poco'
          : 'Non ho trovato il testo di questa canzone'));
  }

  setInterval(() => { if (shown && performance.now() - seen > 30000) show({ on: false }); }, 5000);

  /** Per l'avatar: sta cantando (testo a tempo e musica che va)? E che forma ha la bocca adesso? */
  const singing = () => shown && playing && lines.length > 0;
  const mouth = () => (singing() ? mouthAt(lines, position()) : null);

  /** La reazione di sofIA a chi canta: una scritta che compare sul testo e se ne va. */
  function react(msg) {
    if (!shown) return;
    const badge = el('div', `kar-react ${msg.mood}`, msg.text);
    box.append(badge);
    setTimeout(() => badge.remove(), 3200);
  }

  return { button, show, time, react, singing, mouth };
}
