// Avatar VRM: rendering, animazioni idle, lip-sync, fumetto e collegamento al backend.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { animateExtras, applyLook, headTop, normalizeLook } from './look.js';
import { initKiosk } from './kiosk.js';

const $ = (id) => document.getElementById(id);
const cfg = await window.sofia.getConfig();
let look = normalizeLook(cfg.look); // aspetto personalizzato con l'editor

// ------------------------------------------------------------------ scena

const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  preserveDrawingBuffer: true, // serve per leggere la trasparenza sotto il mouse
});
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight, false); // la misura sullo schermo la decide il CSS
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(26, window.innerWidth / window.innerHeight, 0.1, 20);
camera.position.set(0, 1.3, 3);

const light = new THREE.DirectionalLight(0xffffff, Math.PI * 0.9);
light.position.set(0.5, 1.5, 2).normalize();
scene.add(light, new THREE.AmbientLight(0xffffff, 0.6));

const lookTarget = new THREE.Object3D();
scene.add(lookTarget);

let vrm = null;
const clock = new THREE.Clock();

function frameCamera() {
  // Inquadra dalla testa ai fianchi, lasciando spazio sopra per il fumetto.
  const head = vrm.humanoid.getNormalizedBoneNode('head');
  const hips = vrm.humanoid.getNormalizedBoneNode('hips');
  const headY = Math.max(head.getWorldPosition(new THREE.Vector3()).y + 0.12 * look.head, headTop(vrm, look) - 0.03);
  const bottomY = hips.getWorldPosition(new THREE.Vector3()).y - 0.35;
  const height = (headY - bottomY) * 1.45;
  const centerY = bottomY + height / 2;
  const dist = height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.set(0, centerY, dist);
  camera.lookAt(0, centerY, 0);
  lookTarget.position.set(0, headY - 0.05, dist);
  camera.updateMatrixWorld();
  fitBubble(headY);
}

// Il fumetto non deve scendere sulla faccia: la sua altezza massima arriva fino alla cima
// della testa (il testo in più scorre, mostrando sempre le ultime righe).
function fitBubble(headTopY) {
  const p = new THREE.Vector3(0, headTopY, 0).project(camera);
  const headPx = ((1 - p.y) / 2) * window.innerHeight;
  const bubble = $('bubble');
  const style = getComputedStyle(bubble);
  const chrome = parseFloat(style.top) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 9 + 4; // + punta e margine
  bubble.style.maxHeight = `${Math.max(48, headPx - chrome)}px`;
}

async function loadVRM(buffer) {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(buffer, '');
  const loaded = gltf.userData.vrm;
  if (!loaded) throw new Error('Il file non contiene un modello VRM');
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(loaded); // i modelli VRM 0.x guardano dall'altra parte
  loaded.scene.traverse((o) => (o.frustumCulled = false));

  if (vrm) {
    scene.remove(vrm.scene);
    VRMUtils.deepDispose(vrm.scene);
  }
  vrm = loaded;
  look = applyLook(vrm, cfg.look);
  axisFlip = loaded.meta?.metaVersion === '0' ? -1 : 1;
  scene.add(vrm.scene);
  if (vrm.lookAt) vrm.lookAt.target = lookTarget;
  vrm.update(0);
  measureLegs();
  frameCamera();
}

async function loadDefaultModel() {
  if (!cfg.model) {
    showBubble('', 'Ciao! Trascina qui un modello <b>.vrm</b> (es. creato con VRoid Studio) oppure mettilo in <i>frontend/models/</i>.', true);
    return;
  }
  try {
    await loadVRM(await window.sofia.readModel(cfg.model));
  } catch (e) {
    console.error(e);
    showBubble('', `Non riesco a caricare il modello: ${e.message}`, true);
  }
}

// ------------------------------------------------------------------ animazioni

let state = 'offline';
let mouthLevel = 0;
const emotion = { name: 'neutral', weight: 0, until: 0 };
// Umore dal backend: energia 0-1, buonumore -1..1. "shown" lo segue piano, per non cambiare a scatti.
const mood = { energy: 0.6, cheer: 0.25, shown: { energy: 0.6, cheer: 0.25 } };
let breath = 0; // fase del respiro: più lento quando è stanca
let blinkTimer = 2 + Math.random() * 3;
let blinkPhase = -1;
let cursor = null;
let thinkMouth = 0;

// Il cursore torna a muoversi dopo un bel po' di immobilità: forse l'utente è tornato al PC.
let cursorMovedAt = performance.now();
window.sofia.onCursor((p) => {
  if (cursor && (Math.abs(p.x - cursor.x) > 2 || Math.abs(p.y - cursor.y) > 2)) {
    const now = performance.now();
    if (now - cursorMovedAt > 15 * 60 * 1000) send({ type: 'presence' });
    cursorMovedAt = now;
  }
  cursor = p;
});

// Nelle ossa "normalizzate" dei modelli VRM 0.x gli assi X e Z sono invertiti rispetto ai
// VRM 1.0 (il modello guarda verso -Z): le rotazioni su X e Z vanno capovolte.
let axisFlip = 1;

// ------------------------------------------------------------------ gesti
// Pose delle braccia per lato (radianti, convenzione VRM 1.0; per i VRM 0.x X e Z si capovolgono):
//   lift  = braccio in avanti           open  = gomito che si allontana dal fianco
//   bend  = gomito piegato in avanti     twist = avambraccio verso il centro del corpo
//   curl  = dita piegate                 wrist = polso piegato verso il palmo
//   point = indice disteso (0 = segue le altre dita, 1 = dritto)
const REST = { lift: 0.05, open: 0, bend: 0.3, twist: 0.1, curl: 0.35, wrist: 0, point: 0 };
const pose = (p) => ({ ...REST, ...p });
const GESTURES = [
  { w: 3, R: pose({ lift: 0.25, open: 0.05, bend: 1.25, twist: 0.45, curl: 0.2 }) },             // spiega con la destra
  { w: 2, L: pose({ lift: 0.25, open: 0.05, bend: 1.25, twist: 0.45, curl: 0.2 }) },             // spiega con la sinistra
  { w: 2, L: pose({ lift: 0.2, open: 0.12, bend: 1.05, twist: 0.15, curl: 0.1 }),
          R: pose({ lift: 0.2, open: 0.12, bend: 1.05, twist: 0.15, curl: 0.1 }) },               // mani aperte
  { w: 1, R: pose({ lift: 0.15, open: 0, bend: 1.6, twist: 0.8, curl: 0.4 }) },                  // indica sé stessa
  { w: 2, R: pose({ lift: 0.1, open: 0.02, bend: 0.8, twist: 0.3, curl: 0.3 }) },                // gesto piccolo
  { w: 2 },                                                                                       // pausa: braccia giù
];
const KEYS = ['lift', 'open', 'bend', 'twist', 'curl', 'wrist', 'point'];

// Posa pensierosa: indice della destra appoggiato al mento, braccio sinistro piegato sotto il gomito destro.
const THINK = {
  R: pose({ lift: 0.85, open: 0.1, bend: 2.55, twist: 0.4, curl: 0.95, wrist: 0.2, point: 0.8 }),
  L: pose({ lift: 0.45, open: 0.08, bend: 1.75, twist: 1.0, curl: 0.5, wrist: 0.1 }),
};

// Molla critica per ogni valore: parte e si ferma con dolcezza, senza scatti né rimbalzi.
function spring(value, vel, target, omega, dt) {
  const x = value - target, e = Math.exp(-omega * dt);
  return [target + (x + (vel + omega * x) * dt) * e, (vel - omega * (vel + omega * x) * dt) * e];
}

const gesture = { cur: { L: { ...REST }, R: { ...REST } }, vel: { L: {}, R: {} }, goal: { L: REST, R: REST },
                  timer: 0, omega: 7, lean: 0, leanVel: 0 };
for (const s of ['L', 'R']) for (const k of KEYS) gesture.vel[s][k] = 0;

// Accenti della voce: quando il volume sale di colpo, un piccolo colpo di mano e un cenno del capo.
const beat = { avg: 0, cooldown: 0, hand: 0, handVel: 0, nod: 0, nodVel: 0 };

function scaled(p) {  // ogni gesto un po' diverso: ampiezza variabile
  if (!p) return REST;
  const a = 0.75 + Math.random() * 0.4;
  const out = {};
  for (const k of KEYS) out[k] = REST[k] + (p[k] - REST[k]) * a;
  return out;
}

function nextGesture() {
  // Dopo un gesto, a volte torna giù prima del successivo.
  const options = gesture.last && gesture.last.L === undefined && gesture.last.R === undefined
    ? GESTURES.filter((g) => g.L || g.R) : GESTURES;
  let r = Math.random() * options.reduce((sum, g) => sum + g.w, 0);
  let g = options[0];
  for (const o of options) { if ((r -= o.w) <= 0) { g = o; break; } }
  gesture.last = g;
  gesture.goal = { L: scaled(g.L), R: scaled(g.R) };
  gesture.omega = 5 + Math.random() * 4;          // velocità diversa ogni volta
  gesture.timer = 0.9 + Math.random() * 1.4;      // tenuto per 0,9-2,3 s
  gesture.leanGoal = g.R && !g.L ? -1 : g.L && !g.R ? 1 : 0;
}

function updateGesture(dt) {
  const talking = state === 'speaking';
  if (talking) {
    gesture.timer -= dt;
    if (gesture.timer <= 0) nextGesture();
  } else if (state === 'thinking') {
    if (gesture.goal !== THINK) { gesture.goal = THINK; gesture.omega = 4.5; gesture.leanGoal = -0.6; }
  } else if (dance.music && state === 'idle' && vrm) {
    // updateDance sceglie le pose a tempo.
  } else if (gesture.goal.L !== REST || gesture.goal.R !== REST) {
    gesture.goal = { L: REST, R: REST }; gesture.omega = 4; gesture.leanGoal = 0; gesture.timer = 0.3;
  }
  for (const s of ['L', 'R']) {
    for (const k of KEYS) {
      // Dita e polso arrivano un attimo dopo il braccio (follow-through).
      const omega = k === 'curl' ? gesture.omega * 0.6 : gesture.omega;
      [gesture.cur[s][k], gesture.vel[s][k]] = spring(gesture.cur[s][k], gesture.vel[s][k], gesture.goal[s][k], omega, dt);
    }
  }
  [gesture.lean, gesture.leanVel] = spring(gesture.lean, gesture.leanVel, gesture.leanGoal || 0, 3, dt);

  // Accenti: confronta il volume attuale con la sua media recente.
  beat.avg += (mouthLevel - beat.avg) * Math.min(1, dt * 4);
  beat.cooldown -= dt;
  if (talking && beat.cooldown <= 0 && mouthLevel > 0.35 && mouthLevel - beat.avg > 0.15) {
    beat.handVel += 3.5; beat.nodVel += 1.6; beat.cooldown = 0.35 + Math.random() * 0.25;
  }
  [beat.hand, beat.handVel] = spring(beat.hand, beat.handVel, 0, 12, dt);
  [beat.nod, beat.nodVel] = spring(beat.nod, beat.nodVel, 0, 10, dt);
}

// ------------------------------------------------------------------ ballo
// Quando c'è musica (l'app nativa manda {type:'music', playing}) e sofIA non sta facendo altro, balla:
// molleggia sulle ginocchia a tempo, ondeggia con i fianchi e cambia passo ogni 8 battute.
const DANCE_BPM = 116;   // tempo medio della musica pop, quando non si conosce quello vero del brano
const DANCE_MOVES = [
  [{ L: pose({ lift: 0.55, open: 0.15, bend: 1.7, twist: 0.35, curl: 0.9 }), R: pose({ lift: 0.15, open: 0.1, bend: 1.2, twist: 0.3, curl: 0.9 }) },
   { L: pose({ lift: 0.15, open: 0.1, bend: 1.2, twist: 0.3, curl: 0.9 }), R: pose({ lift: 0.55, open: 0.15, bend: 1.7, twist: 0.35, curl: 0.9 }) }],  // pugni alternati
  [{ L: pose({ lift: 0.3, open: 2.7, bend: 0.5, twist: 0.1, curl: 0.15 }), R: pose({ lift: 0.3, open: 2.3, bend: 0.8, twist: 0.1, curl: 0.15 }) },
   { L: pose({ lift: 0.3, open: 2.3, bend: 0.8, twist: 0.1, curl: 0.15 }), R: pose({ lift: 0.3, open: 2.7, bend: 0.5, twist: 0.1, curl: 0.15 }) }],  // braccia in alto
  [{ L: pose({ lift: 0.75, open: 0.1, bend: 1.3, twist: 0.95, curl: 0.1 }), R: pose({ lift: 0.75, open: 0.1, bend: 1.3, twist: 0.95, curl: 0.1 }) },
   { L: pose({ lift: 0.55, open: 0.3, bend: 1.3, twist: 0.35, curl: 0.1 }), R: pose({ lift: 0.55, open: 0.3, bend: 1.3, twist: 0.35, curl: 0.1 }) }],  // battimani
  [{ L: pose({ lift: 0.1, open: 0.15, bend: 0.7, twist: 0.2, curl: 0.4, wrist: 0.3 }), R: pose({ lift: 0.1, open: 0.05, bend: 0.45, twist: 0.1, curl: 0.4 }) },
   { L: pose({ lift: 0.1, open: 0.05, bend: 0.45, twist: 0.1, curl: 0.4 }), R: pose({ lift: 0.1, open: 0.15, bend: 0.7, twist: 0.2, curl: 0.4, wrist: 0.3 }) }],  // groove rilassato
];
// bpm e fase arrivano dal desktop quando il microfono sente la musica; altrimenti tempo fisso.
const dance = { music: false, weight: 0, vel: 0, beat: 0, lastBeat: -1, move: 3, bpm: DANCE_BPM, phaseErr: 0 };

function syncDance(msg) {
  dance.music = !!msg.playing;
  if (!msg.playing) return;
  if (!msg.bpm || msg.beat_ago == null) { dance.bpm = DANCE_BPM; return; }
  dance.bpm = msg.bpm;
  // Di quanto siamo fuori tempo (in battute, tra -0,5 e 0,5): si recupera piano in updateDance.
  const want = (msg.beat_ago * msg.bpm) / 60;
  let err = (want - Math.floor(want)) - (dance.beat - Math.floor(dance.beat));
  err -= Math.round(err);
  dance.phaseErr = err;
}
const legs = { len: 0.8, hipsY: 0 };

function measureLegs() {
  const up = bone('leftUpperLeg'), foot = bone('leftFoot'), hips = bone('hips');
  if (hips) legs.hipsY = hips.position.y;
  if (up && foot) legs.len = up.getWorldPosition(new THREE.Vector3()).distanceTo(foot.getWorldPosition(new THREE.Vector3()));
}

function updateDance(dt, t) {
  const target = dance.music && state === 'idle' && vrm ? 1 : 0;
  [dance.weight, dance.vel] = spring(dance.weight, dance.vel, target, 2.5, dt);
  if (dance.weight < 0.002) { dance.weight = 0; return; }
  const fix = dance.phaseErr * Math.min(1, dt * 3);
  dance.phaseErr -= fix;
  dance.beat += (dt * dance.bpm) / 60 + fix;
  const n = Math.floor(dance.beat);
  if (n !== dance.lastBeat && target) {
    if (n % 8 === 0) {  // nuovo passo, diverso dal precedente
      let m;
      do { m = Math.floor(Math.random() * DANCE_MOVES.length); } while (m === dance.move);
      dance.move = m;
    }
    gesture.goal = DANCE_MOVES[dance.move][n % 2];
    gesture.omega = 11;
    gesture.leanGoal = n % 2 ? 0.5 : -0.5;
  }
  dance.lastBeat = n;
}

/** Corpo che balla: ginocchia, fianchi, busto e testa, pesati da dance.weight. */
function applyDance(f) {
  const w = dance.weight;
  const hips = bone('hips');
  if (!hips) return;
  const b = dance.beat;
  const dip = 0.5 + 0.5 * Math.cos(2 * Math.PI * b);   // giù sul battere
  const side = Math.sin(Math.PI * b);                   // un fianco per battuta
  const knee = 0.25 * dip * w;
  hips.position.y = legs.hipsY - legs.len * (1 - Math.cos(knee));
  hips.rotation.set(0, side * 0.12 * w, side * 0.07 * w * f);
  for (const s of ['left', 'right']) {
    const up = bone(s + 'UpperLeg'), low = bone(s + 'LowerLeg'), foot = bone(s + 'Foot');
    if (up) up.rotation.set(-knee * f, 0, -side * 0.07 * w * f);
    if (low) low.rotation.x = 2 * knee * f;
    if (foot) foot.rotation.x = -knee * f;
  }
}

const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
const SEGMENTS = [['Proximal', 0.8], ['Intermediate', 1], ['Distal', 0.7]];

function applyArm(side, p, f, t) {
  const L = side === 'L', m = L ? 1 : -1;      // m: specchia il lato destro
  const upper = bone(L ? 'leftUpperArm' : 'rightUpperArm');
  const lower = bone(L ? 'leftLowerArm' : 'rightLowerArm');
  const sway = Math.sin(t * 1.1 + (L ? 0 : 1.3)) * 0.03;
  // Il colpo d'accento piega un po' di più il gomito che sta gesticolando.
  const active = p.bend > 0.6 ? beat.hand * 0.12 : 0;
  if (upper) upper.rotation.set(-p.lift * f, -p.twist * m, m * (-1.2 + p.open + sway) * f);
  if (lower) lower.rotation.set(0, -m * (p.bend + active), 0);
  const hand = bone(L ? 'leftHand' : 'rightHand');
  if (hand) hand.rotation.set(0, 0, -m * p.wrist * f);
  for (const fi of FINGERS) {
    const extra = fi === 'Little' ? 1.25 : fi === 'Index' ? 0.8 * (1 - p.point) : 1;  // il mignolo si piega di più
    for (const [seg, k] of SEGMENTS) {
      const n = bone((L ? 'left' : 'right') + fi + seg);
      if (n) n.rotation.set(0, 0, -m * p.curl * k * extra * f);
    }
  }
}

function bone(name) {
  return vrm?.humanoid.getNormalizedBoneNode(name);
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  // Su Android, ridotta a bolla, la scena sta in una finestra di 1 pixel: inutile animarla (la voce va avanti lo stesso).
  if (window.innerWidth <= 2) return;
  const t = clock.elapsedTime;

  if (vrm) {
    // Braccia: lungo i fianchi a riposo (i modelli partono in T-pose), gesti mentre parla.
    const f = axisFlip;
    updateDance(dt, t);
    updateGesture(dt);
    applyDance(f);
    applyArm('L', gesture.cur.L, f, t);
    applyArm('R', gesture.cur.R, f, t);

    // Respiro e oscillazione leggera.
    const spine = bone('spine'), chest = bone('chest') || bone('upperChest'), neck = bone('neck'), head = bone('head');
    const dw = dance.weight, dside = Math.sin(Math.PI * dance.beat);
    mood.shown.energy += (mood.energy - mood.shown.energy) * Math.min(1, dt * 0.5);
    mood.shown.cheer += (mood.cheer - mood.shown.cheer) * Math.min(1, dt * 0.5);
    const tired = Math.max(0, 0.55 - mood.shown.energy) / 0.5; // 0 = riposata, ~1 = stanchissima
    breath += dt * 1.6 * (1 - 0.35 * tired);
    if (spine) spine.rotation.set(Math.sin(breath) * 0.015 * (1 + 0.6 * tired) * f, Math.sin(t * 0.5) * 0.03 + gesture.lean * 0.07 - dside * 0.1 * dw,
      (Math.sin(t * 0.7) * 0.02 - dside * 0.1 * dw) * f);
    if (chest) chest.rotation.x = Math.sin(breath + 0.5) * 0.02 * f;

    // Testa: inclinata quando ascolta, "pensierosa" quando pensa, annuisce quando parla.
    let tiltZ = 0, tiltX = 0;
    if (state === 'listening') { tiltZ = 0.12; tiltX = 0.05; }
    else if (state === 'thinking') { tiltZ = -0.16 + Math.sin(t * 0.9) * 0.03; tiltX = -0.12; }
    else if (state === 'speaking') { tiltX = beat.nod * 0.06 + Math.sin(t * 1.7) * 0.02; tiltZ = gesture.lean * -0.04; }
    tiltX += (0.5 + 0.5 * Math.cos(2 * Math.PI * dance.beat)) * 0.1 * dw;   // la testa va a tempo
    if (state === 'idle') tiltX += 0.06 * tired;                               // stanca: testa un po' giù
    tiltZ += dside * 0.1 * dw;
    if (head) {
      head.rotation.z = THREE.MathUtils.lerp(head.rotation.z, tiltZ * f, 0.08);
      head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, tiltX * f, 0.08);
    }
    if (neck) neck.rotation.y = Math.sin(t * 0.4) * 0.05;

    // Sguardo: in alto di lato quando pensa, altrimenti segue il cursore del mouse.
    if (state === 'thinking') {
      const head3 = bone('head').getWorldPosition(new THREE.Vector3());
      const drift = Math.sin(t * 0.7) * 0.15;
      lookTarget.position.lerp(new THREE.Vector3(head3.x - 0.6 + drift, head3.y + 0.55, camera.position.z), 0.05);
    } else if (cursor) {
      const nx = (cursor.x / cursor.w) * 2 - 1;
      const ny = (cursor.y / cursor.h) * 2 - 1;
      const head3 = bone('head').getWorldPosition(new THREE.Vector3());
      const goal = new THREE.Vector3(head3.x + nx * 1.5, head3.y - ny * 1.0, camera.position.z);
      lookTarget.position.lerp(goal, 0.1);
    }

    const em = vrm.expressionManager;
    if (em) {
      // Battito di ciglia.
      blinkTimer -= dt;
      if (blinkTimer <= 0 && blinkPhase < 0) blinkPhase = 0;
      if (blinkPhase >= 0) {
        blinkPhase += dt / (0.15 + 0.12 * tired);  // stanca: palpebre più lente
        em.setValue('blink', Math.sin(Math.min(blinkPhase, 1) * Math.PI));
        if (blinkPhase >= 1) { blinkPhase = -1; blinkTimer = (2 + Math.random() * 4) * (1 - 0.4 * tired); em.setValue('blink', 0); }
      }
      // Emozioni (si dissolvono dopo qualche secondo).
      const now = performance.now();
      const target = now < emotion.until ? 1 : 0;
      emotion.weight = THREE.MathUtils.lerp(emotion.weight, target, 0.06);
      // Sotto le emozioni del momento c'è l'umore: un filo di sorriso, un po' di tristezza, occhi stanchi.
      const calm = 1 - emotion.weight;
      const base = {
        happy: Math.max(0, mood.shown.cheer - 0.2) * 0.35,
        sad: Math.max(0, -mood.shown.cheer - 0.1) * 0.4,
        relaxed: tired * 0.35,
      };
      for (const name of ['happy', 'sad', 'angry', 'surprised', 'relaxed']) {
        const now = name === emotion.name ? emotion.weight * 0.8 : 0;
        em.setValue(name, Math.max(now, (base[name] || 0) * calm));
      }
      // Sorriso a riposo scelto nell'editor (le emozioni lo sostituiscono mentre durano).
      if (look.smile && emotion.weight < 0.5) em.setValue('happy', Math.max(em.getValue('happy') || 0, look.smile * (1 - emotion.weight * 2)));
      if (state === 'listening' && emotion.weight < 0.1) em.setValue('happy', 0.25);
      if (dw > 0 && emotion.weight < 0.5) em.setValue('happy', Math.max(em.getValue('happy') || 0, 0.55 * dw));  // si diverte
      // "Mmh...": bocca un po' a cuore mentre pensa.
      thinkMouth = THREE.MathUtils.lerp(thinkMouth, state === 'thinking' ? 0.22 : 0, 0.06);
      // Lip-sync: apertura dalla voce, con un po' di varietà di vocali.
      const vowel = Math.sin(t * 9) > 0.3 ? 'oh' : 'aa';
      em.setValue('aa', vowel === 'aa' ? mouthLevel : mouthLevel * 0.3);
      em.setValue('oh', vowel === 'oh' ? mouthLevel * 0.8 : 0);
      em.setValue('ou', thinkMouth);
    }
    animateExtras(vrm, t);
    vrm.update(dt);
  }
  renderer.render(scene, camera);
}
animate();

// Ritratto della sola testa, quadrato e con lo sfondo trasparente (la bolla di Android). Si disegna un fotogramma
// con la camera sul viso e subito dopo quello normale: lo schermo mostra solo l'ultimo, quindi non si vede niente.
const portraitCam = new THREE.PerspectiveCamera(20, 1, 0.05, 20);
window.__sofiaPortrait = (size = 192) => {
  if (!vrm) return '';
  const head = bone('head').getWorldPosition(new THREE.Vector3());
  const top = headTop(vrm, look);
  const h = Math.max(0.12, top - head.y);           // dall'attacco della testa alla cima dei capelli
  const centerY = head.y + h * 0.3;
  const frameH = h * 1.75;
  const dist = frameH / 2 / Math.tan(THREE.MathUtils.degToRad(portraitCam.fov / 2));
  const el = renderer.domElement;
  portraitCam.aspect = el.width / el.height;
  portraitCam.updateProjectionMatrix();
  portraitCam.position.set(head.x, centerY, head.z + dist);
  portraitCam.lookAt(head.x, centerY, head.z);
  portraitCam.updateMatrixWorld();
  renderer.render(scene, portraitCam);
  const out = document.createElement('canvas');
  out.width = out.height = size;
  const side = Math.min(el.width, el.height);
  out.getContext('2d').drawImage(el, (el.width - side) / 2, (el.height - side) / 2, side, side, 0, 0, size, size);
  renderer.render(scene, camera);
  return out.toDataURL('image/png');
};

// La scena prende la misura del canvas: nel chiosco, con un pannello aperto, è solo la colonna a destra.
function fitScene() {
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (vrm) frameCamera();
}
window.addEventListener('resize', fitScene);

// ------------------------------------------------------------------ audio e lip-sync

const audioCtx = new AudioContext();
const analyser = audioCtx.createAnalyser();
analyser.fftSize = 1024;
analyser.connect(audioCtx.destination);
const samples = new Float32Array(analyser.fftSize);
const queue = [];
let current = null;

function updateMouth() {
  requestAnimationFrame(updateMouth);
  if (!current) { mouthLevel *= 0.7; return; }
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const s of samples) sum += s * s;
  const rms = Math.sqrt(sum / samples.length);
  const level = Math.min(1, Math.max(0, (rms - 0.01) * 7));
  mouthLevel = THREE.MathUtils.lerp(mouthLevel, level, 0.5);
}
updateMouth();

function beep(freq = 880, duration = 0.12) {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + duration);
}

async function enqueueAudio(msg) {
  const bytes = Uint8Array.from(atob(msg.wav), (c) => c.charCodeAt(0));
  try {
    msg.buffer = await audioCtx.decodeAudioData(bytes.buffer);
  } catch (e) {
    console.error('Audio non valido', e);
    send({ type: 'playback_done', id: msg.id });
    return;
  }
  queue.push(msg);
  if (!current) playNext();
}

function playNext() {
  const msg = queue.shift();
  if (!msg) { current = null; return; }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  const src = audioCtx.createBufferSource();
  src.buffer = msg.buffer;
  src.connect(analyser);
  current = { src, id: msg.id };
  appendBubbleText(msg.text);
  src.onended = () => {
    send({ type: 'playback_done', id: msg.id });
    if (current && current.id === msg.id) playNext();
  };
  src.start();
}

function stopAudio() {
  for (const m of queue.splice(0)) send({ type: 'playback_done', id: m.id });
  if (current) {
    const { src, id } = current;
    current = null;
    src.onended = null;
    try { src.stop(); } catch {}
    send({ type: 'playback_done', id });
  }
}

// ------------------------------------------------------------------ fumetto e stato

let hideTimer = null;
let newTurn = true;

function showBubble(userText, html, sticky = false) {
  $('user-line').textContent = userText || '';
  $('bubble-text').innerHTML = html;
  $('bubble').classList.remove('hidden');
  clearTimeout(hideTimer);
  if (!sticky) scheduleHide();
}

function appendBubbleText(text) {
  if (newTurn) { $('bubble-text').textContent = ''; newTurn = false; }
  const el = $('bubble-text');
  el.textContent = (el.textContent + ' ' + text).trim();
  el.parentElement.scrollTop = el.parentElement.scrollHeight;
  $('bubble').classList.remove('hidden');
  clearTimeout(hideTimer);
}

function scheduleHide(ms = 9000) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (state === 'idle' && $('confirm').classList.contains('hidden')) $('bubble').classList.add('hidden');
  }, ms);
}

const STATE_LABEL = { idle: 'in attesa', listening: 'ti ascolto…', thinking: 'ci penso…', speaking: 'parlo', offline: 'backend non collegato' };

function setState(s) {
  const prev = state;
  state = s;
  $('status').dataset.state = s;
  $('status-text').textContent = STATE_LABEL[s] || s;
  $('status').classList.toggle('visible', s !== 'idle');
  if (s === 'listening' && prev !== 'listening') beep(880);
  if (s === 'idle') scheduleHide();
}

// ------------------------------------------------------------------ WebSocket

let ws = null;
let confirmId = null;

function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function send(msg) {
  // Su Android il "backend" è l'app stessa: i messaggi passano dal ponte nativo invece che dal WebSocket.
  if (window.sofia.send) window.sofia.send(msg);
  else if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function connect() {
  if (window.sofia.onMessage) {
    window.sofia.onMessage(handleMessage);
    send({ type: 'hello' });
    return;
  }
  ws = new WebSocket(cfg.wsUrl);
  ws.onopen = () => send({ type: 'hello' });
  ws.onclose = () => {
    setState('offline');
    setTimeout(connect, 2000);
  };
  ws.onmessage = (ev) => handleMessage(JSON.parse(ev.data));
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'panel':
      kiosk?.panel(msg);
      break;
    case 'now_playing':
      kiosk?.nowPlaying(msg);
      break;
    case 'state':
      setState(msg.state);
      break;
    case 'music':
      syncDance(msg);
      break;
    case 'user_text':
      newTurn = true;
      showBubble(`Tu: ${msg.text}`, '…', true);
      break;
    case 'audio':
      enqueueAudio(msg);
      break;
    case 'emotion':
      emotion.name = msg.name;
      emotion.until = performance.now() + 4000;
      break;
    case 'mood':
      mood.energy = Number(msg.energy) || 0;
      mood.cheer = Number(msg.cheer) || 0;
      break;
    case 'camera':
      window.sofia.cameraState?.(!!msg.enabled);
      break;
    case 'tool':
      if (newTurn) showBubble($('user-line').textContent, `<i>(${msg.name}…)</i>`, true);
      break;
    case 'confirm':
      confirmId = msg.id;
      newTurn = true;
      $('confirm').classList.remove('hidden');
      break;
    case 'confirm_done':
      if (confirmId === msg.id) { confirmId = null; $('confirm').classList.add('hidden'); }
      newTurn = true;
      break;
    case 'assistant_done':
      newTurn = true;
      break;
    case 'error':
      showBubble('', `⚠️ ${msg.message}`, true);
      break;
    case 'workspace':
      $('folder').textContent = msg.name ? `${msg.is_file ? '📄' : '📁'} ${msg.name}` : '';
      $('folder').title = msg.path || '';
      break;
    case 'render_pdf':
      window.sofia.htmlToPdf(msg.html)
        .then((pdf) => send({ type: 'pdf_result', id: msg.id, ok: true, pdf: bytesToBase64(pdf) }))
        .catch((err) => send({ type: 'pdf_result', id: msg.id, ok: false, error: String(err.message || err) }));
      break;
  }
}
// Chiosco (mini PC con schermo touch): pannelli accanto a lei e brano in corso.
const kiosk = cfg.kiosk ? initKiosk({ send, fit: fitScene }) : null;
connect();

$('btn-yes').onclick = () => { send({ type: 'confirm_reply', id: confirmId, ok: true }); $('confirm').classList.add('hidden'); };
$('btn-no').onclick = () => { send({ type: 'confirm_reply', id: confirmId, ok: false }); $('confirm').classList.add('hidden'); };

// ------------------------------------------------------------------ interazione

// Clic = parla / interrompi; trascina = sposta la finestra; doppio clic = scrivi; tasto destro = menu.
let drag = null;
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  if (kiosk) { onAvatarClick(); return; } // a tutto schermo non si trascina: un tocco è un tocco
  drag = { x: e.screenX, y: e.screenY, moved: false };
});
window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  window.sofia.moveBy(dx, dy);
  drag.x = e.screenX;
  drag.y = e.screenY;
});
window.addEventListener('mouseup', () => {
  if (drag && !drag.moved) onAvatarClick();
  drag = null;
});

// Ridimensiona: trascina la maniglia nell'angolo in basso a destra, oppure Ctrl + rotellina.
const grip = $('resize-grip');
let sizing = null;
grip.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  sizing = { y: e.screenY, x: e.screenX };
  grip.classList.add('active');
});
window.addEventListener('mousemove', (e) => {
  if (!sizing) return;
  // Segue il movimento più ampio: in diagonale, in basso o a destra.
  const dy = e.screenY - sizing.y;
  const dx = (e.screenX - sizing.x) * (window.innerHeight / window.innerWidth);
  const dh = Math.abs(dx) > Math.abs(dy) ? dx : dy;
  if (Math.abs(dh) < 2) return;
  window.sofia.resizeBy(Math.round(dh));
  sizing = { y: e.screenY, x: e.screenX };
});
window.addEventListener('mouseup', () => {
  sizing = null;
  grip.classList.remove('active');
});
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || kiosk) return;
  e.preventDefault();
  window.sofia.resizeScale(e.deltaY < 0 ? 1.08 : 1 / 1.08);
}, { passive: false });
document.addEventListener('mouseenter', () => document.body.classList.add('hover'));
document.addEventListener('mouseleave', () => document.body.classList.remove('hover'));
window.addEventListener('mousemove', () => document.body.classList.add('hover'));

let clickTimer = null;
function onAvatarClick() {
  // Aspetta un attimo per distinguere il clic singolo dal doppio clic.
  clearTimeout(clickTimer);
  clickTimer = setTimeout(() => {
    if (audioCtx.state === 'suspended') audioCtx.resume();
    if (kiosk?.isOpen() && state === 'idle') { kiosk.close(); return; } // toccandola si torna a lei
    if (state === 'speaking' || state === 'thinking') { stopAudio(); send({ type: 'stop' }); }
    else if (state === 'idle') send({ type: 'wake' });
  }, 250);
}
canvas.addEventListener('dblclick', () => { clearTimeout(clickTimer); openTextInput(); });
canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); window.sofia.contextMenu(); });

function openTextInput() {
  window.sofia.focusInput();
  $('text-form').classList.remove('hidden');
  $('text-input').focus();
}
$('text-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('text-input').value.trim();
  if (text) send({ type: 'text_input', text });
  $('text-input').value = '';
  $('text-form').classList.add('hidden');
});
$('text-input').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('text-form').classList.add('hidden');
});

window.sofia.onTray((action) => {
  if (action === 'wake') send({ type: 'wake' });
  else if (action === 'text') openTextInput();
  else if (action === 'stop') { stopAudio(); send({ type: 'stop' }); }
  else if (action === 'mic-on') send({ type: 'mic', enabled: true });
  else if (action === 'mic-off') send({ type: 'mic', enabled: false });
  else if (action === 'cam-on') send({ type: 'camera', enabled: true });
  else if (action === 'cam-off') send({ type: 'camera', enabled: false });
});

// Trascina un .vrm sulla finestra per cambiare avatar.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  // Una cartella trascinata diventa la cartella di lavoro di Sofia.
  for (const f of files) {
    const p = window.sofia.pathForFile(f);
    if (p && (await window.sofia.isDirectory(p))) {
      send({ type: 'workspace', path: p });
      return;
    }
  }
  const file = files.find((f) => f.name.toLowerCase().endsWith('.vrm'));
  if (!file) {
    // Un singolo file qualsiasi: Sofia lavora su quello.
    const p = files.length ? window.sofia.pathForFile(files[0]) : '';
    if (files.length > 1) showBubble('', 'Trascinami <b>un file alla volta</b>, oppure la cartella che li contiene.');
    else if (p) send({ type: 'workspace', path: p });
    return;
  }
  const data = await file.arrayBuffer();
  try {
    await window.sofia.importModel(file.name, new Uint8Array(data));
    Object.assign(cfg, await window.sofia.getConfig()); // il look del nuovo modello (se era già stato personalizzato)
    await loadVRM(data);
    showBubble('', 'Ti piace il mio nuovo aspetto?');
  } catch (err) {
    showBubble('', `Modello non valido: ${err.message}`);
  }
});

// Su Windows le zone trasparenti lasciano passare i clic verso il desktop.
if (cfg.platform !== 'linux' && cfg.platform !== 'android') {
  const gl = renderer.getContext();
  const pixel = new Uint8Array(4);
  let ignoring = false;
  window.addEventListener('mousemove', (e) => {
    if (drag || sizing) return;
    const overUi = e.target.closest('#bubble, #text-form, #status, #resize-grip');
    let transparent = false;
    if (!overUi) {
      const x = Math.floor(e.clientX * window.devicePixelRatio);
      const y = Math.floor((window.innerHeight - e.clientY) * window.devicePixelRatio);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      transparent = pixel[3] < 20;
    }
    if (transparent !== ignoring) {
      ignoring = transparent;
      window.sofia.ignoreMouse(transparent);
    }
  });
}

setState('offline');
loadDefaultModel();
