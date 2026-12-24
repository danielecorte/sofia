// Avatar VRM: rendering, animazioni idle, lip-sync, fumetto e collegamento al backend.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { animateExtras, applyLook, applyLookLive, findParts, headTop, normalizeLook } from './look.js';
import { initKiosk } from './kiosk.js';
import { createRetarget } from './mocap.js';
import { createActivity } from './lavagna.js';
import { createWake, BED } from './risveglio.js';
import { createSky } from './cielo.js';
import { toolLabel } from './attrezzi.js';
import { createAccessories } from './accessori.js';
import { createKpop, KPOP_BEATS } from './kpop.js';
import { COSTUMES, costumeFor, DAY_ONLY, holiday } from './feste.js';
import ALZARSI from './mocap/alzarsi.js';
import STIRACCHIARSI from './mocap/stiracchiarsi.js';

const $ = (id) => document.getElementById(id);
const cfg = await window.sofia.getConfig();
if (cfg.kiosk) window.Tastiera?.init(); // solo touch: tastiera a schermo per «Scrivimi qualcosa…»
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
const frame = { centerY: 1, sitCenterY: 1, dist: 3, shown: null };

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
  frame.dist = dist;
  // Seduta per terra l'inquadratura scende: i piedi restano appena sopra il bordo in basso.
  frame.centerY = centerY;
  frame.sitCenterY = Math.min(centerY, -0.24 + height / 2);
  frame.shown = null;
  lookTarget.position.set(0, headY - 0.05, dist);
  camera.updateMatrixWorld();
  fitBubble(headY);
}

// Il fumetto non deve scendere sulla faccia: la sua altezza massima arriva fino alla cima
// della testa (il testo in più scorre, mostrando sempre le ultime righe).
let bubbleHeadY = null;
function fitBubble(headTopY = bubbleHeadY) {
  if (headTopY == null || cfg.kiosk) return;   // chiosco: il fumetto sta in basso (style.css)
  bubbleHeadY = headTopY;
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
  look = normalizeLook(cfg.look);
  costume = todayCostume();
  applyLook(vrm, dressed(look));
  sendParts();
  axisFlip = loaded.meta?.metaVersion === '0' ? -1 : 1;
  scene.add(vrm.scene);
  if (vrm.lookAt) vrm.lookAt.target = lookTarget;
  vrm.update(0);
  measureLegs();
  frameCamera();
  // Accessori del meteo (chiosco): si attaccano al modello ancora a riposo.
  accessories?.dispose();
  accessories = cfg.kiosk ? createAccessories(vrm) : null;
  mo.retarget = ALZARSI ? createRetarget(vrm) : null;  // movimenti registrati adattati a questo modello
}

async function loadDefaultModel() {
  await loadModelOnce();
  nap.shownAt = performance.now();
  kiosk?.boot.model(1);  // chiosco: la schermata di avvio si apre e si vede lei che dorme
}

async function loadModelOnce() {
  if (!cfg.model) {
    nap.asleep = false;
    showBubble('', 'Ciao! Trascina qui un modello <b>.vrm</b> (es. creato con VRoid Studio) oppure mettilo in <i>frontend/models/</i>.', true);
    return;
  }
  try {
    await loadVRM(await window.sofia.readModel(cfg.model));
  } catch (e) {
    console.error(e);
    nap.asleep = false;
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
//   roll  = braccio ruotato sul suo asse: con il braccio alzato il gomito si piega verso la testa invece che in avanti
//   hroll = mano ruotata sull'asse dell'avambraccio (pugno verticale, pollice in su, per l'ombrello)
const REST = { lift: 0.05, open: 0, bend: 0.3, twist: 0.1, curl: 0.35, wrist: 0, point: 0, roll: 0, hroll: 0 };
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
const KEYS = ['lift', 'open', 'bend', 'twist', 'curl', 'wrist', 'point', 'roll', 'hroll'];

// Posa pensierosa: indice della destra appoggiato al mento, braccio sinistro piegato sotto il gomito destro.
const THINK = {
  R: pose({ lift: 0.85, open: 0.1, bend: 2.55, twist: 0.4, curl: 0.95, wrist: 0.2, point: 0.8 }),
  L: pose({ lift: 0.45, open: 0.08, bend: 1.75, twist: 1.0, curl: 0.5, wrist: 0.1 }),
};

// Accessori del meteo e delle stagioni (accessori.js), scelti da wardrobe() ogni pochi secondi.
let accessories = null;
const FLOWERS = pose({ lift: 0.5, open: 0.12, bend: 1.6, twist: 0.45, curl: 1.0 });   // il mazzolino nella sinistra
let flowersOn = false;
let wardrobeAt = 0;

// Costume della festa di oggi (feste.js), o quello chiesto a voce. I suoi colori stanno sopra il look, che resta com'è.
let costume = '';
function todayCostume() {
  if (!cfg.kiosk) return '';
  let choice = null;
  try { choice = JSON.parse(localStorage.getItem('sofia-costume')); } catch { /* scelta illeggibile: vale la festa */ }
  const name = costumeFor(choice);
  return name && name === holiday() && choice?.name !== name && look?.accessori === false ? '' : name;
}
const dressed = (base) => (COSTUMES[costume] ? { ...base, colors: { ...base.colors, ...COSTUMES[costume].colors },
  exact: Object.keys(COSTUMES[costume].colors) } : base);

function updateCostume() {
  const next = todayCostume();
  if (next === costume || !vrm) return;
  costume = next;
  applyLookLive(vrm, dressed(look));
  wardrobeAt = 0;
}

/** Chiesto a voce: un costume, «» per toglierlo, «automatico» per tornare alle feste. Vale fino a mezzanotte. */
function chooseCostume(name) {
  const d = new Date();
  if (name === 'automatico') localStorage.removeItem('sofia-costume');
  else localStorage.setItem('sofia-costume', JSON.stringify({ name, day: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` }));
  updateCostume();
}

/** Vestiti del meteo e costume insieme: il costume toglie quelli che non ci stanno. */
function outfit(awake) {
  const c = COSTUMES[costume];
  // Col K-pop niente muffole: le dita si devono vedere.
  const base = wardrobe(awake).filter((n) => n !== 'muffole' || !dance.kpop);
  if (!c) return base;
  return [...new Set([...base.filter((n) => !c.off.includes(n)), ...c.on.filter((n) => awake || !DAY_ONLY.has(n))])];
}

/** Cosa indossa adesso: dal meteo (temperatura, sole, giorno o notte) e dalla stagione. */
function wardrobe(awake) {
  const w = sky?.weather();
  if (!w || !sky.enabled() || look?.accessori === false || !Number.isFinite(w.temp)) return [];
  const d = new Date(), md = (d.getMonth() + 1) * 100 + d.getDate();
  const spring = md >= 320 && md <= 620;
  const t = w.temp;
  if (t <= 8) return ['paraorecchie', 'sciarpa', 'muffole'];
  if (t <= 14) return spring ? ['sciarpa', 'fiocco'] : ['sciarpa'];
  if (t >= 26 && w.isDay && (w.kind === 'sereno' || w.kind === 'poco')) return awake ? ['paglia', 'occhiali'] : [];
  if (spring) return awake && w.kind !== 'pioggia' && w.kind !== 'temporale' ? ['fiocco', 'fiori'] : ['fiocco'];
  return [];
}

// Con la pioggia (meteo disegnato) tiene l'ombrello con la destra, davanti al petto.
const UMBRELLA = pose({ lift: 0.55, open: 0.2, bend: 1.55, twist: 0.3, curl: 1.45, wrist: 0.1, hroll: 0.75 });   // pugno chiuso e verticale sull'asta
let umbrellaOn = false;
// Karaoke (karaoke.js): canta anche lei. La destra tiene il microfono davanti alla bocca, il resto balla.
const SING = pose({ lift: 0.2, open: 0.22, bend: 2.3, twist: 0.2, curl: 1.45, wrist: 0.1, hroll: 0.75 });   // sotto il mento, di lato: la bocca si vede
let singOn = false;
let singMouth = 0;
const singShape = { a: 0, e: 0, i: 0, o: 0, u: 0 };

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
  if (activity.kind() === 'search') {  // cerca su internet: la posa pensierosa, anche se ha già detto qualcosa
    if (gesture.goal !== THINK) { gesture.goal = THINK; gesture.omega = 4.5; gesture.leanGoal = -0.6; }
  } else if (talking) {
    gesture.timer -= dt;
    if (gesture.timer <= 0) nextGesture();
  } else if (state === 'thinking') {
    if (gesture.goal !== THINK) { gesture.goal = THINK; gesture.omega = 4.5; gesture.leanGoal = -0.6; }
  } else if (dancing()) {
    // updateDance sceglie le pose a tempo.
  } else if (sit.weight > 0.35 && sit.target) {
    if (gesture.goal !== HUG) { gesture.goal = HUG; gesture.omega = 3; gesture.leanGoal = 0; }
  } else if (gesture.goal.L !== REST || gesture.goal.R !== REST) {
    gesture.goal = { L: REST, R: REST }; gesture.omega = 4; gesture.leanGoal = 0; gesture.timer = 0.3;
  }
  umbrellaOn = !!sky?.raining() && nap.waking < 0 && !nap.asleep && nap.tobed < 0 && !dancing() && sit.weight < 0.3
    && !activity.isWriting();
  flowersOn = !!accessories?.holding() && nap.waking < 0 && !nap.asleep && nap.tobed < 0 && !dancing() && sit.weight < 0.3;
  singOn = !!kiosk?.karaoke.singing() && dancing() && nap.waking < 0 && !nap.asleep && nap.tobed < 0;
  accessories?.holdMic(singOn);
  for (const s of ['L', 'R']) {
    const goal = singOn && s === 'R' ? SING : umbrellaOn && s === 'R' ? UMBRELLA : flowersOn && s === 'L' ? FLOWERS : gesture.goal[s];
    for (const k of KEYS) {
      // Dita e polso arrivano un attimo dopo il braccio (follow-through).
      const omega = k === 'curl' ? gesture.omega * 0.6 : (singOn && s === 'R') || (umbrellaOn && s === 'R') || (flowersOn && s === 'L') ? 4 : gesture.omega;
      [gesture.cur[s][k], gesture.vel[s][k]] = spring(gesture.cur[s][k], gesture.vel[s][k], goal[k], omega, dt);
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
// Una mossa: le pose delle braccia, una per battuta, ripetute in giro (le lunghezze dividono 8, così una mossa
// finisce sempre prima del cambio); body = cosa fa il corpo oltre al molleggio:
//   hop  = saltelli a tempo (altezza in metri)   spin = giravolta completa nelle ultime 2 battute di ogni 4
//   hips = ondeggiare dei fianchi più ampio (moltiplica quello normale)
const DANCE_MOVES = [
  { name: 'pugni', arms: [
    { L: pose({ lift: 0.55, open: 0.15, bend: 1.7, twist: 0.35, curl: 0.9 }), R: pose({ lift: 0.15, open: 0.1, bend: 1.2, twist: 0.3, curl: 0.9 }) },
    { L: pose({ lift: 0.15, open: 0.1, bend: 1.2, twist: 0.3, curl: 0.9 }), R: pose({ lift: 0.55, open: 0.15, bend: 1.7, twist: 0.35, curl: 0.9 }) }] },
  { name: 'braccia in alto', arms: [
    { L: pose({ lift: 0.3, open: 2.7, bend: 0.5, twist: 0.1, curl: 0.15 }), R: pose({ lift: 0.3, open: 2.3, bend: 0.8, twist: 0.1, curl: 0.15 }) },
    { L: pose({ lift: 0.3, open: 2.3, bend: 0.8, twist: 0.1, curl: 0.15 }), R: pose({ lift: 0.3, open: 2.7, bend: 0.5, twist: 0.1, curl: 0.15 }) }] },
  { name: 'battimani', arms: [
    { L: pose({ lift: 0.75, open: 0.1, bend: 1.3, twist: 0.95, curl: 0.1 }), R: pose({ lift: 0.75, open: 0.1, bend: 1.3, twist: 0.95, curl: 0.1 }) },
    { L: pose({ lift: 0.55, open: 0.3, bend: 1.3, twist: 0.35, curl: 0.1 }), R: pose({ lift: 0.55, open: 0.3, bend: 1.3, twist: 0.35, curl: 0.1 }) }] },
  { name: 'groove', arms: [
    { L: pose({ lift: 0.1, open: 0.15, bend: 0.7, twist: 0.2, curl: 0.4, wrist: 0.3 }), R: pose({ lift: 0.1, open: 0.05, bend: 0.45, twist: 0.1, curl: 0.4 }) },
    { L: pose({ lift: 0.1, open: 0.05, bend: 0.45, twist: 0.1, curl: 0.4 }), R: pose({ lift: 0.1, open: 0.15, bend: 0.7, twist: 0.2, curl: 0.4, wrist: 0.3 }) }] },
  { name: 'saltelli', body: { hop: 0.1 }, arms: [
    { L: pose({ lift: 1.1, open: -0.1, bend: 1.6, twist: 0.3, curl: 0.9 }), R: pose({ lift: -0.5, open: 0.1, bend: 0.8, twist: 0.1, curl: 0.9 }) },
    { L: pose({ lift: -0.5, open: 0.1, bend: 0.8, twist: 0.1, curl: 0.9 }), R: pose({ lift: 1.1, open: -0.1, bend: 1.6, twist: 0.3, curl: 0.9 }) }] },
  { name: 'piroetta', body: { spin: true }, arms: [
    // preparazione: braccia tonde davanti, poi in alto a corona mentre gira
    { L: pose({ lift: 0.6, open: 0.1, bend: 1.1, twist: 0.9, curl: 0.2 }), R: pose({ lift: 0.6, open: 0.1, bend: 1.1, twist: 0.9, curl: 0.2 }) },
    { L: pose({ lift: 0.6, open: 0.1, bend: 1.1, twist: 0.9, curl: 0.2 }), R: pose({ lift: 0.6, open: 0.1, bend: 1.1, twist: 0.9, curl: 0.2 }) },
    { L: pose({ lift: 0.3, open: 2.75, bend: 0.8, twist: 0.8, curl: 0.2 }), R: pose({ lift: 0.3, open: 2.75, bend: 0.8, twist: 0.8, curl: 0.2 }) },
    { L: pose({ lift: 0.3, open: 2.75, bend: 0.8, twist: 0.8, curl: 0.2 }), R: pose({ lift: 0.3, open: 2.75, bend: 0.8, twist: 0.8, curl: 0.2 }) }] },
  { name: 'macarena', body: { hips: 2.2 }, arms: (() => {
    const fwd = pose({ lift: 1.5, open: -0.35, bend: 0.05, twist: 0, curl: 0.05 });
    const up = pose({ lift: 1.5, open: -0.35, bend: 0.05, twist: 0, curl: 0.05, wrist: -0.5 });       // palmo in su
    const shoulder = pose({ lift: 1.3, open: -0.2, bend: 2.0, twist: 1.25, curl: 0.1 });          // mano sulla spalla opposta
    const head = pose({ lift: 0.35, open: 2.25, bend: 2.45, twist: 0.3, curl: 0.1 });               // mani dietro la testa
    const hip = pose({ lift: -0.15, open: 0.55, bend: 1.5, twist: -0.4, curl: 0.3 });              // mani sui fianchi
    return [
      { L: REST, R: fwd }, { L: fwd, R: fwd }, { L: fwd, R: up }, { L: up, R: up },
      { L: up, R: shoulder }, { L: shoulder, R: shoulder }, { L: head, R: head }, { L: hip, R: hip },
    ];
  })() },
  { name: 'ymca', arms: (() => {
    const Y = pose({ lift: 0.15, open: 2.3, bend: 0.05, twist: 0, curl: 0.1 });               // braccia tese a V
    const M = pose({ lift: 0.35, open: 2.2, bend: 2.0, twist: 0, roll: 1.25, curl: 0.2 });    // mani sulla testa, gomiti in fuori
    const A = pose({ lift: 0.15, open: 2.55, bend: 0.75, twist: 0, roll: 1.5, curl: 0.1 });   // mani unite sopra la testa
    const Chi = pose({ lift: 0.2, open: 2.3, bend: 1.1, twist: 0, roll: 1.4, curl: 0.1 });    // la C: un braccio ad arco sopra la testa
    const Clo = pose({ lift: 0.3, open: 0.35, bend: 1.8, twist: 1.2, curl: 0.2 });            // e l'altro di traverso davanti
    return [{ L: Y, R: Y }, { L: Y, R: Y }, { L: M, R: M }, { L: M, R: M },
            { L: Clo, R: Chi, tilt: -0.4 }, { L: Clo, R: Chi, tilt: -0.4 }, { L: A, R: A }, { L: A, R: A }];
  })() },
  // Coreografia intera, con passi e corpo suoi (kpop.js): le braccia cambiano a mezza battuta in updateDance.
  { name: 'kpop', kpop: true, beats: KPOP_BEATS, show: KPOP_BEATS * 2, arms: [{ L: REST, R: REST }] },
];
// Nomi delle mosse che si possono chiedere a voce (strumento dance del backend).
const DANCE_BY_NAME = Object.fromEntries(DANCE_MOVES.map((m, i) => [m.name, i]));
const SHOW_BEATS = 16;   // senza musica, una mossa chiesta a voce dura 16 battute
// bpm e fase arrivano dal desktop quando il microfono sente la musica; altrimenti tempo fisso.
const dance = { tilt: 0, tiltVel: 0, tiltGoal: 0, music: false, weight: 0, vel: 0, beat: 0, lastBeat: -1, move: 3, bpm: DANCE_BPM, phaseErr: 0,
                moveStart: 0, show: 0, wanted: -1, keep: 0, kpop: 0, kpopVel: 0 };
const kpop = createKpop((n) => bone(n));
// Balla se c'è musica o se le hanno chiesto una mossa, ma solo quando non sta facendo altro.
const dancing = () => (dance.music || dance.show > 0) && state === 'idle' && !!vrm;

// «Fai la macarena»: la mossa parte alla prossima battuta e resta per 16 battute (anche con la musica).
function requestDance(name) {
  const i = DANCE_BY_NAME[name];
  if (i === undefined) return;
  dance.wanted = i;
  if (!dance.music) { dance.show = DANCE_MOVES[i].show || SHOW_BEATS; dance.bpm = DANCE_BPM; }
}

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

// ------------------------------------------------------------------ annoiata
// Il backend manda {type:'bored', on}: in casa si parla ma nessuno la chiama da un po'. Si siede per terra con le
// braccia attorno alle ginocchia e dondola avanti e indietro; ogni tanto sospira. Appena qualcuno la chiama si alza.
const HUG = {
  L: pose({ lift: 0.85, open: 0.1, bend: 0.85, twist: 1.0, curl: 0.7, wrist: 0.15 }),
  R: pose({ lift: 0.85, open: 0.1, bend: 0.85, twist: 1.0, curl: 0.7, wrist: 0.15 }),
};
const sit = { on: false, target: 0, weight: 0, vel: 0, rock: 0, sigh: 0, sighAt: 8 };
// Angoli (rad): cosce su verso il petto, stinchi in avanti fino a terra, piedi piatti davanti al sedere.
const SIT = { thigh: -2.6, knee: 2.05, foot: 0.55, lean: 0.12, rock: 0.13, rockSeconds: 2.6, drop: -0.05, turn: 0.55 };  // drop: altezza del bacino da terra, sopra le caviglie

// ------------------------------------------------------------------ sonno e risveglio (solo chiosco)
// All'accensione è notte e dorme nel suo letto mentre il backend carica i modelli (la barra di caricamento è in
// kiosk.js). Quando è pronto si fa l'alba: apre gli occhi, si alza, scende dal letto e si stiracchia sbadigliando,
// mentre il buio schiarisce e si scopre lo sfondo; poi dà un calcio all'indietro al letto, che vola via in cielo
// (letto, cielo e volo in risveglio.js). Distesa, alzarsi e stiracchiarsi sono movimenti veri (motion capture del
// CMU, renderer/mocap/), adattati al modello da mocap.js.
const nap = { asleep: !!cfg.kiosk, waking: -1, ready: false, shownAt: 0, eyes: 0, yawn: 0, bed: 0, wide: 0, stand: 0, kick: -1,
              night: null, tobed: -1, busyAt: 0 };
const mo = { retarget: null, clip: null, t: 0, weight: 0, yaw: 0, next: null, nextT: 0, nextWeight: 0 };
const OPEN_EYES = 2.0;   // secondi a occhi aperti, ancora distesa, prima di alzarsi
const CROSSFADE = 0.5;   // da «alzarsi» a «stiracchiarsi»
const FADE_OUT = 1.0;    // dal movimento registrato all'animazione di sempre
// Dorme col viso verso lo schermo; mentre rotola per mettersi seduta si gira di tre quarti (con la gonna, seduta di
// fronte si vedrebbe troppo) e torna di fronte mentre si alza in piedi, quando ci si gira davvero.
// Tempi in secondi di «alzarsi»: rotola tra ROLL, si alza tra RISE.
const FLOOR_TURN = 0.6;
const ROLL = [2.0, 3.6];
const RISE = [4.8, 6.9];
const OFF_BED = [4.0, 6.2];   // (tempi di «alzarsi») scende dal letto: il bacino torna all'altezza del pavimento
const KICK = 0.9, KICK_HIT = 0.42, BACK_TO_FRAME = [2.5, 4.0];   // calcio e ritorno all'inquadratura di sempre
const wake = cfg.kiosk ? createWake({ scene, camera, canvas }) : null;
wake?.setNight(0);
// Meteo disegnato (cielo.js) e preferenze del chiosco (Impostazioni → Meteo e notte; main.js, chiosco.json).
const sky = cfg.kiosk ? createSky({ scene, camera, canvas, bone }) : null;
let kioskPrefs = { meteo: 'entrambi', nanna: true, ora: '23:00' };
// La sera va a letto: il letto cade dal cielo, lei sbadiglia e si corica («alzarsi» all'indietro) mentre si fa buio.
const TOBED_LIE = 2.0;    // secondi: prima il letto atterra, poi si corica
const QUIET_BEFORE_BED = 60 * 1000;   // va a letto solo se nessuno le parla da un minuto

/** È ora di dormire? Dall'ora scelta nelle Impostazioni fino all'alba vera (Open-Meteo, dalla scheda del meteo). */
function sleepTime(now = new Date()) {
  if (!cfg.kiosk || !kioskPrefs.nanna) return false;
  const [h, m] = kioskPrefs.ora.split(':').map(Number);
  const bed = h * 60 + m, rise = sky?.times().rise ?? 7 * 60, t = now.getHours() * 60 + now.getMinutes();
  return bed > rise ? t >= bed || t < rise : t >= bed && t < rise;
}

function maybeGoToBed() {
  if (!wake || !sleepTime() || state !== 'idle' || dancing() || sit.weight > 0.05 || kiosk?.isOpen() || activity.kind()) return;
  if (performance.now() - nap.busyAt < QUIET_BEFORE_BED) return;
  nap.tobed = 0;
  wake.drop();
}

function updateToBed(dt, up) {
  const tt = (nap.tobed += dt);
  if (state !== 'idle') {   // la chiamano mentre va a letto: resta in piedi, il letto sparisce
    nap.tobed = -1; nap.bed = nap.wide = nap.eyes = nap.yawn = 0; mo.weight = 0;
    wake.remove(); wake.setNight(1);
    return;
  }
  const mt = up - (tt - TOBED_LIE);   // tempo di «alzarsi», all'indietro
  nap.wide = keyframes(tt, [[0, 0], [1.2, 1]]);
  nap.yawn = keyframes(tt, [[0.3, 0], [0.8, 1], [1.7, 1], [2.2, 0]]);   // uno sbadiglio prima di coricarsi
  nap.eyes = keyframes(-mt, [[-1.6, 0.15], [-0.4, 1]]);
  if (tt < TOBED_LIE) {
    nap.stand = 1; nap.bed = 0; mo.weight = 0;
  } else {
    mo.clip = ALZARSI; mo.t = Math.max(0, mt); mo.next = null;
    mo.weight = keyframes(tt - TOBED_LIE, [[0, 0], [0.8, 1]]);
    mo.yaw = keyframes(mt, [[ROLL[0], 0], [ROLL[1], FLOOR_TURN], [RISE[0], FLOOR_TURN], [RISE[1], 0]]);
    nap.bed = keyframes(mt, [[OFF_BED[0], 1], [OFF_BED[1], 0]]);
    nap.stand = keyframes(mt, [[RISE[0] - 0.6, 0], [RISE[1] + 0.3, 1]]);
  }
  wake.setNight(keyframes(tt, [[TOBED_LIE, 1], [TOBED_LIE + up, 0]]), false);   // si fa notte, senza arancio
  if (mt <= 0) { nap.tobed = -1; nap.asleep = true; nap.night = true; nap.shownAt = performance.now(); }
}

// Valore a fotogrammi chiave [[t, v], ...], con passaggi morbidi.
function keyframes(t, keys) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    if (t <= t1) {
      const [t0, v0] = keys[i - 1];
      const x = (t - t0) / (t1 - t0);
      return v0 + (v1 - v0) * x * x * (3 - 2 * x);
    }
  }
  return keys[keys.length - 1][1];
}

function updateNap(dt) {
  if (state !== 'idle') nap.busyAt = performance.now();
  if (!ALZARSI || !mo.retarget) {
    if (nap.asleep && nap.ready && nap.shownAt) nap.asleep = false;  // senza movimenti: niente sonno
    nap.eyes = nap.bed = nap.wide = 0;
    if (!nap.asleep) { wake?.setNight(1); wake?.remove(); }
    return;
  }
  const up = mo.retarget.duration(ALZARSI), stretch = mo.retarget.duration(STIRACCHIARSI);
  const end = OPEN_EYES + up + stretch;
  if (nap.tobed >= 0) { updateToBed(dt, up); return; }
  if (nap.asleep) {
    // Di notte, se la chiamano, risponde dal letto: occhi socchiusi e un filo di luce.
    const talking = nap.night && state !== 'idle';
    nap.eyes = talking ? 0.55 : 1; nap.yawn = 0; nap.bed = 1; nap.wide = 1; nap.stand = 0;
    wake?.setNight(talking ? 0.35 : 0, !nap.night);
    mo.clip = ALZARSI; mo.t = 0; mo.weight = 1; mo.next = null; mo.yaw = 0;
    // Si sveglia quando il backend è pronto e lei si vede già da un paio di secondi; ma se è notte (anche
    // all'accensione) resta a letto fino all'alba.
    if (!nap.ready || !vrm || !nap.shownAt || performance.now() - nap.shownAt < 2200) return;
    if (nap.night === null) nap.night = sleepTime();
    if (nap.night && (sleepTime() || state !== 'idle' || performance.now() - nap.busyAt < 3000)) return;
    nap.asleep = false;
    nap.night = false;
    nap.waking = 0;
    return;
  }
  if (nap.waking < 0) { maybeGoToBed(); return; }
  let w = (nap.waking += dt);
  // La chiamano mentre si sveglia: niente sbadigli, il movimento sfuma subito.
  const kick0 = end + FADE_OUT, finish = kick0 + BACK_TO_FRAME[1] + 0.2;
  if (state !== 'idle' && w < kick0 + KICK_HIT) {   // niente calcio: il letto sparisce e torna l'inquadratura di sempre
    nap.waking = w = Math.max(w, kick0 + BACK_TO_FRAME[0]);
    mo.next = null; mo.weight = 0;
    wake?.remove();
  }
  nap.eyes = keyframes(w, [[0.3, 1], [1.0, 0.5], [1.3, 0.95], [1.7, 0.35], [2.6, 0.15], [OPEN_EYES + up + 0.5, 0.1],
    [OPEN_EYES + up + 0.9, 0.85], [OPEN_EYES + up + 2.2, 0.85], [OPEN_EYES + up + 2.7, 0], [end + 1, 0]]);
  nap.yawn = keyframes(w - OPEN_EYES - up, [[0.5, 0], [1.0, 1], [2.1, 1], [2.6, 0]]);
  nap.bed = keyframes(w - OPEN_EYES, [[OFF_BED[0], 1], [OFF_BED[1], 0]]);
  nap.stand = keyframes(w - OPEN_EYES, [[RISE[0] - 0.6, 0], [RISE[1] + 0.3, 1]]);  // l'inquadratura si allarga con lei in piedi
  nap.wide = keyframes(w - kick0, [[BACK_TO_FRAME[0], 1], [BACK_TO_FRAME[1], 0]]);
  wake?.setNight(keyframes(w, [[0.4, 0], [OPEN_EYES + RISE[1], 1]]));   // l'alba
  nap.kick = w >= kick0 && w < kick0 + KICK ? w - kick0 : -1;
  if (w >= kick0 + KICK_HIT && !wake?.gone) {
    wake?.launch();
    emotion.name = 'happy';
    emotion.until = performance.now() + 2500;
  }
  mo.yaw = keyframes(w - OPEN_EYES, [[ROLL[0], 0], [ROLL[1], FLOOR_TURN], [RISE[0], FLOOR_TURN], [RISE[1], 0]]);
  if (w < OPEN_EYES + up) {
    mo.clip = ALZARSI; mo.t = Math.max(0, w - OPEN_EYES); mo.weight = 1;
    const x = (w - (OPEN_EYES + up - CROSSFADE)) / CROSSFADE;
    mo.next = x > 0 ? STIRACCHIARSI : null; mo.nextT = 0; mo.nextWeight = Math.min(1, x);
  } else if (w < end) {
    mo.clip = STIRACCHIARSI; mo.t = w - OPEN_EYES - up; mo.weight = 1; mo.next = null;
  } else {
    mo.weight = Math.max(0, 1 - (w - end) / FADE_OUT);  // resta l'ultima posa e sfuma
    mo.next = null;
  }
  if (w >= end + FADE_OUT) mo.weight = 0;
  if (w >= finish) {
    nap.waking = -1;
    nap.eyes = nap.yawn = nap.bed = nap.wide = 0; nap.kick = -1;
    wake?.setNight(1);
  }
}

/** Applica il movimento registrato sopra la posa fatta a mano (e il respiro, se dorme). */
function applyMocap() {
  if (!mo.retarget || !mo.clip || mo.weight <= 0) return;
  mo.retarget.apply(mo.clip, mo.t, mo.weight, mo.yaw);
  if (mo.next) mo.retarget.apply(mo.next, mo.nextT, mo.nextWeight, mo.yaw);
  if (nap.bed > 0) bone('hips').position.y += BED.top * nap.bed;   // sul materasso
  if (nap.asleep) {  // respiro lento mentre dorme
    const chest = bone('chest') || bone('spine');
    chest?.rotateX(Math.sin(performance.now() / 1000 * 1.1) * 0.025 * axisFlip);
  }
}

// «Z z z» sopra la testa mentre dorme.
const zzz = cfg.kiosk ? document.createElement('div') : null;
if (zzz) {
  zzz.id = 'zzz';
  zzz.className = 'hidden';
  zzz.innerHTML = '<span>Z</span><span>z</span><span>z</span>';
  document.body.append(zzz);
}
// Mentre cerca su internet (nuvoletta con la lente) o scrive un file (alla lavagna): renderer/lavagna.js.
const activity = createActivity({ scene, camera, canvas, bone });

function placeZzz() {
  if (!zzz) return;
  const on = nap.asleep && nap.shownAt > 0 && state === 'idle';
  zzz.classList.toggle('hidden', !on);
  if (!on) return;
  const p = bone('head').getWorldPosition(new THREE.Vector3()).project(camera);
  const r = canvas.getBoundingClientRect();
  zzz.style.left = `${r.left + ((p.x + 1) / 2) * r.width + 30}px`;
  zzz.style.top = `${r.top + ((1 - p.y) / 2) * r.height - 70}px`;
}

function updateSit(dt) {
  sit.target = sit.on && state === 'idle' && !dancing() ? 1 : 0;
  // Si siede piano; si rialza più svelta.
  [sit.weight, sit.vel] = spring(sit.weight, sit.vel, sit.target, sit.target ? 1.3 : 2.6, dt);
  if (sit.weight < 0.002 && !sit.target) { sit.weight = 0; sit.vel = 0; return; }
  sit.rock += (dt / SIT.rockSeconds) * sit.weight;   // un dondolio (avanti e indietro) ogni 2,6 secondi
  // Sospiro: ogni 10-20 secondi la testa ricade un po' e gli occhi si chiudono di più.
  sit.sighAt -= dt;
  if (sit.sighAt <= 0 && sit.target && sit.on) { sit.sigh = 1; sit.sighAt = 10 + Math.random() * 10; }
  sit.sigh = Math.max(0, sit.sigh - dt / 2.2);
}

/** Seduta per terra, ginocchia al petto, che dondola sul sedere. Pesata da sit.weight (si somma al ballo). */
function applySit(f) {
  const w = sit.weight;
  if (!w) return;
  const hips = bone('hips');
  if (!hips) return;
  const rock = Math.sin(sit.rock * Math.PI * 2) * SIT.rock * w;
  // Il bacino scende un po' dopo che le gambe hanno cominciato a piegarsi (non come un ascensore).
  const down = Math.min(1, Math.max(0, (w - 0.15) / 0.85));
  hips.position.y -= legs.seat * down;
  hips.rotation.x += (SIT.lean * w + rock) * f;
  hips.rotation.y += SIT.turn * w;  // di tre quarti: con la gonna, di fronte si vedrebbe troppo
  for (const s of ['left', 'right']) {
    const m = s === 'left' ? 1 : -1;
    const up = bone(s + 'UpperLeg'), low = bone(s + 'LowerLeg'), foot = bone(s + 'Foot');
    // Le cosce restano dove sono mentre il bacino dondola: si alzano i piedi, come quando si dondola davvero.
    if (up) { up.rotation.x += (SIT.thigh * w - SIT.lean * w - rock * 0.5) * f; up.rotation.z += m * 0.08 * w * f; }
    if (low) low.rotation.x += SIT.knee * w * f;
    if (foot) foot.rotation.x += SIT.foot * w * f;
  }
}

const legs = { len: 0.8, hipsY: 0, seat: 0.7 };

function measureLegs() {
  const up = bone('leftUpperLeg'), foot = bone('leftFoot'), hips = bone('hips');
  kpop.measure();
  if (hips) legs.hipsY = hips.position.y;
  if (up && foot) legs.len = up.getWorldPosition(new THREE.Vector3()).distanceTo(foot.getWorldPosition(new THREE.Vector3()));
  // Per sedersi per terra: quanto scende il bacino perché arrivi appena sopra le caviglie.
  if (hips && foot) legs.seat = hips.getWorldPosition(new THREE.Vector3()).y - foot.getWorldPosition(new THREE.Vector3()).y - SIT.drop;
}

function updateDance(dt, t) {
  const target = dancing() ? 1 : 0;
  [dance.weight, dance.vel] = spring(dance.weight, dance.vel, target, 2.5, dt);
  [dance.tilt, dance.tiltVel] = spring(dance.tilt, dance.tiltVel, target ? dance.tiltGoal : 0, 7, dt);
  // Il K-pop entra e esce in fretta, e l'inquadratura si allarga per far vedere anche i passi.
  const kpopOn = target && DANCE_MOVES[dance.move].kpop && dance.lastBeat >= dance.moveStart ? 1 : 0;
  [dance.kpop, dance.kpopVel] = spring(dance.kpop, dance.kpopVel, kpopOn, 6, dt);
  if (dance.kpop < 0.002 && !kpopOn) dance.kpop = 0;
  if (!!dance.kpop !== !!dance.kpopWas) { dance.kpopWas = !!dance.kpop; wardrobeAt = 0; }
  if (dance.weight < 0.002 && !dance.kpop) { dance.weight = 0; dance.spin = 0; return; }
  const fix = dance.phaseErr * Math.min(1, dt * 3);
  dance.phaseErr -= fix;
  dance.beat += (dt * dance.bpm) / 60 + fix;
  const n = Math.floor(dance.beat);
  if (n !== dance.lastBeat && target) {
    if (dance.wanted >= 0) {             // chiesta a voce: parte subito, alla battuta
      dance.move = dance.wanted;
      dance.wanted = -1;
      dance.moveStart = n;
      dance.keep = DANCE_MOVES[dance.move].show || SHOW_BEATS;
    } else if ((n - dance.moveStart) % (DANCE_MOVES[dance.move].beats || 8) === 0 && dance.keep <= 0) {  // nuovo passo, diverso dal precedente
      let m;
      do { m = Math.floor(Math.random() * DANCE_MOVES.length); } while (m === dance.move);
      dance.move = m;
      dance.moveStart = n;
    }
    if (dance.keep > 0) dance.keep--;
    if (dance.show > 0 && !dance.music) dance.show--;
    const mv = DANCE_MOVES[dance.move];
    gesture.goal = mv.arms[(n - dance.moveStart) % mv.arms.length];
    dance.tiltGoal = gesture.goal.tilt || 0;   // busto piegato di lato (la C della YMCA)
    gesture.omega = 11;
    gesture.leanGoal = mv.body?.spin ? 0 : n % 2 ? 0.5 : -0.5;
  }
  dance.lastBeat = n;
  if (dance.kpop > 0) {
    const arms = kpop.update(dt, dance.beat - dance.moveStart, dance.bpm, dance.kpop);
    if (kpopOn) { gesture.goal = arms; gesture.omega = kpop.snap; gesture.leanGoal = 0; }
  }
}

/** Corpo che balla: ginocchia, fianchi, busto e testa, pesati da dance.weight; saltelli e giravolte per le mosse
 *  che li hanno. */
function applyDance(f) {
  const w = dance.weight;
  const hips = bone('hips');
  if (!hips) return;
  const b = dance.beat;
  const body = DANCE_MOVES[dance.move]?.body || {};
  const dip = 0.5 + 0.5 * Math.cos(2 * Math.PI * b);   // giù sul battere
  const side = Math.sin(Math.PI * b) * (body.hips || 1); // un fianco per battuta
  const knee = 0.25 * dip * w;
  // Saltello: in aria a metà battuta, giù (ginocchia piegate) sul battere.
  const air = body.hop ? Math.max(0, Math.sin(Math.PI * (b - Math.floor(b)))) * w : 0;
  hips.position.y = legs.hipsY - legs.len * (1 - Math.cos(knee)) + (body.hop || 0) * air;
  // Giravolta: nelle battute 3 e 4 di ogni gruppo da 4 fa un giro intero, partendo e fermandosi piano.
  let spin = 0;
  if (body.spin) {
    const p = (((b - dance.moveStart) % 4) + 4) % 4 / 4;
    const k = Math.min(1, Math.max(0, (p - 0.5) * 2));
    spin = 2 * Math.PI * k * k * (3 - 2 * k);
  }
  hips.rotation.set(0, side * 0.12 * w + spin * (w > 0.5 ? 1 : 0), side * 0.07 * w * f);
  for (const s of ['left', 'right']) {
    const up = bone(s + 'UpperLeg'), low = bone(s + 'LowerLeg'), foot = bone(s + 'Foot');
    if (up) up.rotation.set(-knee * f, 0, -side * 0.07 * w * f);
    if (low) low.rotation.x = 2 * knee * f;
    if (foot) foot.rotation.x = (-knee + 0.35 * air) * f;  // in aria le punte vanno giù
  }
  if (dance.kpop > 0) kpop.lower(f);
}

const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
const SEGMENTS = [['Proximal', 0.8], ['Intermediate', 1], ['Distal', 0.7]];

const X_AXIS = new THREE.Vector3(1, 0, 0), rollQ = new THREE.Quaternion();
function applyArm(side, p, f, t) {
  if (accessories?.has('muffole')) p = { ...p, curl: Math.max(p.curl, 1.45), point: 0 };   // con le muffole: pugno chiuso
  const L = side === 'L', m = L ? 1 : -1;      // m: specchia il lato destro
  const upper = bone(L ? 'leftUpperArm' : 'rightUpperArm');
  const lower = bone(L ? 'leftLowerArm' : 'rightLowerArm');
  const sway = Math.sin(t * 1.1 + (L ? 0 : 1.3)) * 0.03;
  // Il colpo d'accento piega un po' di più il gomito che sta gesticolando.
  const active = p.bend > 0.6 ? beat.hand * 0.12 : 0;
  if (upper) {
    upper.rotation.set(-p.lift * f, -p.twist * m, m * (-1.2 + p.open + sway) * f);
    if (Math.abs(p.roll) > 1e-3) upper.quaternion.multiply(rollQ.setFromAxisAngle(X_AXIS, -p.roll * f));
  }
  if (lower) lower.rotation.set(0, -m * (p.bend + active), 0);
  const hand = bone(L ? 'leftHand' : 'rightHand');
  if (hand) hand.rotation.set(m * p.hroll * f, 0, -m * p.wrist * f);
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
  const t = clock.elapsedTime;

  if (vrm) {
    // Braccia: lungo i fianchi a riposo (i modelli partono in T-pose), gesti mentre parla.
    const f = axisFlip;
    updateDance(dt, t);
    document.body.classList.toggle('ballando', dance.weight > 0.3);  // il fumetto coprirebbe le mani alzate
    updateNap(dt);
    activity.update(dt, state, nap.waking < 0 && !nap.asleep, mo);
    updateSit(dt);
    updateGesture(dt);
    mo.retarget?.reset();
    applyDance(f);
    applySit(f);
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
      (Math.sin(t * 0.7) * 0.02 - dside * 0.1 * dw + dance.tilt * 0.55 * dw) * f);
    if (chest) { chest.rotation.x = Math.sin(breath + 0.5) * 0.02 * f; chest.rotation.z = dance.tilt * 0.45 * dw * f; }
    if (dance.kpop > 0) kpop.torso(spine, chest, f);
    const sw = sit.weight;
    if (spine && sw) spine.rotation.x += (0.18 - 0.08 * Math.sin(sit.sigh * Math.PI)) * sw * f;
    if (chest && sw) chest.rotation.x += 0.1 * sw * f;
    if (nap.kick >= 0) {   // calcio all'indietro col tallone destro, piegandosi un po' in avanti
      const k = nap.kick;
      const back = keyframes(k, [[0, 0], [0.3, 0.3], [KICK_HIT, 0.95], [0.6, 0.85], [KICK, 0]]);
      const knee = keyframes(k, [[0, 0], [0.3, 1.5], [KICK_HIT, 0.2], [0.6, 0.3], [KICK, 0]]);
      const up = bone('rightUpperLeg'), low = bone('rightLowerLeg');
      if (up) up.rotation.x += back * f;
      if (low) low.rotation.x += knee * f;
      if (spine) spine.rotation.x += back * 0.3 * f;
    }

    // Testa: inclinata quando ascolta, "pensierosa" quando pensa, annuisce quando parla.
    let tiltZ = 0, tiltX = 0;
    if (state === 'listening') { tiltZ = 0.12; tiltX = 0.05; }
    else if (state === 'thinking') { tiltZ = -0.16 + Math.sin(t * 0.9) * 0.03; tiltX = -0.12; }
    else if (state === 'speaking') { tiltX = beat.nod * 0.06 + Math.sin(t * 1.7) * 0.02; tiltZ = gesture.lean * -0.04; }
    tiltX += (0.5 + 0.5 * Math.cos(2 * Math.PI * dance.beat)) * 0.1 * dw;   // la testa va a tempo
    if (state === 'idle') tiltX += 0.06 * tired;                               // stanca: testa un po' giù
    tiltX += (0.12 + 0.1 * sit.sigh) * sw;                                     // annoiata: testa giù
    tiltZ += (0.14 + Math.sin(t * 0.23) * 0.06) * sw;                         // e piegata di lato
    tiltZ += dside * 0.1 * dw;
    if (head) {
      head.rotation.z = THREE.MathUtils.lerp(head.rotation.z, tiltZ * f, 0.08);
      head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, tiltX * f, 0.08);
    }
    if (dance.kpop > 0) kpop.head(head, f);
    else if (head) { head.rotation.y = 0; }
    if (neck) neck.rotation.y = Math.sin(t * 0.4) * 0.05;

    // Sguardo: in alto di lato quando pensa, altrimenti segue il cursore del mouse.
    if (nap.waking >= 0 && nap.eyes < 0.9) {
      // Appena sveglia guarda chi c'è davanti allo schermo.
      const head3 = bone('head').getWorldPosition(new THREE.Vector3());
      lookTarget.position.lerp(new THREE.Vector3(head3.x, head3.y, camera.position.z), 0.04);
    } else if (sw > 0.3 && state === 'idle') {
      // Annoiata: guarda per terra, lo sguardo vaga piano.
      const head3 = bone('head').getWorldPosition(new THREE.Vector3());
      const goal = new THREE.Vector3(head3.x + Math.sin(t * 0.31) * 0.9, head3.y - 0.7, camera.position.z);
      lookTarget.position.lerp(goal, 0.02);
    } else if (activity.isWriting()) {
      lookTarget.position.lerp(activity.boardPos(), 0.08);  // guarda quello che scrive
    } else if (state === 'thinking' || activity.kind() === 'search') {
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
      const bw = sit.on ? sw : 0;  // seduta perché annoiata (non perché dorme)
      if (bw > 0 && emotion.weight < 0.5) {  // annoiata: niente sorriso, un filo di tristezza, palpebre basse
        em.setValue('happy', (em.getValue('happy') || 0) * (1 - bw));
        em.setValue('sad', Math.max(em.getValue('sad') || 0, 0.3 * bw));
        em.setValue('relaxed', Math.max(em.getValue('relaxed') || 0, (0.45 + 0.3 * sit.sigh) * bw));
      }
      if (nap.eyes > 0) {  // dorme o si sta svegliando: palpebre giù, viso sereno
        em.setValue('blink', Math.max(em.getValue('blink') || 0, nap.eyes));
        em.setValue('happy', (em.getValue('happy') || 0) * (1 - nap.eyes));
        em.setValue('relaxed', Math.max(em.getValue('relaxed') || 0, 0.4 * nap.eyes));
      }
      if (em.getExpression?.('blinkRight')) em.setValue('blinkRight', dance.kpop > 0 ? kpop.wink() : 0);
      if (dw > 0 && emotion.weight < 0.5) em.setValue('happy', Math.max(em.getValue('happy') || 0, 0.55 * dw));  // si diverte
      // "Mmh...": bocca un po' a cuore mentre pensa.
      thinkMouth = THREE.MathUtils.lerp(thinkMouth, state === 'thinking' ? 0.22 : (0.15 + 0.25 * sit.sigh) * (sit.on ? sw : 0), 0.06);  // broncio
      // Lip-sync: apertura dalla voce, con un po' di varietà di vocali.
      const vowel = Math.sin(t * 9) > 0.3 ? 'oh' : 'aa';
      em.setValue('aa', vowel === 'aa' ? mouthLevel : mouthLevel * 0.3);
      em.setValue('oh', vowel === 'oh' ? mouthLevel * 0.8 : 0);
      em.setValue('ou', thinkMouth);
      // Karaoke: la bocca segue le sillabe della riga in corso.
      const sung = singOn ? kiosk.karaoke.mouth() : null;
      singMouth = THREE.MathUtils.lerp(singMouth, sung ? sung.open : 0, 0.45);
      const shape = { a: 'aa', e: 'ee', i: 'ih', o: 'oh', u: 'ou' };
      for (const [v, name] of Object.entries(shape)) {
        singShape[v] = THREE.MathUtils.lerp(singShape[v], sung?.vowel === v ? 1 : 0, 0.35);
        const amount = singShape[v] * singMouth * 0.85;
        if (singOn || singShape[v] > 0.02) em.setValue(name, Math.max(name === 'ee' || name === 'ih' ? 0 : em.getValue(name) || 0, amount));
      }
      if (nap.yawn > 0) {  // sbadiglio
        em.setValue('aa', Math.max(em.getValue('aa') || 0, 0.9 * nap.yawn));
        em.setValue('oh', Math.max(em.getValue('oh') || 0, 0.3 * nap.yawn));
      }
    }
    applyMocap();
    placeZzz();
    // Inquadratura: scende con lei quando si siede o è distesa per terra.
    let camY = frame.centerY + (frame.sitCenterY - frame.centerY) * Math.min(1, sw * 1.15), camZ = frame.dist;
    if (dance.kpop > 0 && !nap.wide) {   // figura intera, con lo spazio per le braccia alzate
      const h = 2.25;
      camY += (0.92 - camY) * dance.kpop;
      camZ += (h / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) - camZ) * dance.kpop;
    }
    if (nap.wide > 0) {
      // Risveglio: inquadratura larga, prima sul letto e poi su tutta lei in piedi (per il calcio).
      const view = (cy, h) => [cy, h / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))];
      const [bedY, bedZ] = view(0.42, 1.45), [fullY, fullZ] = view(0.84, 2.05);
      const wy = bedY + (fullY - bedY) * nap.stand, wz = bedZ + (fullZ - bedZ) * nap.stand;
      camY += (wy - camY) * nap.wide;
      camZ += (wz - camZ) * nap.wide;
    }
    if (frame.shown !== camY + camZ * 1000) {
      camera.position.y = camY;
      camera.position.z = camZ;
      camera.lookAt(0, camY, 0);
      frame.shown = camY + camZ * 1000;
    }
    wake?.update(dt);
    if (accessories && (wardrobeAt -= dt) <= 0) {
      wardrobeAt = 3;
      updateCostume();
      accessories.set(outfit(nap.waking < 0 && !nap.asleep && nap.tobed < 0));
    }
    accessories?.update(dt);
    sky?.update(dt, umbrellaOn && Math.abs(gesture.cur.R.bend - UMBRELLA.bend) < 0.35);   // apre l'ombrello con la mano in posizione
    animateExtras(vrm, t);
    vrm.update(dt);
  }
  renderer.render(scene, camera);
}
animate();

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

// Chiosco: il fumetto sta in basso, sopra il microfono (style.css), così non copre mai la faccia né orologio e
// meteo; qui si tolgono solo eventuali posizioni scritte sull'elemento.
function layoutBubble() {
  if (!cfg.kiosk) return;
  const bubble = $('bubble');
  bubble.style.left = bubble.style.right = bubble.style.top = '';
}
if (cfg.kiosk) {
  window.addEventListener('resize', layoutBubble);
  new MutationObserver(layoutBubble).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

let errorShown = false;   // nel fumetto c'è un avviso, non le sue parole
function hideError() {
  if (errorShown) $('bubble').classList.add('hidden');
  errorShown = false;
}

function showBubble(userText, html, sticky = false) {
  errorShown = false;
  layoutBubble();
  $('user-line').textContent = userText || '';
  $('bubble-text').innerHTML = html;
  $('bubble').classList.remove('hidden');
  clearTimeout(hideTimer);
  if (!sticky) scheduleHide();
}

function appendBubbleText(text) {
  if (newTurn || errorShown) { $('bubble-text').textContent = ''; newTurn = errorShown = false; layoutBubble(); }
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
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function connect() {
  ws = new WebSocket(cfg.wsUrl);
  ws.onopen = () => { send({ type: 'hello' }); sendParts(); };
  ws.onclose = () => {
    setState('offline');
    setTimeout(connect, 2000);
  };
  ws.onmessage = (ev) => handleMessage(JSON.parse(ev.data));
}

// Parti dell'avatar che si possono ricolorare a voce (il backend le passa allo strumento change_look).
function sendParts() {
  if (!vrm) return;
  send({ type: 'avatar_parts', parts: findParts(vrm).map((p) => ({ id: p.id, label: p.label })) });
}

// Cambio d'aspetto chiesto a voce: si parte dal look attuale, si applica subito e si salva come con l'editor.
// msg = { undo, reset, colors: { parte: "#rrggbb" | "" }, ears, tail, horns, extraColor, head, smile } (campi facoltativi)
const lookHistory = []; // look precedenti, per «torna com'eri prima» (solo finché l'app resta aperta)

function changeLook(msg) {
  if (!vrm) return;
  if (msg.undo && !lookHistory.length) return;
  const prev = normalizeLook(look);
  const next = msg.undo ? lookHistory.pop() : msg.reset ? normalizeLook(null) : normalizeLook(look);
  if (!msg.undo) lookHistory.push(prev) > 20 && lookHistory.shift();
  for (const [part, hex] of Object.entries(msg.colors || {})) {
    if (hex) next.colors[part] = hex;
    else delete next.colors[part];
  }
  for (const k of ['ears', 'tail', 'horns', 'extraColor', 'head', 'smile']) if (k in msg) next[k] = msg[k];
  look = normalizeLook(next);
  applyLookLive(vrm, dressed(look));
  cfg.look = look;
  frameCamera(); // con le orecchie o la testa più grande cambia l'inquadratura
  window.sofia.saveLook?.(look);
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'panel':
      kiosk?.panel(msg);
      break;
    case 'now_playing':
      kiosk?.nowPlaying(msg);
      break;
    case 'karaoke':
      kiosk?.karaoke.show(msg);
      break;
    case 'karaoke_reazione':
      kiosk?.karaoke.react(msg);
      emotion.name = { bene: 'happy', cosi: 'happy', male: 'surprised' }[msg.mood];
      emotion.until = performance.now() + 3000;
      if (msg.mood === 'bene') requestDance('saltelli');
      break;
    case 'karaoke_time':
      kiosk?.karaoke.time(msg);
      break;
    case 'background':
      kiosk?.setBackground(String(msg.name || ''));
      break;
    case 'costume':
      chooseCostume(String(msg.name || ''));
      break;
    case 'look':
      changeLook(msg);
      break;
    case 'sistema':
      kiosk?.systemUpdates(msg);
      break;
    case 'meteo_luogo':
      kiosk?.setWeatherPlace(msg);
      break;
    case 'clock':
      kiosk?.setClockStyle(String(msg.style || ''));
      break;
    case 'mic':
      window.sofia.micState?.(!!msg.enabled);
      kiosk?.micState(!!msg.enabled);
      break;
    case 'state':
      setState(msg.state);
      if (msg.state !== 'offline') { nap.ready = true; kiosk?.boot.backend(1); }
      break;
    case 'loading':
      kiosk?.boot.backend(msg.progress, msg.text);
      break;
    case 'music':
      syncDance(msg);
      break;
    case 'dance':
      requestDance(String(msg.move || ''));
      break;
    case 'bored':
      sit.on = !!msg.on;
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
    case 'tool':
      if (newTurn) showBubble($('user-line').textContent, `<i>${toolLabel(msg.name)}…</i>`, true);
      break;
    case 'activity':
      if (cfg.kiosk) activity.set(msg.name, msg.text || ''); // sul PC la finestra è piccola: niente lavagna
      break;
    case 'document':
      activity.end();
      kiosk?.document(msg);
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
      errorShown = true;
      // Se ne va da solo, tranne quelli che valgono finché il problema c'è (error_clear) e quelli all'avvio.
      if (!msg.sticky && nap.ready) hideTimer = setTimeout(hideError, 20000);
      if (!nap.ready) kiosk?.boot.error('Qualcosa non va: guarda il messaggio qui sopra.');
      break;
    case 'error_clear':
      hideError();
      break;
    case 'workspace':
      $('folder').textContent = msg.name ? `${msg.is_file ? '📄' : '📁'} ${msg.name}` : '';
      $('folder').title = msg.path || '';
      break;
    case 'stop_audio':  // «Sofia, stop» detto a voce
      stopAudio();
      break;
    case 'render_pdf':
      window.sofia.htmlToPdf(msg.html)
        .then((pdf) => send({ type: 'pdf_result', id: msg.id, ok: true, pdf: bytesToBase64(pdf) }))
        .catch((err) => send({ type: 'pdf_result', id: msg.id, ok: false, error: String(err.message || err) }));
      break;
  }
}
// Chiosco (mini PC con schermo touch): pannelli accanto a lei e brano in corso.
const kiosk = cfg.kiosk ? initKiosk({ send, fit: fitScene, onWeather: (w) => sky?.setWeather(w) }) : null;
function applyKioskPrefs(p) {
  if (!p) return;
  kioskPrefs = p;
  sky?.setEnabled(p.meteo !== 'scheda');
  kiosk?.showWeatherTile(p.meteo !== 'grafico');
}
if (kiosk) {
  window.sofia.kioskPrefs?.().then(applyKioskPrefs).catch(() => {});
  window.sofia.onKioskPrefs?.(applyKioskPrefs);
}
connect();

$('btn-yes').onclick = () => { send({ type: 'confirm_reply', id: confirmId, ok: true }); $('confirm').classList.add('hidden'); };
$('btn-no').onclick = () => { send({ type: 'confirm_reply', id: confirmId, ok: false }); $('confirm').classList.add('hidden'); };

// ------------------------------------------------------------------ interazione

// Clic = parla / interrompi; trascina = sposta la finestra; doppio clic = scrivi; tasto destro = menu.
let drag = null;
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  if (kiosk) { // a tutto schermo non si trascina: un tocco è un tocco
    // Col dito non c'è il tasto destro: toccare lei la fa ascoltare, toccare lo sfondo apre il menu.
    if (touchesAvatar(e)) onAvatarClick();
    else { clearTimeout(clickTimer); kiosk.openMenu(); }
    return;
  }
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
    if (kiosk?.micOff() && state === 'idle') { kiosk.flashMic(); return; } // non ascolta: lo ricorda il pulsante
    if (state === 'speaking' || state === 'thinking') { stopAudio(); send({ type: 'stop' }); }
    else if (state === 'idle') send({ type: 'wake' });
  }, 250);
}
canvas.addEventListener('dblclick', (e) => {
  if (kiosk && !touchesAvatar(e)) return; // doppio tocco sullo sfondo: il menu è già aperto
  clearTimeout(clickTimer);
  openTextInput();
});

// C'è sofIA sotto il dito? Guarda la trasparenza della scena in un quadratino attorno al tocco
// (un dito è meno preciso del mouse: toccarle i capelli o il bordo del vestito conta).
function touchesAvatar(e) {
  const r = canvas.getBoundingClientRect();
  const sx = canvas.width / r.width, sy = canvas.height / r.height;
  const half = Math.round(12 * sx);
  const cx = Math.floor((e.clientX - r.left) * sx), cy = Math.floor((r.bottom - e.clientY) * sy);
  const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - half);
  const w = Math.min(canvas.width, cx + half) - x0, h = Math.min(canvas.height, cy + half) - y0;
  if (w <= 0 || h <= 0) return false;
  const gl = renderer.getContext();
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  for (let i = 3; i < px.length; i += 4) if (px[i] >= 20) return true;
  return false;
}
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (kiosk) kiosk.openMenu(); else window.sofia.contextMenu();
});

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
// Chiosco: niente Esc, si chiude con ⌄ della tastiera a schermo o toccando altrove (il campo perde il fuoco;
// i tasti della tastiera a schermo non glielo tolgono).
if (cfg.kiosk) {
  $('text-input').placeholder = 'Scrivimi qualcosa…';
  $('text-input').addEventListener('blur', () => {
    setTimeout(() => { if (document.activeElement !== $('text-input')) $('text-form').classList.add('hidden'); }, 0);
  });
}

window.sofia.onTray((action) => {
  if (action === 'calendario') { kiosk?.waitCalendar(); send({ type: 'calendario' }); return; } // il backend risponde aprendo il pannello
  if (action === 'wake') send({ type: 'wake' });
  else if (action === 'text') openTextInput();
  else if (action === 'stop') { stopAudio(); send({ type: 'stop' }); }
  else if (action === 'mic-on') send({ type: 'mic', enabled: true });
  else if (action === 'mic-off') send({ type: 'mic', enabled: false });
  else if (action.startsWith('sfondo:')) kiosk?.setBackground(action.slice(7));
  else if (action.startsWith('orologio:')) kiosk?.setClockStyle(action.slice(9));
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
if (cfg.platform !== 'linux') {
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
