// Risveglio del chiosco: lei dorme in un letto, di notte; quando il backend è pronto si fa l'alba (il buio schiarisce
// e si scopre lo sfondo) mentre si alza; poi dà un calcio all'indietro al letto, che vola in cielo e sparisce con un
// luccichio. Qui ci sono il letto, il cielo che schiarisce e il volo; i tempi e il calcio stanno in app.js (updateNap).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Il letto è fatto su misura del movimento «alzarsi» (mocap/alzarsi.js): distesa a pancia in su con la testa verso
// il fondo, rotola verso sinistra, si siede e si alza sul bordo davanti.
export const BED = {
  top: 0.24,                 // altezza del materasso: di tanto si alza lei finché è sul letto
  x0: -0.95, x1: 0.5,        // larghezza
  z0: -1.75, z1: -0.08,      // dal fondo (testiera) al bordo davanti
};

function buildBed() {
  const g = new THREE.Group();
  const mat = (color, rough = 0.85) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
  const wood = mat(0xb9825a, 0.7), woodDark = mat(0x8f5f3e, 0.7);
  const W = BED.x1 - BED.x0, L = BED.z1 - BED.z0, cx = (BED.x0 + BED.x1) / 2, cz = (BED.z0 + BED.z1) / 2;
  const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; };
  // Telaio e piedini.
  add(new RoundedBoxGeometry(W + 0.06, 0.08, L + 0.04, 3, 0.02), wood, cx, 0.09, cz);
  for (const x of [BED.x0 + 0.04, BED.x1 - 0.04]) for (const z of [BED.z0 + 0.04, BED.z1 - 0.04]) {
    add(new THREE.CylinderGeometry(0.025, 0.02, 0.06, 10), woodDark, x, 0.03, z);
  }
  // Materasso, lenzuolo, coperta rosa con il risvolto bianco, cuscino.
  add(new RoundedBoxGeometry(W - 0.02, 0.11, L - 0.04, 4, 0.04), mat(0xfbf7f1), cx, 0.185, cz);
  const quiltL = L * 0.62;
  add(new RoundedBoxGeometry(W + 0.02, 0.035, quiltL, 4, 0.015), mat(0xf3a9c0), cx, BED.top + 0.002, BED.z1 - quiltL / 2 + 0.01);
  add(new RoundedBoxGeometry(W + 0.025, 0.04, 0.12, 4, 0.018), mat(0xffffff), cx, BED.top + 0.006, BED.z1 - quiltL + 0.06);
  for (let i = 0; i < 6; i++) {   // pallini sulla coperta
    const dot = add(new THREE.CircleGeometry(0.035, 16), mat(0xffffff), BED.x0 + 0.18 + i * (W - 0.3) / 5, BED.top + 0.021,
      BED.z1 - 0.12 - (i % 2) * 0.28);
    dot.rotation.x = -Math.PI / 2;
  }
  const pillow = add(new RoundedBoxGeometry(0.62, 0.1, 0.34, 5, 0.05), mat(0xe9e2ff), cx - 0.12, BED.top + 0.03, BED.z0 + 0.3);
  // Testiera con la cima tonda e un cuore intagliato... dipinto.
  const hb = new THREE.Shape();
  const hw = W / 2 + 0.03;
  hb.moveTo(-hw, 0); hb.lineTo(-hw, 0.45); hb.quadraticCurveTo(-hw, 0.72, 0, 0.74); hb.quadraticCurveTo(hw, 0.72, hw, 0.45);
  hb.lineTo(hw, 0); hb.lineTo(-hw, 0);
  const head = add(new THREE.ExtrudeGeometry(hb, { depth: 0.05, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2 }),
    wood, cx, 0.05, BED.z0 - 0.05);
  const heart = new THREE.Shape();
  heart.moveTo(0, -0.07); heart.bezierCurveTo(-0.12, 0.01, -0.06, 0.09, 0, 0.04); heart.bezierCurveTo(0.06, 0.09, 0.12, 0.01, 0, -0.07);
  add(new THREE.ShapeGeometry(heart), mat(0xe0457b, 0.6), cx, 0.62, BED.z0 + 0.016);
  head.castShadow = false;
  // Il gruppo ruota attorno al centro del letto (quando vola via).
  const c = new THREE.Vector3(cx, 0.2, cz);
  for (const o of g.children) o.position.sub(c);
  g.position.copy(c);
  return g;
}

// Colori del cielo dal basso in alto, a tre momenti: notte, alba, giorno (trasparente: si vede lo sfondo).
// La sera, andando a letto: niente arancio, solo blu che si fa notte.
const EVENING = [[30, 34, 80, 0.45], [26, 30, 72, 0.45], [22, 26, 64, 0.5]];
const SKY = [
  [[6, 8, 24, 0.95], [8, 10, 30, 0.95], [10, 12, 36, 0.95]],
  [[255, 150, 90, 0.55], [236, 120, 150, 0.5], [46, 48, 120, 0.62]],
  [[255, 200, 150, 0], [255, 220, 220, 0], [160, 200, 255, 0]],
];

export function createWake({ scene, camera, canvas }) {
  const bed = buildBed();
  scene.add(bed);
  const sky = document.createElement('div');
  sky.id = 'alba';
  document.body.append(sky);
  let night = -1;
  const fly = { on: false, t: 0, done: false, drop: false, vel: new THREE.Vector3(), spin: new THREE.Vector3() };
  const home = bed.position.clone();
  const DROP_H = 3.2, FALL = 0.9, BOUNCE = 0.5;

  let warmNow = true;
  function setNight(p, warm = true) {   // 0 = notte fonda, 1 = giorno; warm = con i colori dell'alba
    p = Math.min(1, Math.max(0, p));
    if (Math.abs(p - night) < 0.002 && warm === warmNow) return;
    night = p; warmNow = warm;
    const palette = warm ? SKY : [SKY[0], EVENING, SKY[2]];
    const a = p < 0.5 ? 0 : 1, k = p < 0.5 ? p * 2 : p * 2 - 1;
    const s = (k * k * (3 - 2 * k));
    const stops = palette[a].map((c, i) => c.map((v, j) => v + (palette[a + 1][i][j] - v) * s));
    const css = stops.map(([r, g, b, al], i) => `rgba(${r | 0},${g | 0},${b | 0},${al.toFixed(3)}) ${[0, 45, 100][i]}%`);
    sky.style.background = `linear-gradient(to top, ${css.join(', ')})`;
    sky.classList.toggle('hidden', p >= 1);
  }

  function twinkle(pos) {
    const p = pos.clone().project(camera);
    const r = canvas.getBoundingClientRect();
    const star = document.createElement('div');
    star.className = 'luccichio';
    star.textContent = '✦';
    star.style.left = `${r.left + ((p.x + 1) / 2) * r.width}px`;
    star.style.top = `${r.top + ((1 - p.y) / 2) * r.height}px`;
    document.body.append(star);
    setTimeout(() => star.remove(), 1400);
  }

  return {
    setNight,
    /** Il calcio arriva: il letto parte all'indietro e in alto, girando su se stesso. */
    launch() {
      if (fly.on || fly.done) return;
      fly.on = true; fly.t = 0;
      fly.vel.set(0.9, 1.6, -6.5);
      fly.spin.set(-4.5, 2.2, 1.4);
    },
    /** Il letto sparisce subito (per esempio se la chiamano prima del calcio). */
    remove() {
      fly.on = false; fly.drop = false; fly.done = true; bed.visible = false;
    },
    /** La sera: il letto cade dal cielo al suo posto, con un rimbalzo. */
    drop() {
      fly.on = false; fly.done = false; fly.drop = true; fly.t = 0;
      bed.visible = true;
      bed.scale.setScalar(1);
      bed.position.copy(home).y += DROP_H;
      bed.rotation.set(0.35, 0.6, -0.25);
    },
    update(dt) {
      if (fly.drop) {
        fly.t += dt;
        const t = fly.t;
        if (t < FALL) {
          const k = t / FALL;
          bed.position.y = home.y + DROP_H * (1 - k * k);
          bed.rotation.set(0.35 * (1 - k), 0.6 * (1 - k), -0.25 * (1 - k));
        } else {
          const b = Math.min(1, (t - FALL) / BOUNCE);
          bed.rotation.set(0, 0, 0);
          bed.position.y = home.y + 0.1 * Math.sin(Math.PI * b) * (1 - b);
          bed.scale.set(1 + 0.08 * Math.sin(Math.PI * b) * (1 - b), 1 - 0.12 * Math.sin(Math.PI * b) * (1 - b), 1);
          if (b >= 1) { fly.drop = false; bed.scale.setScalar(1); bed.position.copy(home); }
        }
        if (t - dt < FALL && t >= FALL) twinkle(home.clone().add(new THREE.Vector3(0, 0.3, 0.6)));
        return;
      }
      if (!fly.on) return;
      fly.t += dt;
      bed.position.addScaledVector(fly.vel, dt);
      fly.vel.y += 1.6 * dt;   // sale sempre più su, come nei cartoni
      bed.rotation.x += fly.spin.x * dt; bed.rotation.y += fly.spin.y * dt; bed.rotation.z += fly.spin.z * dt;
      bed.scale.setScalar(Math.max(0.05, 1 - fly.t / 2.0));
      if (fly.t > 1.85) {
        twinkle(bed.position.clone());
        this.remove();
      }
    },
    get gone() { return fly.done; },
  };
}
