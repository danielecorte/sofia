// Chiosco: orologio (in alto a sinistra) e meteo attuale (in alto a destra).
//  - l'orologio ha più stili; un tocco passa al successivo, la scelta resta anche dopo un riavvio.
//    Si sceglie anche dal menu del chiosco o a voce («metti l'orologio analogico»);
//  - il meteo viene da Open-Meteo (gratuito, senza chiave), aggiornato ogni 15 minuti. Il luogo arriva dal backend
//    (sezione «meteo» delle impostazioni, la stessa che usa lei per «che tempo fa?»); finché non arriva, Santa Giustina.

export const OROLOGI = ['digitale', 'analogico', 'flip', 'neon', 'parole', 'nascosto'];
// Il tocco fa girare tra questi (non «nascosto»: non si potrebbe più toccare per farlo tornare).
const CICLO = OROLOGI.filter((s) => s !== 'nascosto');

const METEO_LUOGO = { nome: 'Santa Giustina', lat: 46.0811, lon: 12.0386 };
// «Santa Giustina (BL)» -> «Santa Giustina»: sullo schermo basta il nome.
const shortName = (s) => String(s).replace(/\s*\([^)]*\)\s*$/, '');
const METEO_OGNI = 15 * 60 * 1000;

const DAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre',
  'ottobre', 'novembre', 'dicembre'];
const SVG = 'http://www.w3.org/2000/svg';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const pad = (n) => String(n).padStart(2, '0');
const dateText = (d) => `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;

// ---------------------------------------------------------------------------------------------- orologio

// Le ore come si dicono: «sono le dieci e un quarto», «è l'una meno cinque», «è mezzogiorno e mezza».
const ORE = ['mezzanotte', 'una', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci',
  'undici', 'mezzogiorno'];
const MINUTI = ['', 'e cinque', 'e dieci', 'e un quarto', 'e venti', 'e venticinque', 'e mezza',
  'meno venticinque', 'meno venti', 'meno un quarto', 'meno dieci', 'meno cinque'];

export function timeInWords(d) {
  let step = Math.round((d.getHours() * 60 + d.getMinutes()) / 5); // a 5 minuti
  let h = Math.floor(step / 12) % 24;
  const m = step % 12;
  if (m >= 7) h = (h + 1) % 24;
  let name;
  if (h === 0) name = 'mezzanotte';
  else if (h === 12) name = 'mezzogiorno';
  else name = ORE[h % 12 || 12];
  const singolare = ['mezzanotte', 'mezzogiorno', 'una'].includes(name);
  const head = singolare ? (name === 'una' ? "è l'una" : `è ${name}`) : `sono le ${name}`;
  const words = `${head} ${MINUTI[m]}`.trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function analogFace() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '-50 -50 100 100');
  const add = (tag, attrs, parent = svg) => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    parent.append(e);
    return e;
  };
  add('circle', { r: 48, class: 'an-face' });
  for (let i = 0; i < 60; i++) {
    const big = i % 5 === 0;
    add('line', {
      x1: 0, y1: big ? -44 : -45.5, x2: 0, y2: -42 + (big ? 5 : 2.5),
      class: big ? 'an-tick big' : 'an-tick', transform: `rotate(${i * 6})`,
    });
  }
  for (let n = 1; n <= 12; n++) {
    const a = (n * 30 - 90) * Math.PI / 180;
    const t = add('text', { x: (Math.cos(a) * 31).toFixed(2), y: (Math.sin(a) * 31 + 3.6).toFixed(2), class: 'an-num' });
    t.textContent = n;
  }
  const hour = add('line', { x1: 0, y1: 6, x2: 0, y2: -24, class: 'an-hour' });
  const min = add('line', { x1: 0, y1: 8, x2: 0, y2: -36, class: 'an-min' });
  const sec = add('g', { class: 'an-sec' });
  add('line', { x1: 0, y1: 11, x2: 0, y2: -40 }, sec);
  add('circle', { r: 2.6 }, sec);
  add('circle', { r: 1.2, class: 'an-pin' });
  return {
    svg,
    set(d) {
      const s = d.getSeconds() + d.getMilliseconds() / 1000;
      const m = d.getMinutes() + s / 60;
      const h = (d.getHours() % 12) + m / 60;
      hour.setAttribute('transform', `rotate(${h * 30})`);
      min.setAttribute('transform', `rotate(${m * 6})`);
      sec.setAttribute('transform', `rotate(${s * 6})`);
    },
  };
}

// Cifre a palette: la metà di sopra si ribalta quando la cifra cambia.
function flipDigit() {
  const card = el('div', 'flip-card');
  const top = el('div', 'flip-top');
  const bottom = el('div', 'flip-bottom');
  const leaf = el('div', 'flip-leaf');
  card.append(top, bottom, leaf);
  let value = null;
  return {
    card,
    set(v) {
      if (v === value) return;
      const old = value ?? v;
      value = v;
      top.textContent = v;
      bottom.textContent = old;
      leaf.textContent = old;
      card.classList.remove('flipping');
      void card.offsetWidth;
      card.classList.add('flipping');
      setTimeout(() => { bottom.textContent = v; }, 300);
    },
  };
}

function buildClock(onTap) {
  const box = el('div', 'hidden');
  box.id = 'orologio';
  box.onclick = (e) => { e.stopPropagation(); onTap(); };
  let style = null;
  let render = () => {};

  const views = {
    digitale() {
      const time = el('div', 'dg-time');
      const hm = el('span');
      const sec = el('span', 'dg-sec');
      time.append(hm, sec);
      const date = el('div', 'clk-date');
      box.append(time, date);
      return (d) => {
        hm.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        sec.textContent = pad(d.getSeconds());
        date.textContent = dateText(d);
      };
    },
    analogico() {
      const face = analogFace();
      const date = el('div', 'clk-date');
      box.append(face.svg, date);
      return (d) => { face.set(d); date.textContent = dateText(d); };
    },
    flip() {
      const row = el('div', 'flip-row');
      const digits = Array.from({ length: 4 }, flipDigit);
      row.append(digits[0].card, digits[1].card, el('div', 'flip-colon', ':'), digits[2].card, digits[3].card);
      const date = el('div', 'clk-date');
      box.append(row, date);
      return (d) => {
        const s = `${pad(d.getHours())}${pad(d.getMinutes())}`;
        digits.forEach((g, i) => g.set(s[i]));
        date.textContent = dateText(d);
      };
    },
    neon() {
      const time = el('div', 'neon-time');
      const date = el('div', 'neon-date');
      box.append(time, date);
      return (d) => {
        const colon = `<span class="neon-colon${d.getSeconds() % 2 ? ' dim' : ''}">:</span>`;
        time.innerHTML = `${pad(d.getHours())}${colon}${pad(d.getMinutes())}`;
        date.textContent = dateText(d);
      };
    },
    parole() {
      const words = el('div', 'pw-words');
      const exact = el('div', 'clk-date');
      box.append(words, exact);
      return (d) => {
        words.textContent = timeInWords(d);
        exact.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())} · ${dateText(d)}`;
      };
    },
    nascosto() { return () => {}; },
  };

  function setStyle(name) {
    style = OROLOGI.includes(name) ? name : 'digitale';
    box.replaceChildren();
    box.className = `clk-${style}`;
    box.classList.toggle('hidden', style === 'nascosto');
    render = views[style]();
    render(new Date());
  }

  // Un battito al secondo, allineato al cambio di secondo; l'analogico gira fluido.
  function tick() {
    render(new Date());
    setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
  }
  function smooth() {
    if (style === 'analogico') render(new Date());
    requestAnimationFrame(smooth);
  }
  tick();
  requestAnimationFrame(smooth);

  return { box, setStyle, style: () => style };
}

// ---------------------------------------------------------------------------------------------- meteo

// Codici WMO di Open-Meteo -> [descrizione, tipo di icona].
function weatherKind(code) {
  if (code === 0) return ['Sereno', 'sereno'];
  if (code === 1) return ['Poco nuvoloso', 'poco'];
  if (code === 2) return ['Parzialmente nuvoloso', 'poco'];
  if (code === 3) return ['Coperto', 'coperto'];
  if (code === 45 || code === 48) return ['Nebbia', 'nebbia'];
  if (code >= 51 && code <= 57) return ['Pioviggine', 'pioggia'];
  if (code === 61 || code === 80) return ['Pioggia debole', 'pioggia'];
  if (code === 63 || code === 81) return ['Pioggia', 'pioggia'];
  if (code === 65 || code === 82) return ['Pioggia forte', 'pioggia'];
  if (code === 66 || code === 67) return ['Pioggia gelata', 'pioggia'];
  if (code === 71 || code === 85) return ['Neve debole', 'neve'];
  if (code === 73) return ['Neve', 'neve'];
  if (code === 75 || code === 86) return ['Neve forte', 'neve'];
  if (code === 77) return ['Nevischio', 'neve'];
  if (code >= 95) return ['Temporale', 'temporale'];
  return ['—', 'coperto'];
}

// Icone disegnate qui (animate dal CSS): sole, luna, nuvole, gocce, fiocchi, fulmine, nebbia.
function weatherIcon(kind, day) {
  const parts = [];
  const sun = (x, y, r) => `<g class="wi-sun" style="transform-origin:${x}px ${y}px">`
    + Array.from({ length: 8 }, (_, i) => `<line x1="${x}" y1="${y - r - 4}" x2="${x}" y2="${y - r - 10}" `
      + `transform="rotate(${i * 45} ${x} ${y})"/>`).join('')
    + `<circle cx="${x}" cy="${y}" r="${r}"/></g>`;
  // Falce di luna: l'arco esterno a sinistra, quello interno più stretto.
  const moon = (x, y, r) => `<path class="wi-moon" d="M${x + r * 0.3} ${y - r} A${r} ${r} 0 0 0 ${x + r * 0.3} ${y + r} `
    + `A${r * 0.3} ${r} 0 0 1 ${x + r * 0.3} ${y - r}Z"/>`;
  const cloud = (cls, dx = 0, dy = 0, s = 1) => `<g class="${cls}" transform="translate(${dx} ${dy}) scale(${s})">`
    + '<path d="M18 52 h40 a12 12 0 0 0 0-24 a16 16 0 0 0-30-4 a12 12 0 0 0-10 28z"/></g>';
  const star = (x, y, d) => `<circle class="wi-star" cx="${x}" cy="${y}" r="1.6" style="animation-delay:${d}s"/>`;

  const celestial = day ? sun : moon;
  if (kind === 'sereno') {
    parts.push(day ? sun(40, 40, 13) : moon(34, 40, 20) + star(60, 18, 0) + star(64, 40, 0.7) + star(48, 60, 1.3));
  } else if (kind === 'poco') {
    parts.push(celestial(day ? 30 : 24, day ? 28 : 26, day ? 11 : 15), cloud('wi-cloud drift', 6, 10, 0.95));
  } else if (kind === 'coperto') {
    parts.push(cloud('wi-cloud back drift-slow', -8, -8, 0.8), cloud('wi-cloud drift', 6, 6, 0.95));
  } else if (kind === 'nebbia') {
    parts.push(cloud('wi-cloud', 2, -6, 0.9));
    for (let i = 0; i < 3; i++) {
      parts.push(`<line class="wi-fog" x1="${14 + i * 4}" y1="${54 + i * 8}" x2="${64 - i * 3}" y2="${54 + i * 8}" `
        + `style="animation-delay:${i * 0.6}s"/>`);
    }
  } else if (kind === 'pioggia' || kind === 'temporale' || kind === 'neve') {
    parts.push(cloud('wi-cloud', -4, -14, 1.1));
    if (kind === 'neve') {
      for (let i = 0; i < 5; i++) {
        parts.push(`<text class="wi-flake" x="${20 + i * 10}" y="62" style="animation-delay:${(i * 0.37) % 1.6}s">❄</text>`);
      }
    } else {
      for (let i = 0; i < 5; i++) {
        parts.push(`<line class="wi-drop" x1="${22 + i * 9}" y1="54" x2="${18 + i * 9}" y2="64" `
          + `style="animation-delay:${(i * 0.23) % 0.9}s"/>`);
      }
      if (kind === 'temporale') parts.push('<path class="wi-bolt" d="M44 40 l-11 20 h9 l-5 18 l17-25 h-9 l6-13z"/>');
    }
  }
  return `<svg viewBox="0 0 80 80" class="wi wi-${kind}">${parts.join('')}</svg>`;
}

function buildWeather(onWeather) {
  const box = el('div', 'hidden');
  box.id = 'meteo';
  const icon = el('div', 'mt-icon');
  const info = el('div', 'mt-info');
  const temp = el('div', 'mt-temp');
  const desc = el('div', 'mt-desc');
  const more = el('div', 'mt-more');
  info.append(temp, desc, more);
  box.append(icon, info);
  let lastKey = '';
  let timer = null;
  let fails = 0;

  async function update() {
    const p = new URLSearchParams({
      latitude: METEO_LUOGO.lat, longitude: METEO_LUOGO.lon, timezone: 'Europe/Rome', forecast_days: 2,
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    });
    clearTimeout(timer);
    try {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${p}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const c = j.current;
      const [text, kind] = weatherKind(c.weather_code);
      const key = `${kind}-${c.is_day}`;
      if (key !== lastKey) { icon.innerHTML = weatherIcon(kind, !!c.is_day); lastKey = key; }
      temp.textContent = `${Math.round(c.temperature_2m)}°`;
      desc.textContent = text;
      const d = j.daily;
      const bits = [`↓${Math.round(d.temperature_2m_min[0])}° ↑${Math.round(d.temperature_2m_max[0])}°`];
      if (d.precipitation_probability_max?.[0] >= 20) bits.push(`☂ ${d.precipitation_probability_max[0]}%`);
      more.textContent = `${bits.join(' · ')}\n${METEO_LUOGO.nome}`;
      box.title = `Percepita ${Math.round(c.apparent_temperature)}° · umidità ${c.relative_humidity_2m}% · `
        + `vento ${Math.round(c.wind_speed_10m)} km/h`;
      box.classList.remove('hidden', 'stale');
      fails = 0;
      // Per il meteo disegnato (cielo.js): com'è adesso, e alba e tramonto di oggi e domani (ora di casa).
      onWeather?.({ code: c.weather_code, kind, isDay: !!c.is_day, wind: c.wind_speed_10m, temp: c.temperature_2m,
                    sunrise: d.sunrise || [], sunset: d.sunset || [] });
    } catch (e) {
      console.warn('meteo non disponibile:', e.message);
      box.classList.add('stale'); // resta l'ultimo dato, sbiadito
      // All'accensione il Wi-Fi arriva dopo sofIA: i primi tentativi sono ravvicinati.
      timer = setTimeout(update, (fails += 1) <= 10 ? 20 * 1000 : 2 * 60 * 1000);
      return;
    }
    timer = setTimeout(update, METEO_OGNI);
  }
  function setPlace({ luogo, lat, lon }) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return;
    const next = { nome: luogo ? shortName(luogo) : METEO_LUOGO.nome, lat: Number(lat), lon: Number(lon) };
    if (next.nome === METEO_LUOGO.nome && next.lat === METEO_LUOGO.lat && next.lon === METEO_LUOGO.lon) return;
    Object.assign(METEO_LUOGO, next);
    clearTimeout(timer);
    update();
  }
  update();
  return { box, setPlace };
}

// ---------------------------------------------------------------------------------------------- insieme

export const _test = { weatherIcon };

export function initWidgets({ onWeather } = {}) {
  const clock = buildClock(() => {
    const i = CICLO.indexOf(clock.style());
    setClockStyle(CICLO[(i + 1) % CICLO.length]);
  });
  const weather = buildWeather(onWeather);
  document.body.append(clock.box, weather.box);

  function setClockStyle(name, save = true) {
    clock.setStyle(name);
    if (save) localStorage.setItem('sofia-orologio', clock.style());
    window.sofia.clockChanged?.(clock.style());
  }
  setClockStyle(localStorage.getItem('sofia-orologio') || 'digitale', false);
  // La scheda del meteo si può nascondere (Impostazioni: solo il meteo disegnato); i dati arrivano lo stesso.
  const showWeatherTile = (on) => weather.box.classList.toggle('nascosto', !on);
  return { setClockStyle, setWeatherPlace: weather.setPlace, showWeatherTile };
}
