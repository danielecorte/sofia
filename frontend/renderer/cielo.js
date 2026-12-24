// Meteo disegnato del chiosco: lo schermo segue il tempo di casa (dati di Open-Meteo dalla scheda del meteo,
// widgets.js). Pioggia e neve cadono dietro di lei, con la pioggia apre l'ombrello; sole, nuvole, nebbia, lampi del
// temporale; di sera si fa buio (alba e tramonto veri), con stelle e luna. Gli strati dietro di lei tingono solo lo
// sfondo; quelli davanti (nebbia, notte leggera, lampo) anche lei, ma poco.
import * as THREE from 'three';
import { sunAt } from './sole.js';

const DAY_FALLBACK = { sunrise: 7 * 60, sunset: 17 * 60 };   // minuti, finché non arrivano i dati veri

function el(tag, id, cls) {
  const e = document.createElement(tag);
  if (id) e.id = id;
  if (cls) e.className = cls;
  return e;
}

const CLOUD_SVG = (fill) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 110"><g fill="${fill}">`
  + '<ellipse cx="70" cy="70" rx="58" ry="34"/><ellipse cx="125" cy="52" rx="62" ry="44"/>'
  + '<ellipse cx="180" cy="72" rx="50" ry="30"/><rect x="40" y="70" width="170" height="34" rx="17"/></g></svg>');

/** Minuti dall'inizio del giorno di una data «2026-12-19T07:45» (ora di casa), o null. */
function minutesOf(iso) {
  const m = /T(\d\d):(\d\d)/.exec(String(iso || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const HOOK = 0.055;   // il manico a uncino, sotto il pugno

/** L'ombrello: cupola a spicchi rosa e bianchi, asta, manico a uncino. Sta in piedi lungo +Y, manico in basso. */
function buildUmbrella() {
  const g = new THREE.Group();
  const canopy = new THREE.Group();
  const N = 8, R = 0.56;
  for (let i = 0; i < N; i++) {
    const geo = new THREE.SphereGeometry(R, 6, 8, (i * 2 * Math.PI) / N, (2 * Math.PI) / N, 0, 1.05);
    const m = new THREE.MeshStandardMaterial({ color: i % 2 ? 0xffffff : 0xf06b9b, roughness: 0.6, side: THREE.DoubleSide });
    canopy.add(new THREE.Mesh(geo, m));
  }
  canopy.scale.set(1, 0.55, 1);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), new THREE.MeshStandardMaterial({ color: 0x5b2a6e }));
  tip.position.y = R * 0.55 + 0.01;
  canopy.add(tip);
  const shaftMat = new THREE.MeshStandardMaterial({ color: 0x5b2a6e, roughness: 0.5 });
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 1, 8), shaftMat);
  const hook = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.01, 8, 16, Math.PI), shaftMat);
  hook.rotation.z = Math.PI;   // l'uncino in giù
  hook.position.set(0.028, -HOOK, 0);
  g.add(canopy, shaft, hook);
  return { group: g, canopy, shaft, hook, radius: R };
}

export function createSky({ scene, camera, canvas, bone }) {
  // ---- strati dietro di lei (dopo lo sfondo, prima della scena 3D)
  const back = el('div', 'cielo-dietro');
  const veil = el('div', null, 'cielo-velo');
  const cover = el('div', null, 'cielo-coperto');   // cielo grigio in alto: copre anche il sole disegnato nello sfondo
  const sunGlow = el('div', null, 'cielo-sole');
  const moon = el('div', null, 'cielo-luna');
  const clouds = el('div', null, 'cielo-nuvole');
  const drops = el('canvas', null, 'cielo-gocce');
  back.append(veil, cover, sunGlow, moon, clouds, drops);
  document.body.prepend(back);
  // ---- strati davanti (sopra di lei, sotto fumetto e pannelli)
  const front = el('div', 'cielo-davanti');
  const fog = el('div', null, 'cielo-nebbia');
  for (let i = 0; i < 3; i++) fog.append(el('div', null, `banco b${i}`));
  const nightFront = el('div', null, 'cielo-notte');
  const flash = el('div', null, 'cielo-lampo');
  front.append(fog, nightFront, flash);
  document.body.append(front);

  const ctx = drops.getContext('2d');
  let W = 0, H = 0;
  const resize = () => { W = drops.width = window.innerWidth; H = drops.height = window.innerHeight; };
  resize();
  window.addEventListener('resize', resize);

  const state = { on: true, weather: null, night: 0, dusk: 0, rain: 0, snow: 0, wind: 0, storm: false, nextFlash: 8 };
  const parts = [];
  const stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random() * 0.55, r: 0.6 + Math.random() * 1.3,
                                                    p: Math.random() * 6.28 }));
  let cloudKey = '';

  function setClouds(n, dark) {
    const key = `${n}-${dark}`;
    if (key === cloudKey) return;
    cloudKey = key;
    clouds.replaceChildren();
    for (let i = 0; i < n; i++) {
      const c = el('img', null, 'nuvola');
      c.src = CLOUD_SVG(dark ? (i % 2 ? '#8f97a6' : '#a3aab6') : (i % 2 ? '#ffffff' : '#f3f6fb'));
      const w = 200 + Math.random() * 180;
      c.style.width = `${w}px`;
      c.style.top = `${2 + Math.random() * 24}%`;
      c.style.animationDuration = `${70 + Math.random() * 70}s`;
      c.style.animationDelay = `${-Math.random() * 140}s`;
      c.style.opacity = String(0.75 + Math.random() * 0.25);
      clouds.append(c);
    }
  }

  // Quanto è notte adesso (0 giorno, 1 notte) e quanto è tramonto/alba (colori caldi), dai minuti di alba e tramonto.
  function skyTime(now = new Date()) {
    const w = state.weather;
    const rise = minutesOf(w?.sunrise?.[0]) ?? DAY_FALLBACK.sunrise;
    const set = minutesOf(w?.sunset?.[0]) ?? DAY_FALLBACK.sunset;
    const m = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const ramp = (a, b) => Math.min(1, Math.max(0, (m - a) / (b - a)));
    // Sera: dal tramonto -20' a +40' si fa buio; mattina: da alba -40' a +20' si fa chiaro.
    const night = m < 12 * 60 ? 1 - ramp(rise - 40, rise + 20) : ramp(set - 20, set + 40);
    const dusk = Math.max(0, 1 - Math.abs(m - set) / 45) + Math.max(0, 1 - Math.abs(m - rise) / 45);
    return { night, dusk: Math.min(1, dusk), rise, set };
  }

  // Il sole segue l'ora (ogni 30 secondi, un paio di pixel per volta). Col meteo disegnato spento resta fermo.
  function moveSun(kind, night) {
    const now = new Date();
    const t = skyTime(now);
    const m = state.on ? now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60 : t.rise + (t.set - t.rise) * 0.7;
    const s = sunAt(m, t.rise, t.set, document.body.dataset.sfondo);
    const seen = !state.on || kind === 'sereno' || kind === 'poco';
    const css = document.body.style;
    css.setProperty('--sole-x', s.x.toFixed(2));
    css.setProperty('--sole-y', s.y.toFixed(2));
    css.setProperty('--sole-r', String(s.size));
    css.setProperty('--sole-c', s.color);
    css.setProperty('--sole-raggi', s.rays.toFixed(2));
    css.setProperty('--sole-a', (s.size && seen ? 1 - night : 0).toFixed(2));
  }
  new MutationObserver(() => apply()).observe(document.body, { attributes: true, attributeFilter: ['data-sfondo'] });

  function apply() {
    const w = state.weather;
    const kind = w?.kind || 'sereno', code = w?.code ?? 0;
    const t = skyTime();
    state.night = t.night; state.dusk = t.dusk;
    // Pioggia: pioviggine leggera, pioggia, forte; temporale con i lampi. Neve.
    state.rain = kind === 'pioggia' ? (code <= 57 ? 0.35 : [61, 80, 66].includes(code) ? 0.6 : [65, 82, 67].includes(code) ? 1.2 : 0.9)
      : kind === 'temporale' ? 1.3 : 0;
    state.snow = kind === 'neve' ? ([71, 85, 77].includes(code) ? 0.5 : [75, 86].includes(code) ? 1.3 : 0.9) : 0;
    state.storm = kind === 'temporale';
    state.wind = Math.min(1, (w?.wind || 0) / 40);
    const wet = state.rain > 0 || state.snow > 0 || state.storm;
    setClouds(kind === 'sereno' ? 0 : kind === 'poco' ? 3 : kind === 'nebbia' ? 2 : 5, wet || kind === 'coperto');
    document.body.dataset.cielo = state.on ? kind : '';
    // Velo sullo sfondo: grigio col brutto tempo, blu notte di sera (e arancio al tramonto).
    const grey = !state.on ? 0 : kind === 'coperto' ? 0.25 : kind === 'nebbia' ? 0.3 : wet ? 0.38 : 0;
    const n = state.on ? state.night : 0;
    moveSun(kind, n);
    veil.style.background = `linear-gradient(to bottom, rgba(12,16,48,${(0.72 * n).toFixed(3)}), rgba(20,24,60,${(0.55 * n).toFixed(3)})),`
      + `linear-gradient(to top, rgba(255,140,80,${(0.35 * state.dusk * (state.on ? 1 : 0)).toFixed(3)}), rgba(255,140,80,0) 60%),`
      + `linear-gradient(rgba(90,100,115,${grey.toFixed(3)}), rgba(90,100,115,${grey.toFixed(3)}))`;
    nightFront.style.opacity = String(0.3 * n);
    cover.style.opacity = String(!state.on ? 0 : wet ? 0.95 : kind === 'coperto' ? 0.8 : kind === 'nebbia' ? 0.7 : 0);
    sunGlow.style.opacity = String(state.on && (kind === 'sereno' || kind === 'poco') ? (1 - n) * (kind === 'sereno' ? 1 : 0.6) : 0);
    moon.style.opacity = String(state.on && !wet && kind !== 'coperto' && kind !== 'nebbia' ? n : 0);
    clouds.style.opacity = String(state.on ? 1 - 0.55 * n : 0);
    fog.style.opacity = String(state.on && kind === 'nebbia' ? 1 - 0.55 * n : 0);   // di notte la nebbia non brilla
    back.classList.toggle('hidden', !state.on);
    front.classList.toggle('hidden', !state.on);
  }
  setInterval(apply, 30 * 1000);   // il buio della sera arriva piano

  function spawn(snow, anywhere = false) {
    const y0 = anywhere ? Math.random() * H : -10 - Math.random() * H * 0.3;
    return snow
      ? { x: Math.random() * W, y: y0, v: 30 + Math.random() * 50, r: 1.2 + Math.random() * 2.6, p: Math.random() * 6.28 }
      : { x: Math.random() * (W + 200) - 100, y: y0, v: 650 + Math.random() * 350, l: 16 + Math.random() * 16 };
  }

  let last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!state.on) { ctx.clearRect(0, 0, W, H); return; }
    ctx.clearRect(0, 0, W, H);
    // Stelle di notte, col cielo sgombro.
    const clear = !state.rain && !state.snow && !['coperto', 'nebbia'].includes(state.weather?.kind);
    if (state.night > 0.05 && clear) {
      for (const s of stars) {
        const a = state.night * (0.45 + 0.55 * Math.sin(now / 900 + s.p) ** 2);
        ctx.fillStyle = `rgba(255,255,240,${a.toFixed(3)})`;
        ctx.beginPath(); ctx.arc(s.x * W, s.y * H, s.r, 0, 6.283); ctx.fill();
      }
    }
    const snow = state.snow > 0;
    const want = Math.round((snow ? 160 * state.snow : 260 * state.rain) * (W / 1024));
    if (parts.length && (parts[0].r !== undefined) !== snow) parts.length = 0;   // da pioggia a neve o viceversa
    while (parts.length < want) parts.push(spawn(snow, true));
    if (parts.length > want) parts.length = want;
    const slant = 0.12 + 0.35 * state.wind;
    if (snow) {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      for (const f of parts) {
        f.y += f.v * dt; f.p += dt; f.x += (Math.sin(f.p) * 18 + 40 * state.wind) * dt;
        if (f.y > H + 5) Object.assign(f, spawn(true), { y: -5 });
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
      }
    } else if (parts.length) {
      ctx.strokeStyle = state.night > 0.5 ? 'rgba(190,205,235,0.6)' : 'rgba(235,242,255,0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (const d of parts) {
        d.y += d.v * dt; d.x += d.v * slant * dt;
        if (d.y > H + 20) Object.assign(d, spawn(false), { y: -20 });
        ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - d.l * slant, d.y - d.l);
      }
      ctx.stroke();
    }
    // Temporale: ogni tanto un lampo (doppio, come quelli veri).
    if (state.storm) {
      state.nextFlash -= dt;
      if (state.nextFlash <= 0) {
        flash.classList.remove('via'); void flash.offsetWidth; flash.classList.add('via');
        state.nextFlash = 7 + Math.random() * 14;
      }
    }
  }
  requestAnimationFrame(frame);

  // ---- ombrello
  const umb = buildUmbrella();
  umb.group.visible = false;
  scene.add(umb.group);
  let open = 0;
  const hand = new THREE.Vector3(), head = new THREE.Vector3(), grip = new THREE.Vector3();

  return {
    /** Gli ultimi dati del meteo (temperatura, tipo di tempo, giorno o notte), o null. */
    weather: () => state.weather,
    /** Il meteo disegnato è acceso (Impostazioni). */
    enabled: () => state.on,
    /** Dati nuovi dalla scheda del meteo. */
    setWeather(w) { state.weather = w; apply(); },
    /** Impostazioni: false = niente meteo disegnato (resta solo la scheda). */
    setEnabled(on) { state.on = !!on; apply(); },
    /** Alba e tramonto di oggi (minuti) e di domani, per sapere quando dormire e svegliarsi. */
    times() {
      const w = state.weather;
      return {
        rise: minutesOf(w?.sunrise?.[0]) ?? DAY_FALLBACK.sunrise,
        set: minutesOf(w?.sunset?.[0]) ?? DAY_FALLBACK.sunset,
      };
    },
    /** Piove (e il meteo disegnato è acceso): lei può aprire l'ombrello. */
    raining() { return state.on && state.rain > 0; },
    /** L'ombrello segue la mano destra; `want` = lo tiene in mano (sveglia e in piedi), altrimenti si chiude. */
    update(dt, want) {
      const target = want && state.on && state.rain > 0 ? 1 : 0;
      const k = 1 - Math.exp(-8 * dt);
      open += (target - open) * k;
      umb.group.visible = open > 0.02;
      if (!umb.group.visible) return;
      const h = bone('rightHand'), hd = bone('head');
      if (!h || !hd) return;
      // L'asta passa nel pugno: tra le nocche e le dita piegate del medio, non dal polso.
      const k1 = bone('rightMiddleProximal'), k2 = bone('rightMiddleIntermediate');
      if (k1 && k2) hand.copy(k1.getWorldPosition(grip)).add(k2.getWorldPosition(head)).multiplyScalar(0.5);
      else h.getWorldPosition(hand);
      hd.getWorldPosition(head);
      const top = head.y + 0.42;
      const L = Math.max(0.3, top - hand.y);
      // L'asta parte dalla mano e si inclina perché la cupola stia sopra la testa.
      const dx = (head.x - hand.x) * 0.25, dz = (head.z - hand.z) * 0.25;   // quasi dritto: la cupola copre già la testa
      umb.group.position.copy(hand);
      umb.group.rotation.set(Math.atan2(dz, L), 0, -Math.atan2(dx, L));
      umb.shaft.scale.y = L + HOOK; umb.shaft.position.y = (L - HOOK) / 2;   // dal manico in su
      umb.canopy.position.y = L - umb.radius * 0.55;   // la punta della cupola in cima all'asta
      // Si apre: gli spicchi si allargano dall'asta.
      umb.canopy.scale.set(0.15 + 0.85 * open, 0.55 * (0.6 + 0.4 * open), 0.15 + 0.85 * open);
    },
  };
}
