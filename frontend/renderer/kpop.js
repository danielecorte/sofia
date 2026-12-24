// Ballo in stile K-pop: una coreografia originale di 16 battute, con mosse nette a mezza battuta (sul battere e sul
// levare), colpi d'anca, passi veri e una posa finale con l'occhiolino. Le braccia usano le pose di app.js
// (applyArm); bacino, gambe, busto e testa li muove questo modulo: i piedi vanno dove dice il passo e le gambe si
// piegano di conseguenza (cinematica inversa), così non scivolano quando il bacino si sposta.
import * as THREE from 'three';

export const KPOP_BEATS = 16;
const EARLY = 0.13;     // secondi d'anticipo: la posa deve essere già arrivata quando cade la battuta
const SNAP = 23;        // quanto sono scattanti i movimenti

// ------------------------------------------------------------------ la coreografia
const REST = { lift: 0.05, open: 0, bend: 0.3, twist: 0.1, curl: 0.35, wrist: 0, point: 0, roll: 0, hroll: 0 };
const arm = (p) => ({ ...REST, ...p });
const HIP = arm({ lift: -0.1, open: 0.55, bend: 1.75, twist: 0, roll: -1.2, curl: 0.4 });     // mano sul fianco
const SKY = arm({ lift: 0.2, open: 2.05, bend: 0.05, twist: 0, curl: 1.3, point: 1 });        // indice al cielo, in diagonale
const PULL = arm({ lift: -0.45, open: 0.3, bend: 1.9, twist: 0, curl: 1.4 });                 // pugni tirati alla vita
const PUSH = arm({ lift: 1.4, open: -0.15, bend: 0.15, twist: 0.1, curl: 0.05, wrist: -0.7 }); // palmi in avanti
const CHEEK = arm({ lift: 0.95, open: 0.65, bend: 2.55, twist: 0.0, curl: 1.1, point: 0.8, wrist: 0.1 }); // dito sulla guancia
const CROSS = arm({ lift: 1.3, open: -0.2, bend: 2.0, twist: 1.25, curl: 0.1 });              // mano sulla spalla opposta
const WIDE = arm({ lift: 0.1, open: 1.2, bend: 0.1, twist: 0, curl: 0.1 });                   // braccio teso di lato
const VEE = arm({ lift: 0.15, open: 2.3, bend: 0.05, twist: 0, curl: 0.1 });                  // braccia a V

// Il corpo, in metri e radianti (lei guarda verso +Z, la sua sinistra è +X):
//   x, dip = bacino di lato e in giù     turn, roll = bacino girato e inclinato (colpo d'anca)
//   lean, twist, bow = busto di lato, girato, in avanti      yaw, tilt, nod = testa
//   l, r = piedi [di lato, in avanti, in alto]
const BODY = { x: 0, dip: 0.02, turn: 0, roll: 0, lean: 0, twist: 0, bow: 0, yaw: 0, tilt: 0, nod: 0, l: [0.05, 0, 0], r: [-0.05, 0, 0] };
const step = (L, R, body = {}) => ({ L, R, body: { ...BODY, ...body } });
const WIDE_FEET = { l: [0.13, 0, 0], r: [-0.13, 0, 0] };
// Un passo e il suo speculare.
const flip = (s) => ({ L: s.R, R: s.L, body: { ...s.body, x: -s.body.x, turn: -s.body.turn, roll: -s.body.roll, lean: -s.body.lean,
  twist: -s.body.twist, yaw: -s.body.yaw, tilt: -s.body.tilt,
  l: [-s.body.r[0], s.body.r[1], s.body.r[2]], r: [-s.body.l[0], s.body.l[1], s.body.l[2]] } });

const sky = step(SKY, HIP, { x: 0.08, roll: 0.16, lean: -0.12, yaw: 0.3, tilt: -0.08, nod: -0.12, l: [0.16, 0, 0], r: [-0.06, 0, 0] });
const skyPop = { ...sky, body: { ...sky.body, x: 0.0, dip: 0.05, roll: -0.12, lean: 0.02 } };
const pull = step(PULL, PULL, { dip: 0.09, bow: 0.12, nod: 0.1, ...WIDE_FEET });
const push = step(PUSH, PUSH, { dip: 0.02, bow: -0.06, nod: -0.05, ...WIDE_FEET });
const cheek = step(CHEEK, HIP, { x: -0.07, dip: 0.03, roll: -0.15, lean: 0.08, tilt: 0.22, turn: -0.15, l: [0.1, 0.04, 0], r: [-0.08, 0, 0] });
const cheekUp = { ...cheek, body: { ...cheek.body, x: -0.02, dip: 0.0, roll: 0.05, tilt: 0.12 } };
const cute = step(CHEEK, CHEEK, { dip: 0.08, tilt: 0.2, x: 0.03, roll: 0.08, l: [0.07, 0, 0], r: [-0.07, 0, 0] });
const cross = step(CROSS, CROSS, { dip: 0.05, bow: 0.1, nod: 0.2 });
const crossUp = step(CROSS, CROSS, { bow: -0.04, nod: -0.06 });
const swing = step(WIDE, CROSS, { x: 0.09, dip: 0.04, roll: 0.17, lean: -0.08, twist: 0.25, yaw: 0.35, ...WIDE_FEET });
const swingPop = { ...swing, body: { ...swing.body, x: 0.02, roll: -0.1, dip: 0.07, twist: 0.1 } };
const side = step(HIP, SKY, { x: -0.07, dip: 0.03, turn: 0.6, roll: -0.17, twist: 0.1, yaw: -0.45, l: [0.1, -0.03, 0], r: [-0.06, 0.06, 0] });
const sidePop = { ...side, body: { ...side.body, x: 0.04, roll: 0.12, dip: 0.05 } };
// Tallone all'indietro: la coscia resta giù, così la gonna non si alza.
const flick = step(PULL, PULL, { x: -0.06, dip: 0.03, roll: 0.08, twist: -0.2, tilt: 0.1, l: [0.08, -0.3, 0.14], r: [-0.05, 0, 0] });
const stomp = step(VEE, VEE, { dip: 0.05, nod: -0.12, ...WIDE_FEET });
// Torsione di tre quarti a braccia incrociate (niente giravolta: la gonna volerebbe).
const turnX = step(CROSS, CROSS, { x: 0.05, dip: 0.06, turn: 0.5, roll: 0.12, yaw: -0.3, nod: 0.1, l: [0.08, 0, 0], r: [-0.08, 0.03, 0] });
const finale = step(HIP, CHEEK, { x: 0.08, dip: 0.03, roll: 0.18, lean: -0.1, tilt: -0.24, turn: 0.12, l: [0.07, 0, 0], r: [-0.13, 0.05, 0] });

const STEPS = [
  sky, skyPop, flip(sky), flip(skyPop), pull, push, pull, push,                     // indice al cielo, poi tira e spingi
  cheek, cheekUp, flip(cheek), flip(cheekUp), cute, flip(cute), cross, crossUp,     // carina: dita sulle guance
  swing, swingPop, flip(swing), flip(swingPop), side, sidePop, flip(side), flip(sidePop),   // colpi d'anca, anche di tre quarti
  flick, stomp, flip(flick), stomp, turnX, flip(turnX), finale, finale,            // talloni, torsione, posa finale
];
const WINK = [15.1, 15.9];    // le battute dell'occhiolino

// ------------------------------------------------------------------ dal passo alle ossa
const CH = ['x', 'dip', 'turn', 'roll', 'lean', 'twist', 'bow', 'yaw', 'tilt', 'nod', 'l0', 'l1', 'l2', 'r0', 'r1', 'r2'];
const flat = (b) => ({ ...b, l0: b.l[0], l1: b.l[1], l2: b.l[2], r0: b.r[0], r1: b.r[1], r2: b.r[2] });

/** measure() va chiamata col modello a riposo; f = 1 per i VRM 1.0, -1 per gli 0.x (assi X e Z invertiti). */
export function createKpop(bone) {
  const cur = {}, vel = {};
  for (const c of CH) { cur[c] = flat(BODY)[c]; vel[c] = 0; }
  const rest = {};
  let beat = 0, weight = 0;
  const v = () => new THREE.Vector3();
  const qH = new THREE.Quaternion(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);

  const local = (o, quat, f, w) => o.quaternion.slerp(q.set(quat.x * f, quat.y, quat.z * f, quat.w), w);

  function leg(name, k, H, f) {
    const g = rest[name];
    if (!g) return;
    const J = g.joint.clone().applyQuaternion(qH).add(H);
    // Il piede si alza da solo quando fa un passo.
    const speed = Math.hypot(vel[k + 0], vel[k + 1]);
    const lift = cur[k + 2] + Math.min(0.05, speed * 0.045);
    const A = new THREE.Vector3(cur[k + 0], 0, cur[k + 1]);
    A.set(A.x + rest.hips.x, g.ankleY + Math.max(0, lift), A.z + g.ankleZ);
    const d = A.sub(J).applyQuaternion(qH.clone().invert());
    const D = Math.min(d.length(), (g.a + g.b) * 0.9995);
    const clampCos = (c) => Math.acos(Math.min(1, Math.max(-1, c)));
    const alpha = clampCos((g.a * g.a + D * D - g.b * g.b) / (2 * g.a * D));
    const bend = Math.PI - clampCos((g.a * g.a + g.b * g.b - D * D) / (2 * g.a * g.b));
    const up = new THREE.Quaternion().setFromUnitVectors(g.dir, d.normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(X, -alpha));
    const low = new THREE.Quaternion().setFromAxisAngle(X, bend);
    // Piede piatto, girato un po' in fuori; in aria la punta scende.
    const out = (name === 'left' ? 0.15 : -0.15) + cur.turn * 0.5;
    const flatFoot = new THREE.Quaternion().setFromAxisAngle(Y, out).multiply(new THREE.Quaternion().setFromAxisAngle(X, Math.min(0.6, lift * 2.5)));
    const foot = qH.clone().multiply(up).multiply(low).invert().multiply(flatFoot);
    local(bone(name + 'UpperLeg'), up, f, weight);
    local(bone(name + 'LowerLeg'), low, f, weight);
    local(bone(name + 'Foot'), foot, f, weight);
  }

  return {
    measure() {
      const at = (n) => bone(n)?.getWorldPosition(v());
      const H = at('hips');
      if (!H) return;
      rest.hips = H;
      rest.hipsLocal = bone('hips').position.clone();
      for (const s of ['left', 'right']) {
        const a = at(s + 'UpperLeg'), b = at(s + 'LowerLeg'), c = at(s + 'Foot');
        rest[s] = a && b && c ? { joint: a.clone().sub(H), a: a.distanceTo(b), b: b.distanceTo(c), ankleY: c.y, ankleZ: c.z,
          dir: c.clone().sub(a).normalize() } : null;
      }
    },
    /** Avanza: b = battute dall'inizio del ballo, w = peso (0-1). Restituisce le pose delle braccia. */
    update(dt, b, bpm, w) {
      beat = ((b % KPOP_BEATS) + KPOP_BEATS) % KPOP_BEATS;
      weight = w;
      const at = beat + (EARLY * bpm) / 60;
      const s = STEPS[Math.floor(at * 2) % STEPS.length], goal = flat(s.body);
      const k = Math.exp(-SNAP * dt);
      for (const c of CH) {
        const x = cur[c] - goal[c], a = vel[c] + SNAP * x;
        cur[c] = goal[c] + (x + a * dt) * k;
        vel[c] = (vel[c] - SNAP * a * dt) * k;
      }
      return s;
    },
    snap: SNAP,
    /** Bacino e gambe. */
    lower(f) {
      const hips = bone('hips');
      if (!hips || !rest.hips || weight <= 0) return;
      const pulse = 0.012 * (0.5 + 0.5 * Math.cos(2 * Math.PI * beat));   // molleggio
      qH.setFromEuler(e.set(0, cur.turn, cur.roll, 'YXZ'));
      const H = new THREE.Vector3(rest.hips.x + cur.x, rest.hips.y - 0.012 - cur.dip - pulse, rest.hips.z);
      hips.position.x = rest.hipsLocal.x;
      hips.position.z = rest.hipsLocal.z;
      hips.position.lerp(new THREE.Vector3(rest.hipsLocal.x + cur.x * f, rest.hipsLocal.y + H.y - rest.hips.y, rest.hipsLocal.z), weight);
      local(hips, qH, f, weight);
      leg('left', 'l', H, f);
      leg('right', 'r', H, f);
    },
    /** Busto (bacino inclinato da una parte, spalle che compensano). */
    torso(spine, chest, f) {
      const part = (o, k) => o && local(o, new THREE.Quaternion().setFromEuler(e.set(cur.bow * k, cur.twist * k, (cur.lean - cur.roll * 0.8) * k, 'YXZ')), f, weight);
      part(spine, 0.55);
      part(chest, 0.45);
    },
    head(o, f) {
      // Lo sguardo resta verso chi guarda anche con il corpo di tre quarti.
      if (o) local(o, new THREE.Quaternion().setFromEuler(e.set(cur.nod, cur.yaw * 0.6 - cur.turn * 0.4, cur.tilt, 'YXZ')), f, weight);
    },
    wink: () => (beat > WINK[0] && beat < WINK[1] ? weight : 0),
  };
}
