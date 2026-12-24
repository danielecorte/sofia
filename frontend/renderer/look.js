// Aspetto personalizzato dell'avatar (editor): colori delle parti, dimensione della testa, sorriso a riposo.
// Si applica sopra il modello VRM originale, che non viene mai modificato: il "look" sta in un file
// JSON accanto al modello (<modello>.vrm.look.json).
//
// look = { colors: { <parte>: "#rrggbb" }, head: 1, smile: 0,
//          ears: "cat"|"fox"|"bunny"|"bear"|"", tail: "cat"|"fox"|"", horns: "devil"|"", extraColor: "#rrggbb" }
import * as THREE from 'three';

// Parti dei modelli VRoid (riconosciute dal nome del materiale). Gli altri modelli: un controllo per materiale.
export const PARTS = [
  { id: 'hair', label: 'Capelli', re: /hair/i },
  { id: 'brow', label: 'Sopracciglia', re: /brow/i },
  { id: 'eyes', label: 'Occhi', re: /iris/i },
  { id: 'skin', label: 'Pelle', re: /skin/i },
  { id: 'tops', label: 'Maglia', re: /tops/i },
  { id: 'onepiece', label: 'Vestito', re: /onepiece/i },
  { id: 'bottoms', label: 'Gonna o pantaloni', re: /bottoms/i },
  { id: 'legs', label: 'Calze', re: /legs|socks/i },
  { id: 'shoes', label: 'Scarpe', re: /shoes/i },
  { id: 'accessory', label: 'Accessori', re: /accessory/i },
];
// Dettagli del viso da non ricolorare (bianco degli occhi, riflessi, ciglia, bocca...).
const SKIP = /eyewhite|highlight|eyeline|eyelash|mouth|eyeextra/i;

export const EARS = { '': 'Nessuna', cat: 'Gatto', fox: 'Volpe', bunny: 'Coniglio', bear: 'Orsetto' };
export const TAILS = { '': 'Nessuna', cat: 'Gatto', fox: 'Volpe' };
export const HORNS = { '': 'Nessuna', devil: 'Diavoletto' };
// accessori: nel chiosco si veste secondo il meteo e la stagione (paraorecchie, sciarpa, fiocco, fiori…; accessori.js)
// e nei giorni di festa a tema (feste.js).
export const DEFAULT_LOOK = { colors: {}, head: 1, smile: 0, ears: '', tail: '', horns: '', extraColor: '#e8a05c', accessori: true };
export const LIMITS = { head: [0.8, 1.3], smile: [0, 0.5] };

const baseName = (m) => (m.name || '').replace(/\s*\((Outline|Instance)\)/gi, '').trim();

function prettyName(name) {
  return name.replace(/^[A-Z]\d{2}_\d{3}_(\d{2}_)?/, '').replace(/_\d{2}(_[A-Z]+)?(_\d{2})?$/, '')
    .replace(/[_-]+/g, ' ').trim() || name;
}

function materialsOf(vrm) {
  const out = [];
  vrm.scene.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m && !out.includes(m)) out.push(m);
  });
  return out;
}

// Parti modificabili presenti nel modello: [{ id, label, materials, base }] (base = colore medio di partenza).
export function findParts(vrm) {
  const parts = new Map();
  for (const m of materialsOf(vrm)) {
    const name = baseName(m);
    if (!name || SKIP.test(name) || !m.map) continue;
    const known = PARTS.find((p) => p.re.test(name));
    const id = known ? known.id : `mat:${name}`;
    if (!parts.has(id)) parts.set(id, { id, label: known ? known.label : prettyName(name), materials: [] });
    parts.get(id).materials.push(m);
  }
  const order = (id) => { const i = PARTS.findIndex((p) => p.id === id); return i < 0 ? 99 : i; };
  return [...parts.values()].sort((a, b) => order(a.id) - order(b.id)).map((p) => ({ ...p, base: averageColor(p.materials[0]) }));
}

// ------------------------------------------------------------------ ricolorazione delle texture

const canvasCache = new WeakMap(); // texture originale -> { pixels, width, height, avg: {h,s,l} }

function originalPixels(tex) {
  let c = canvasCache.get(tex);
  if (c) return c;
  const img = tex.image;
  const width = img.width, height = img.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  // Colore medio (pesato sulla saturazione, così ombre e bianchi contano meno) per spostare i colori in modo relativo.
  let sx = 0, sy = 0, ss = 0, sl = 0, n = 0, w = 0;
  const hsl = { h: 0, s: 0, l: 0 };
  const col = new THREE.Color();
  for (let i = 0; i < pixels.length; i += 4 * 7) { // un pixel ogni 7: basta per la media
    if (pixels[i + 3] < 128) continue;
    col.setRGB(pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255).getHSL(hsl);
    const k = 0.15 + hsl.s;
    sx += Math.cos(hsl.h * 2 * Math.PI) * k; sy += Math.sin(hsl.h * 2 * Math.PI) * k;
    ss += hsl.s * k; sl += hsl.l * k; w += k; n++;
  }
  const h = ((Math.atan2(sy, sx) / (2 * Math.PI)) + 1) % 1;
  c = { pixels, width, height, avg: n ? { h, s: ss / w, l: sl / w } : { h: 0, s: 0, l: 0.5 } };
  canvasCache.set(tex, c);
  return c;
}

// Il colore di un materiale MToon è texture × fattore colore. Nei modelli VRoid i capelli hanno una texture
// chiara e il colore nel fattore; vestiti e pelle hanno il colore nella texture e il fattore bianco.
const colorFactorMode = (m) => {
  const c = m.userData.lookOrig?.color || m.color;
  return !!c && (c.r < 0.95 || c.g < 0.95 || c.b < 0.95);
};

function textureColor(tex) {
  const { avg } = originalPixels(tex);
  return new THREE.Color().setHSL(avg.h, avg.s, avg.l, THREE.SRGBColorSpace); // in spazio lineare
}

function effectiveColor(m) {
  const c = textureColor(m.userData.lookOrig?.map || m.map);
  if (colorFactorMode(m)) c.multiply(m.userData.lookOrig?.color || m.color);
  return c;
}

function averageColor(m) {
  try {
    return '#' + effectiveColor(m).getHexString(THREE.SRGBColorSpace);
  } catch {
    return '#888888';
  }
}

// Sposta un colore verso la tinta di `target` come fa recolor() con i pixel (spazio sRGB).
function shiftColor(color, from, target, k = 1) {
  const a = {}, f = {}, t = {};
  color.getHSL(a, THREE.SRGBColorSpace);
  from.getHSL(f, THREE.SRGBColorSpace);
  target.getHSL(t, THREE.SRGBColorSpace);
  const s = f.s > 0.04 ? a.s * (t.s / f.s) : t.s;
  return new THREE.Color().setHSL(t.h, THREE.MathUtils.clamp(s, 0, 1),
    THREE.MathUtils.clamp(a.l + (t.l - f.l) * k, 0, 1), THREE.SRGBColorSpace);
}

const isWhite = (p, i) => {
  const hi = Math.max(p[i], p[i + 1], p[i + 2]), lo = Math.min(p[i], p[i + 1], p[i + 2]);
  return lo > 150 && hi - lo < 60;
};

/** Luminosità mediana del tessuto; keepWhite se il bianco è solo una parte (se è quasi tutto, il tessuto è bianco). */
function clothLight(p) {
  const bins = new Uint32Array(256), all = new Uint32Array(256);
  let n = 0, white = 0;
  for (let i = 0; i < p.length; i += 4 * 7) {
    if (p[i + 3] < 128) continue;
    const l = (Math.max(p[i], p[i + 1], p[i + 2]) + Math.min(p[i], p[i + 1], p[i + 2])) >> 1;
    n++; all[l]++;
    if (isWhite(p, i)) white++; else bins[l]++;
  }
  const keepWhite = white < n * 0.8;
  let left = (keepWhite ? n - white : n) / 2, l = 0;
  const b = keepWhite ? bins : all;
  while (l < 255 && (left -= b[l]) > 0) l++;
  return { l: l / 255, keepWhite };
}

// Nuova texture con i colori portati verso `hex`: tinta sostituita, saturazione e luminosità spostate
// rispetto alla media, così ombre, pieghe e dettagli disegnati restano. I pixel quasi grigi (bianchi,
// neri, linee) cambiano meno.
// exact: il colore viene come quello chiesto (costumi delle feste). Senza, esce più scuro: i look già scelti
// nell'editor sono stati fatti così e devono restare uguali.
function recolor(tex, hex, exact) {
  const { pixels, width, height, avg } = originalPixels(tex);
  const target = { h: 0, s: 0, l: 0 };
  new THREE.Color(hex).getHSL(target, exact ? THREE.SRGBColorSpace : undefined);
  const satScale = avg.s > 0.04 ? target.s / avg.s : 1;
  const dl = target.l - avg.l;
  const out = new ImageData(width, height);
  const d = out.data;
  const col = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  const cloth = exact ? clothLight(pixels) : null;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    if (a === 0) continue;
    col.setRGB(pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255).getHSL(hsl);
    if (exact) {
      // Il tessuto prende il colore chiesto e tiene pieghe e ombre; il bianco (la camicia sotto il gilet) resta.
      const k = cloth.keepWhite && isWhite(pixels, i) ? 0 : 1;
      col.setHSL(target.h, target.s, THREE.MathUtils.clamp(target.l + (hsl.l - cloth.l) * 0.8, 0.03, 0.97));
      d[i] = k ? col.r * 255 : pixels[i];
      d[i + 1] = k ? col.g * 255 : pixels[i + 1];
      d[i + 2] = k ? col.b * 255 : pixels[i + 2];
      d[i + 3] = a;
      continue;
    }
    // Quanto il pixel appartiene al colore principale: i pixel con luminosità lontana dalla media e poco
    // saturi (es. la camicia bianca sotto un gilet scuro, le linee nere) cambiano poco.
    // Croma (differenza tra i canali): a differenza della saturazione HSL resta bassa anche per i quasi bianchi.
    const chroma = (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) - Math.min(pixels[i], pixels[i + 1], pixels[i + 2])) / 255;
    const w = THREE.MathUtils.clamp(Math.max(1 - Math.abs(hsl.l - avg.l) * 2.2, chroma * 3), 0, 1);
    const s = avg.s > 0.04 ? hsl.s * satScale : target.s * (1 - Math.abs(hsl.l - 0.5) * 2) * 0.9 + hsl.s * 0.1;
    const l = hsl.l + dl * (1 - Math.abs(hsl.l - 0.5));
    col.setHSL(target.h, THREE.MathUtils.clamp(s, 0, 1), THREE.MathUtils.clamp(l, 0, 1));
    d[i] = pixels[i] + (col.r * 255 - pixels[i]) * w;
    d[i + 1] = pixels[i + 1] + (col.g * 255 - pixels[i + 1]) * w;
    d[i + 2] = pixels[i + 2] + (col.b * 255 - pixels[i + 2]) * w;
    d[i + 3] = a;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(canvas);
  for (const k of ['flipY', 'colorSpace', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'channel', 'anisotropy']) t[k] = tex[k];
  t.offset.copy(tex.offset);
  t.repeat.copy(tex.repeat);
  t.needsUpdate = true;
  return t;
}

const SLOTS = ['map', 'shadeMultiplyTexture'];

function setPartColor(part, hex, exact = false) {
  const made = new Map(); // texture originale -> ricolorata (stessa texture usata da più materiali/slot)
  for (const m of part.materials) {
    m.userData.lookOrig ??= {
      ...Object.fromEntries(SLOTS.map((s) => [s, m[s] ?? null])),
      color: m.color?.clone(),
      shade: m.shadeColorFactor?.clone(),
    };
    const o = m.userData.lookOrig;
    if (colorFactorMode(m)) {
      // Colore nel fattore: si cambiano i fattori (lit e ombra), la texture resta.
      if (!hex) {
        m.color.copy(o.color);
        if (o.shade) m.shadeColorFactor.copy(o.shade);
        continue;
      }
      const target = new THREE.Color(hex); // sRGB -> lineare
      const tex = textureColor(o.map);
      const eff = tex.clone().multiply(o.color);
      // fattore = colore voluto / colore della texture (per canale), così texture × fattore ≈ colore voluto
      m.color.setRGB(...['r', 'g', 'b'].map((c) => THREE.MathUtils.clamp(target[c] / Math.max(tex[c], 0.05), 0, 1.2)));
      if (o.shade) m.shadeColorFactor.copy(shiftColor(o.shade, eff, target, 0.8));
      continue;
    }
    for (const slot of SLOTS) {
      const orig = m.userData.lookOrig[slot];
      if (!orig || !orig.image) continue;
      const cur = m[slot];
      let next = orig;
      if (hex) {
        if (!made.has(orig)) made.set(orig, recolor(orig, hex, exact));
        next = made.get(orig);
      }
      if (cur !== next) {
        if (cur && cur !== orig) cur.dispose();
        m[slot] = next;
      }
    }
  }
}

// ------------------------------------------------------------------ API

export function normalizeLook(look) {
  const out = { ...DEFAULT_LOOK, colors: {} };
  if (!look || typeof look !== 'object') return out;
  if (look.ears in EARS) out.ears = look.ears;
  if (look.tail in TAILS) out.tail = look.tail;
  if (look.horns in HORNS) out.horns = look.horns;
  if (/^#[0-9a-f]{6}$/i.test(look.extraColor)) out.extraColor = look.extraColor.toLowerCase();
  if (look.accessori === false) out.accessori = false;
  for (const [k, v] of Object.entries(look.colors || {})) if (/^#[0-9a-f]{6}$/i.test(v)) out.colors[k] = v.toLowerCase();
  if (Array.isArray(look.exact)) out.exact = look.exact.map(String);   // solo per i costumi, non si salva
  for (const k of ['head', 'smile']) {
    const n = Number(look[k]);
    if (Number.isFinite(n)) out[k] = THREE.MathUtils.clamp(n, ...LIMITS[k]);
  }
  return out;
}

// Applica il look (anche più volte: ogni parte torna all'originale se il suo colore viene tolto).
export function applyLook(vrm, look, parts = findParts(vrm)) {
  look = normalizeLook(look);
  for (const p of parts) setPartColor(p, look.colors[p.id], !!look.exact?.includes(p.id));
  const head = vrm.humanoid.getRawBoneNode('head');
  if (head) head.scale.setScalar(1);
  setExtras(vrm, look); // si agganciano con la testa a grandezza normale, poi crescono con lei
  if (head) head.scale.setScalar(look.head);
  return look;
}

// Come applyLook, ma con l'avatar già animato (cambi chiesti a voce): orecchie, coda e corna si agganciano alle ossa
// misurate in posa di riposo, quindi per un istante la posa torna quella di riposo e poi riprende da dov'era.
export function applyLookLive(vrm, look, parts) {
  const h = vrm.humanoid;
  const pose = h.getNormalizedPose();
  h.resetNormalizedPose();
  h.update();
  vrm.scene.updateMatrixWorld(true);
  const out = applyLook(vrm, look, parts);
  h.setNormalizedPose(pose);
  h.update();
  return out;
}

// ------------------------------------------------------------------ orecchie, coda e corna

// Misure della testa in posa di riposo (spazio del mondo, il modello guarda verso +Z).
export function headInfo(vrm) {
  if (vrm.scene.userData.headInfo) return vrm.scene.userData.headInfo;
  vrm.scene.updateMatrixWorld(true);
  const headPos = vrm.humanoid.getNormalizedBoneNode('head').getWorldPosition(new THREE.Vector3());
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const hipsPos = vrm.humanoid.getNormalizedBoneNode('hips').getWorldPosition(new THREE.Vector3());
  let backZ = hipsPos.z - 0.1; // retro del corpo all'altezza dei fianchi (il modello guarda verso +Z)
  vrm.scene.traverse((o) => {
    const pos = o.isMesh && o.geometry?.attributes?.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i += 3) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      if (v.y > headPos.y && Math.abs(v.x - headPos.x) < 0.25 && Math.abs(v.z - headPos.z) < 0.25) box.expandByPoint(v);
      if (Math.abs(v.y - hipsPos.y) < 0.06 && Math.abs(v.x - hipsPos.x) < 0.08) backZ = Math.min(backZ, v.z);
    }
  });
  if (box.isEmpty()) box.setFromCenterAndSize(headPos.clone().add(new THREE.Vector3(0, 0.12, 0)), new THREE.Vector3(0.18, 0.24, 0.2));
  const info = { top: box.max.y, width: box.max.x - box.min.x, cx: (box.max.x + box.min.x) / 2, cz: (box.max.z + box.min.z) / 2,
                 headY: headPos.y, backZ };
  vrm.scene.userData.headInfo = info;
  return info;
}

function toon(hex) {
  return new THREE.MeshToonMaterial({ color: new THREE.Color(hex) });
}

function lighter(hex, k) {
  const c = new THREE.Color(hex);
  return '#' + c.lerp(new THREE.Color('#ffe9ef'), k).getHexString();
}

function makeEar(kind, color) {
  const g = new THREE.Group();
  const outer = toon(color), inner = toon(lighter(color, 0.6));
  if (kind === 'bear') {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.038, 20, 12), outer);
    ball.scale.set(1, 1, 0.55);
    const inside = new THREE.Mesh(new THREE.SphereGeometry(0.024, 16, 10), inner);
    inside.scale.set(1, 1, 0.4);
    inside.position.set(0, -0.002, 0.012);
    g.add(ball, inside);
    return g;
  }
  const size = { cat: [0.045, 0.075], fox: [0.05, 0.1], bunny: [0.032, 0.17] }[kind];
  // Orecchio: cono schiacciato (bunny: allungato e arrotondato).
  const geo = kind === 'bunny' ? new THREE.CapsuleGeometry(size[0], size[1] - size[0] * 2, 6, 14) : new THREE.ConeGeometry(size[0], size[1], 4, 1);
  if (kind !== 'bunny') geo.rotateY(Math.PI / 4);
  geo.translate(0, size[1] / 2, 0);
  const out = new THREE.Mesh(geo, outer);
  out.scale.set(1, 1, 0.45);
  const ins = new THREE.Mesh(geo.clone(), inner);
  ins.scale.set(0.62, 0.8, 0.3);
  ins.position.set(0, 0.004, 0.011);
  g.add(out, ins);
  if (kind === 'fox') {
    const tip = new THREE.Mesh(new THREE.ConeGeometry(size[0] * 0.38, size[1] * 0.3, 4, 1).rotateY(Math.PI / 4)
      .translate(0, size[1] * 0.86, 0), toon('#2b2330'));
    tip.scale.set(1.02, 1, 0.47);
    g.add(tip);
  }
  return g;
}

function makeTail(kind, color) {
  const g = new THREE.Group();
  if (kind === 'cat') {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.06, -0.1), new THREE.Vector3(0, -0.04, -0.24),
      new THREE.Vector3(0.03, 0.1, -0.32), new THREE.Vector3(0.06, 0.24, -0.3),
    ]);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.018, 10, false), toon(color)));
    const end = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), toon(color));
    end.position.copy(curve.getPoint(1));
    g.add(end);
  } else {
    // Coda di volpe: profilo gonfio ruotato, piegata all'indietro e verso l'alto, punta chiara.
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      pts.push(new THREE.Vector2(Math.sin(Math.PI * Math.pow(t, 0.8)) * 0.085 + 0.006, t * 0.42));
    }
    const geo = new THREE.LatheGeometry(pts, 18);
    const body = new THREE.Mesh(geo, toon(color));
    const tip = new THREE.Mesh(new THREE.LatheGeometry(pts.filter((p) => p.y > 0.3).map((p) => new THREE.Vector2(p.x * 1.04, p.y)), 18), toon('#fbf6f0'));
    const pivot = new THREE.Group();
    pivot.add(body, tip);
    pivot.rotation.x = -1.25; // verso dietro e un po' in su
    g.add(pivot);
  }
  g.userData.sway = true;
  return g;
}

function makeHorn(color) {
  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.015, 0.05, 0), new THREE.Vector3(0.04, 0.07, -0.01));
  const pts = curve.getPoints(12);
  const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.012, 8, false);
  // assottiglia verso la punta
  const pos = geo.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const seg = Math.floor(i / 9) / 16;
    curve.getPoint(Math.min(seg, 1), c);
    v.sub(c).multiplyScalar(1 - seg * 0.9).add(c);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, toon(color));
}

function setExtras(vrm, look) {
  const old = vrm.scene.userData.extras || [];
  for (const o of old) {
    o.removeFromParent();
    o.traverse((m) => { m.geometry?.dispose(); m.material?.dispose(); });
  }
  vrm.scene.userData.extras = [];
  if (!look.ears && !look.tail && !look.horns) return;
  const head = vrm.humanoid.getRawBoneNode('head');
  const hips = vrm.humanoid.getRawBoneNode('hips');
  const info = headInfo(vrm);
  vrm.scene.updateMatrixWorld(true);
  const sceneRot = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
  const add = (obj, bone, world) => {
    // Posizione e orientamento sono pensati nel mondo: i modelli VRM 0.x sono ruotati di 180° nel loro gruppo.
    obj.position.copy(vrm.scene.worldToLocal(world.clone()));
    obj.quaternion.premultiply(sceneRot);
    vrm.scene.add(obj);
    obj.updateMatrixWorld(true);
    bone.attach(obj); // tiene posizione e orientamento del mondo, poi segue l'osso
    vrm.scene.userData.extras.push(obj);
  };
  const half = info.width / 2;
  if (look.ears && head) {
    for (const side of [-1, 1]) {
      const ear = makeEar(look.ears, look.extraColor);
      const bunny = look.ears === 'bunny';
      ear.rotation.set(-0.15, 0, side * (bunny ? -0.18 : -0.45));
      add(ear, head, new THREE.Vector3(info.cx + side * half * (bunny ? 0.35 : 0.55), info.top - (look.ears === 'bear' ? 0.025 : 0.035), info.cz - 0.01));
    }
  }
  if (look.horns && head) {
    for (const side of [-1, 1]) {
      const horn = makeHorn(lighter('#2b2330', 0.1));
      horn.scale.set(side, 1, 1);
      add(horn, head, new THREE.Vector3(info.cx + side * half * 0.32, info.top - 0.03, info.cz + 0.03));
    }
  }
  if (look.tail && hips) {
    const p = hips.getWorldPosition(new THREE.Vector3());
    add(makeTail(look.tail, look.extraColor), hips, new THREE.Vector3(p.x, p.y - 0.03, info.backZ + 0.01));
  }
}

// Punto più alto della testa (capelli e orecchie compresi), per inquadrare l'avatar.
export function headTop(vrm, look) {
  const info = headInfo(vrm);
  const ears = { cat: 0.06, fox: 0.085, bunny: 0.16, bear: 0.015 }[look?.ears] || 0;
  return info.headY + (info.top - info.headY + ears) * (look?.head || 1);
}

// Coda che ondeggia (chiamata a ogni fotogramma).
export function animateExtras(vrm, t) {
  for (const o of vrm?.scene.userData.extras || []) {
    if (!o.userData.sway) continue;
    o.userData.base ??= o.quaternion.clone();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(t * 1.3) * 0.08, Math.sin(t * 1.9) * 0.25, 0));
    o.quaternion.copy(o.userData.base).multiply(q);
  }
}
