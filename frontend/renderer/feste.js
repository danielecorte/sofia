// Costumi delle feste (chiosco): nei giorni di festa sofIA si veste a tema da sola. Un costume è fatto di colori per
// i vestiti che ha già (sopra il look scelto nell'editor, senza salvarli) e di accessori 3D (accessori.js li attacca
// alle ossa). A voce si può chiederne uno in un altro giorno, o farselo togliere: vale fino a mezzanotte.
import * as THREE from 'three';

const toon = (hex, extra) => new THREE.MeshToonMaterial({ color: new THREE.Color(hex), ...extra });

// ------------------------------------------------------------------ il calendario

/** Domenica di Pasqua (algoritmo gregoriano di Meeus). */
export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** La festa di quel giorno, o «». */
export function holiday(d = new Date()) {
  const md = (d.getMonth() + 1) * 100 + d.getDate();
  // Giorni da Pasqua, a mezzogiorno: il cambio dell'ora legale non li sposta.
  const p = easter(d.getFullYear());
  const days = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(p.getFullYear(), p.getMonth(), p.getDate())) / 86400000);
  if (md >= 1224 && md <= 1226) return 'natale';
  if (md === 1231 || md === 101) return 'capodanno';
  if (md === 106) return 'befana';
  if (days >= 0 && days <= 1) return 'pasqua';
  if (md === 214) return 'san_valentino';
  if (days >= -52 && days <= -47) return 'carnevale';   // da giovedì a martedì grasso
  if (md === 308) return 'festa_della_donna';
  if (md === 425 || md === 602) return 'tricolore';
  if (md === 815) return 'ferragosto';
  if (md === 1031) return 'halloween';
  return '';
}

/** colors: parti del modello (look.js). on: accessori. off: quelli del meteo che non ci stanno insieme. */
export const COSTUMES = {
  natale: { colors: { tops: '#c3202f', bottoms: '#c3202f', onepiece: '#c3202f', accessory: '#e2b33c', shoes: '#4a2f27' },
    on: ['babbo'], off: ['paraorecchie', 'paglia', 'fiocco', 'occhiali'] },
  capodanno: { colors: { tops: '#2a2540', bottoms: '#2a2540', onepiece: '#2a2540', accessory: '#e2b33c', shoes: '#e2b33c' },
    on: ['cilindro'], off: ['paraorecchie', 'paglia', 'fiocco', 'occhiali'] },
  befana: { colors: { tops: '#6b4b7d', bottoms: '#7a5236', onepiece: '#6b4b7d', accessory: '#d98a2b', shoes: '#4a2f27' },
    on: ['befana', 'calza'], off: ['paraorecchie', 'paglia', 'fiocco', 'occhiali', 'fiori', 'muffole'] },
  san_valentino: { colors: { tops: '#e0567f', bottoms: '#c22a4d', onepiece: '#e0567f', accessory: '#c22a4d', shoes: '#c22a4d' },
    on: ['cuori'], off: ['paraorecchie', 'paglia', 'fiocco'] },
  carnevale: { colors: { tops: '#7a3fb0', bottoms: '#e8a41c', onepiece: '#7a3fb0', accessory: '#1f9e8f', shoes: '#d8325f' },
    on: ['giullare', 'maschera'], off: ['paraorecchie', 'paglia', 'fiocco', 'occhiali'] },
  festa_della_donna: { colors: { tops: '#e9bd2f', onepiece: '#e9bd2f', accessory: '#4f9d4f' },
    on: ['mimosa'], off: ['paglia', 'fiocco', 'paraorecchie'] },
  pasqua: { colors: { tops: '#a78bd6', bottoms: '#e79ab8', onepiece: '#a78bd6', accessory: '#f0cf5a', shoes: '#f4f4f4' },
    on: ['coniglio', 'cestino'], off: ['paraorecchie', 'paglia', 'fiocco', 'fiori', 'muffole'] },
  tricolore: { colors: { tops: '#1d8a4a', bottoms: '#f2f2f2', onepiece: '#1d8a4a', accessory: '#cd2a37', shoes: '#cd2a37' },
    on: ['coccarda'], off: [] },
  ferragosto: { colors: { tops: '#23a6b8', bottoms: '#f08a4b', onepiece: '#23a6b8', accessory: '#f0cf5a' },
    on: ['paglia', 'occhiali', 'collana'], off: ['fiocco', 'fiori', 'paraorecchie', 'sciarpa', 'muffole'] },
  halloween: { colors: { tops: '#35283f', bottoms: '#d9641c', onepiece: '#35283f', accessory: '#d9641c', shoes: '#2b2330' },
    on: ['strega', 'zucca'], off: ['paraorecchie', 'paglia', 'fiocco', 'occhiali', 'fiori', 'muffole'] },
};

// Quello che toglie per dormire: starebbe scomodo sul cuscino.
export const DAY_ONLY = new Set(['babbo', 'cilindro', 'befana', 'cuori', 'giullare', 'maschera', 'mimosa', 'coniglio', 'strega',
  'collana', 'cestino', 'zucca', 'calza', 'paglia', 'occhiali']);

/** Quello che si indossa oggi: la scelta fatta a voce, se è di oggi, altrimenti la festa. */
export function costumeFor(choice, d = new Date()) {
  const today = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  if (choice?.day === today && (choice.name === '' || choice.name in COSTUMES)) return choice.name;
  return holiday(d);
}

// ------------------------------------------------------------------ gli accessori

const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  return m;
};

/** Un cono morbido lungo una curva: grosso r0 alla base, r1 in punta. */
function softCone(points, r0, r1, mat) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const N = 24, R = 24;
  const geo = new THREE.TubeGeometry(curve, N, 1, R, false);
  const pos = geo.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = Math.floor(i / (R + 1)) / N;
    curve.getPointAt(t, c);
    v.fromBufferAttribute(pos, i).sub(c).multiplyScalar(r0 + (r1 - r0) * t).add(c);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat);
}

function fluffRing(r, thick, mat) {
  const g = new THREE.Group();
  const n = 22;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    g.add(mesh(new THREE.IcosahedronGeometry(thick * (i % 2 ? 1 : 1.12), 2), mat, Math.cos(a) * r, 0, Math.sin(a) * r));
  }
  return g;
}

function santaHat(r) {
  const g = new THREE.Group();
  const red = toon('#d0212f'), white = toon('#fbf7f2');
  g.add(fluffRing(r * 0.97, r * 0.2, white));
  g.add(softCone([[0, 0, 0], [0, r * 0.55, 0], [r * 0.25, r * 1.1, -r * 0.05], [r * 0.95, r * 1.12, 0], [r * 1.35, r * 0.55, 0.01]], r * 0.98, r * 0.12, red));
  g.add(mesh(new THREE.IcosahedronGeometry(r * 0.27, 2), white, r * 1.38, r * 0.42, 0.01));
  return g;
}

function star(r, mat) {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2, q = i % 2 ? r * 0.45 : r;
    s[i ? 'lineTo' : 'moveTo'](Math.cos(a) * q, Math.sin(a) * q);
  }
  return new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: r * 0.25, bevelEnabled: false }), mat);
}

/** Cilindro di Capodanno, con l'anno nuovo sulla fascia. */
function topHat(r) {
  const g = new THREE.Group();
  const black = toon('#2b2540'), gold = toon('#f0c23e');
  g.add(mesh(new THREE.CylinderGeometry(r * 0.86, r * 0.76, r * 1.15, 32), black, 0, r * 0.57, 0));
  const brim = mesh(new THREE.CylinderGeometry(r * 1.28, r * 1.28, 0.01, 40), black);
  const edge = mesh(new THREE.TorusGeometry(r * 1.28, 0.005, 6, 48), gold);
  edge.rotation.x = Math.PI / 2;
  g.add(brim, edge);
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 128;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Fascia: davanti l'anno (un quarto di giro), dietro solo oro.
  const h = r * 0.46;
  g.add(mesh(new THREE.CylinderGeometry(r * 0.815, r * 0.785, h, 32, 1, true), gold, 0, h / 2 + 0.004, 0));
  g.add(mesh(new THREE.CylinderGeometry(r * 0.825, r * 0.795, h, 24, 1, true, -0.85, 1.7), new THREE.MeshBasicMaterial({ map: tex }), 0, h / 2 + 0.004, 0));
  g.userData.dress = () => {
    const d = new Date();
    const c = canvas.getContext('2d');
    c.fillStyle = '#f0c23e'; c.fillRect(0, 0, 512, 128);
    c.fillStyle = '#2b2540'; c.font = 'bold 118px "Noto Sans", sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(String(d.getFullYear() + (d.getMonth() > 5 ? 1 : 0)), 256, 70);
    tex.needsUpdate = true;
  };
  const s = star(r * 0.26, gold);
  s.position.set(r * 0.62, r * 1.18, r * 0.3); s.rotation.z = 0.3;
  g.add(s);
  return g;
}

function pointedHat(r, { cloth, band, buckle, patch }) {
  const g = new THREE.Group();
  const mat = toon(cloth);
  g.add(mesh(new THREE.CylinderGeometry(r * 1.6, r * 1.68, 0.01, 40), mat));
  g.add(softCone([[0, 0, 0], [0, r * 0.7, 0], [r * 0.08, r * 1.3, -0.01], [r * 0.4, r * 1.75, -0.02]], r * 0.9, r * 0.05, mat));
  g.add(mesh(new THREE.CylinderGeometry(r * 0.84, r * 0.93, r * 0.24, 32, 1, true), toon(band), 0, r * 0.13, 0));
  if (buckle) {
    const b = new THREE.Mesh(new THREE.TorusGeometry(r * 0.15, r * 0.035, 4, 4), toon('#f0c23e'));
    b.rotation.z = Math.PI / 4;
    b.position.set(0, r * 0.13, r * 0.93);
    g.add(b);
  }
  if (patch) {
    const p = mesh(new THREE.BoxGeometry(r * 0.32, r * 0.3, 0.006), toon(patch), -r * 0.2, r * 0.52, r * 0.72);
    p.rotation.set(-0.36, -0.3, 0.15);
    g.add(p);
  }
  return g;
}

function heart(r, mat) {
  const s = new THREE.Shape();
  s.moveTo(0, -r);
  s.bezierCurveTo(-r * 0.4, -r * 0.55, -r * 1.15, -r * 0.1, -r * 1.05, r * 0.45);
  s.bezierCurveTo(-r * 0.95, r * 1.05, -r * 0.2, r * 1.05, 0, r * 0.45);
  s.bezierCurveTo(r * 0.2, r * 1.05, r * 0.95, r * 1.05, r * 1.05, r * 0.45);
  s.bezierCurveTo(r * 1.15, -r * 0.1, r * 0.4, -r * 0.55, 0, -r);
  const geo = new THREE.ExtrudeGeometry(s, { depth: r * 0.35, bevelEnabled: true, bevelSize: r * 0.12, bevelThickness: r * 0.12, bevelSegments: 3 });
  return new THREE.Mesh(geo, mat);
}

/** Cerchietto con due antenne a molla: R = metà larghezza della testa, h = altezza sopra l'origine. */
function headband(R, h, color, tip) {
  const g = new THREE.Group();
  const arc = new THREE.Mesh(new THREE.TorusGeometry(R, 0.007, 8, 40, Math.PI), toon(color));
  arc.scale.y = h / R;
  g.add(arc);
  for (const side of [-1, 1]) {
    const stem = mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.07, 6), toon(color), side * R * 0.5, h * 0.87 + 0.03, 0);
    stem.rotation.z = -side * 0.3;
    const t = tip();
    t.position.set(side * (R * 0.5 + 0.018), h * 0.87 + 0.085, 0);
    t.rotation.z = -side * 0.25;
    g.add(stem, t);
  }
  return g;
}

function bunnyEars(R, h) {
  const g = new THREE.Group();
  const white = toon('#fbf6f4'), pink = toon('#f6a8c2');
  const arc = new THREE.Mesh(new THREE.TorusGeometry(R, 0.008, 8, 40, Math.PI), white);
  arc.scale.y = h / R;
  g.add(arc);
  for (const side of [-1, 1]) {
    const ear = new THREE.Group();
    const out = mesh(new THREE.CapsuleGeometry(0.03, 0.12, 8, 18), white, 0, 0.085, 0);
    out.scale.z = 0.45;
    const ins = mesh(new THREE.CapsuleGeometry(0.017, 0.1, 6, 14), pink, 0, 0.083, 0.009);
    ins.scale.z = 0.4;
    ear.add(out, ins);
    ear.position.set(side * R * 0.42, h * 0.88, 0);
    ear.rotation.z = -side * 0.2;
    g.add(ear);
  }
  return g;
}

function jesterHat(r) {
  const g = new THREE.Group();
  const cols = ['#d8325f', '#1f9e8f', '#7a3fb0'];
  const bell = toon('#f0c23e');
  const cap = new THREE.Mesh(new THREE.SphereGeometry(r * 0.99, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), toon(cols[2]));
  cap.scale.y = 0.72;
  g.add(cap);
  [[-1, 0], [1, 1], [0, 2]].forEach(([dir, i]) => {
    const path = dir ? [[dir * r * 0.25, r * 0.3, 0], [dir * r * 0.85, r * 0.85, 0], [dir * r * 1.4, r * 0.8, 0], [dir * r * 1.6, r * 0.3, 0.01]]
      : [[0, r * 0.35, 0], [0, r * 1.0, 0], [r * 0.12, r * 1.35, 0.02], [r * 0.3, r * 1.45, 0.04]];
    g.add(softCone(path, r * 0.55, r * 0.07, toon(cols[i])));
    g.add(mesh(new THREE.SphereGeometry(r * 0.13, 14, 10), bell, ...path[3]));
  });
  const n = 9;   // il bordo a punte
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    g.add(mesh(new THREE.SphereGeometry(r * 0.15, 12, 8), i % 2 ? bell : toon(cols[i % 3]), Math.sin(a) * r * 0.97, 0, Math.cos(a) * r * 0.97));
  }
  return g;
}

/** Mascherina: due lenti a mandorla forate, con il bordo d'oro. */
function eyeMask(gap) {
  const g = new THREE.Group();
  const w = gap * 1.02, h = gap * 0.46;
  const s = new THREE.Shape();
  s.moveTo(0, h * 0.42);
  s.bezierCurveTo(w * 0.35, h * 1.05, w * 0.85, h * 0.95, w * 1.12, h * 1.25);
  s.bezierCurveTo(w * 1.1, h * 0.2, w * 0.95, -h * 0.85, w * 0.45, -h * 0.85);
  s.bezierCurveTo(w * 0.2, -h * 0.85, w * 0.12, -h * 0.3, 0, -h * 0.25);
  s.bezierCurveTo(-w * 0.12, -h * 0.3, -w * 0.2, -h * 0.85, -w * 0.45, -h * 0.85);
  s.bezierCurveTo(-w * 0.95, -h * 0.85, -w * 1.1, h * 0.2, -w * 1.12, h * 1.25);
  s.bezierCurveTo(-w * 0.85, h * 0.95, -w * 0.35, h * 1.05, 0, h * 0.42);
  for (const side of [-1, 1]) {
    const hole = new THREE.Path();
    hole.absellipse(side * gap * 0.5, 0, gap * 0.33, h * 0.56, 0, Math.PI * 2, true);
    s.holes.push(hole);
  }
  const geo = new THREE.ShapeGeometry(s, 24);
  const pos = geo.attributes.position;   // segue la curva del viso
  for (let i = 0; i < pos.count; i++) pos.setZ(i, -((pos.getX(i) / gap) ** 2) * gap * 0.32);
  geo.computeVertexNormals();
  g.add(new THREE.Mesh(geo, toon('#d8325f', { side: THREE.DoubleSide })));
  for (const side of [-1, 1]) {
    const rim = new THREE.Mesh(new THREE.TorusGeometry(gap * 0.33, 0.0022, 6, 32), toon('#f0c23e'));
    rim.scale.y = (h * 0.56) / (gap * 0.33);
    rim.position.set(side * gap * 0.5, 0, -gap * 0.07);
    rim.rotation.y = side * 0.3;
    g.add(rim);
  }
  return g;
}

function mimosa() {
  const g = new THREE.Group();
  const yellow = [toon('#ffd62e'), toon('#ffe56b')], green = toon('#5d9e57');
  for (let i = 0; i < 26; i++) {
    const t = i / 26, a = i * 2.4;
    const q = 0.034 * (1 - t * 0.55);
    g.add(mesh(new THREE.SphereGeometry(0.0095, 10, 8), yellow[i % 2], Math.cos(a) * q + t * 0.05, Math.sin(a) * q - t * 0.045, 0.012 * Math.cos(a * 1.7) + 0.008));
  }
  for (const [x, y, z] of [[-0.03, 0.03, 0.9], [0.02, 0.045, -0.3], [-0.045, -0.012, 1.7]]) {
    const leaf = mesh(new THREE.SphereGeometry(0.028, 10, 8), green, x, y, -0.006);
    leaf.scale.set(0.35, 1.1, 0.2);
    leaf.rotation.z = z;
    g.add(leaf);
  }
  return g;
}

function cockade() {
  const g = new THREE.Group();
  // Al centro il verde, poi bianco e rosso: l'ordine della coccarda italiana.
  [['#cd2a37', 0.036, 0], ['#f7f7f4', 0.025, 0.004], ['#1d8a4a', 0.014, 0.008]].forEach(([c, r, z]) => {
    const d = mesh(new THREE.CylinderGeometry(r, r, 0.006, 28), toon(c), 0, 0, z);
    d.rotation.x = Math.PI / 2;
    g.add(d);
  });
  ['#1d8a4a', '#f7f7f4', '#cd2a37'].forEach((c, i) => {
    const t = mesh(new THREE.BoxGeometry(0.013, 0.065, 0.003), toon(c), (i - 1) * 0.013, -0.055, -0.004);
    t.rotation.z = (i - 1) * 0.12;
    g.add(t);
  });
  return g;
}

/** Collana di fiori: gira dietro il collo e davanti si appoggia sul petto. surface(x, y) = quanto sporge lì il corpo.
 *  Origine: il collo. */
function lei(neck, r, surface) {
  const g = new THREE.Group();
  const cols = ['#ff6f9c', '#ffffff', '#ffd54a', '#ff9d4a', '#c98bff'].map((c) => toon(c));
  const n = 21;
  for (let i = 0; i < n; i++) {
    const a = (i / (n - 1) - 0.5) * Math.PI;   // da una spalla all'altra, passando davanti
    const x = Math.sin(a) * r * 1.25, y = -0.035 - Math.cos(a) * r * 2;
    const z = surface(neck.x + x, neck.y + y);
    const f = mesh(new THREE.IcosahedronGeometry(0.0165, 1), cols[i % cols.length], x, y, (z === null ? 0.05 : z - neck.z) + 0.006);
    f.rotation.set(i, i * 2, 0);
    g.add(f);
  }
  return g;
}

function basketHandle(R, h, mat) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(R, 0.006, 8, 28, Math.PI), mat);
  m.scale.y = h / R;
  m.position.y = -h;
  return m;
}

/** Cestino con le uova: la mano tiene il manico all'origine. */
function eggBasket() {
  const g = new THREE.Group();
  const straw = toon('#cf9a55'), dark = toon('#a97538');
  g.add(basketHandle(0.062, 0.1, dark));
  g.add(mesh(new THREE.CylinderGeometry(0.068, 0.05, 0.06, 24), straw, 0, -0.13, 0));
  for (const y of [-0.102, -0.128, -0.155]) {
    const ring = mesh(new THREE.TorusGeometry(0.068 - (-0.1 - y) * 0.3, 0.005, 6, 28), dark, 0, y, 0);
    ring.rotation.x = Math.PI / 2;
    g.add(ring);
  }
  ['#ff9fb8', '#9fd8ef', '#ffe07a', '#b8e0a0', '#cdb3f2'].forEach((c, i) => {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const egg = mesh(new THREE.SphereGeometry(0.021, 16, 12), toon(c), Math.sin(a) * 0.035, -0.09, Math.cos(a) * 0.035);
    egg.scale.y = 1.3;
    egg.rotation.set(Math.cos(a) * 0.4, 0, -Math.sin(a) * 0.4);
    g.add(egg);
  });
  return g;
}

function pumpkin() {
  const g = new THREE.Group();
  const orange = toon('#ee7a1f'), glow = new THREE.MeshBasicMaterial({ color: 0xffdf6b }), y = -0.13;
  g.add(basketHandle(0.05, 0.085, toon('#3a3040')));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const s = mesh(new THREE.SphereGeometry(0.043, 16, 12), orange, Math.sin(a) * 0.027, y, Math.cos(a) * 0.027);
    s.scale.y = 1.12;
    g.add(s);
  }
  g.add(mesh(new THREE.CylinderGeometry(0.007, 0.01, 0.024, 8), toon('#5b7f3a'), 0, y + 0.055, 0));
  const tri = (x, yy, s, up) => {
    const t = mesh(new THREE.CircleGeometry(s, 3), glow, x, y + yy, 0.0715);
    t.rotation.z = up ? Math.PI / 2 : -Math.PI / 2;
    return t;
  };
  g.add(tri(-0.019, 0.013, 0.0115, true), tri(0.019, 0.013, 0.0115, true));
  const smile = mesh(new THREE.CircleGeometry(0.025, 20, Math.PI, Math.PI), glow, 0, y - 0.008, 0.0715);
  smile.scale.y = 0.72;
  g.add(smile);
  g.add(mesh(new THREE.PlaneGeometry(0.009, 0.007), orange, -0.006, y - 0.0115, 0.0722));   // un dente
  return g;
}

/** La calza della Befana, piena di dolci. */
function stocking() {
  const g = new THREE.Group();
  const red = toon('#cf3446'), cream = toon('#fbf3e4');
  const leg = mesh(new THREE.CapsuleGeometry(0.031, 0.09, 8, 18), red, 0, -0.085, 0);
  const foot = mesh(new THREE.CapsuleGeometry(0.029, 0.045, 8, 18), red, 0.027, -0.142, 0.012);
  foot.rotation.set(0, -0.3, Math.PI / 2 - 0.15);
  g.add(leg, foot, mesh(new THREE.SphereGeometry(0.0305, 16, 12), cream, 0.058, -0.139, 0.02));
  g.add(mesh(new THREE.CylinderGeometry(0.038, 0.037, 0.026, 22), cream, 0, -0.028, 0));
  const cane = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[0.012, -0.03, 0], [0.012, 0.03, 0],
    [0.026, 0.048, 0], [0.04, 0.032, 0]].map((p) => new THREE.Vector3(...p))), 20, 0.005, 8), toon('#f7f4ee'));
  g.add(cane, mesh(new THREE.SphereGeometry(0.015, 14, 10), toon('#f0c23e'), -0.015, -0.006, 0.008),
    mesh(new THREE.SphereGeometry(0.012, 14, 10), toon('#3a3040'), 0.002, -0.006, 0.02));
  return g;
}

/** Tutti gli accessori delle feste, attaccati con add(nome, oggetto, osso, punto nel mondo). r = raggio della testa;
 *  eye = { x, y, z, gap }; neck e chest = punti nel mondo, o assenti. Restituisce quelli da tenere in mano. */
export function festiveItems({ add, info, r, eye, head, chestBone, neck, chestFront, surface }) {
  const top = (dy, dz = -0.01) => new THREE.Vector3(info.cx, info.top - dy, info.cz + dz);
  const hat = (name, obj, dy, rx = -0.18, rz = 0) => { obj.rotation.set(rx, 0, rz); add(name, obj, head, top(dy)); };
  hat('babbo', santaHat(r * 0.98), r * 0.6);
  hat('cilindro', topHat(r * 0.72), r * 0.24, -0.1, -0.16);
  hat('strega', pointedHat(r * 0.97, { cloth: '#3d2f4a', band: '#e8741f', buckle: true }), r * 0.58);
  hat('befana', pointedHat(r * 0.97, { cloth: '#7a5236', band: '#a8323e', patch: '#d9a441' }), r * 0.58);
  hat('giullare', jesterHat(r * 1.0), r * 0.68);
  const bandY = eye.y - 0.01, bandH = info.top + 0.006 - bandY;
  const onEars = new THREE.Vector3(info.cx, bandY, info.cz);
  add('cuori', headband(info.width * 0.455, bandH, '#c22a4d', () => heart(0.024, toon('#ee3a5f'))), head, onEars);
  add('coniglio', bunnyEars(info.width * 0.455, bandH), head, onEars);
  const mask = eyeMask(eye.gap);
  mask.scale.set(1.08, 1.25, 1);
  add('maschera', mask, head, new THREE.Vector3(eye.x, eye.y - 0.003, eye.z + 0.012));
  const mim = mimosa();
  mim.rotation.set(0, 0.5, 0);
  mim.scale.setScalar(1.25);
  add('mimosa', mim, head, new THREE.Vector3(info.cx + info.width * 0.36, info.top - 0.075, info.cz + info.width * 0.27));
  if (neck && chestBone) {
    add('collana', lei(neck, Math.max(0.05, r * 0.6), surface), chestBone, neck.clone());
    if (chestFront) add('coccarda', cockade(), chestBone, chestFront);
  }
  return { cestino: eggBasket(), zucca: pumpkin(), calza: stocking() };
}
