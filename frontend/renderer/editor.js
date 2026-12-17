// Editor dell'avatar: anteprima 3D del modello attuale e controlli per colori, testa e sorriso.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { EARS, HORNS, TAILS, animateExtras, applyLook, findParts, headTop, normalizeLook } from './look.js';

const $ = (id) => document.getElementById(id);

// Colori rapidi per parte (gli altri si scelgono col selettore).
const SWATCHES = {
  hair: ['#1d1a22', '#4a2f22', '#8a5a33', '#e6c27a', '#f2f0ea', '#b9bcc6', '#c0392b', '#f19cbb', '#6c5ce7', '#2e86de'],
  brow: ['#1d1a22', '#4a2f22', '#8a5a33', '#e6c27a', '#b9bcc6'],
  eyes: ['#5b3a1e', '#2e86de', '#27ae60', '#8e44ad', '#c0392b', '#f1c40f', '#7f8c8d'],
  skin: ['#ffe6d8', '#f6d2bd', '#e7b896', '#c68e6a', '#8d5a3b', '#5c3a26'],
};
const CLOTH = ['#1d1a22', '#f4f4f4', '#2c3e50', '#2e86de', '#c0392b', '#27ae60', '#f19cbb', '#8e44ad', '#e67e22', '#7f8c8d'];

let vrm = null;
let parts = [];
let look = normalizeLook(null);
let saved = null;     // look salvato (per "Annulla" e per sapere se ci sono modifiche)
let smileTest = 0;    // sorriso di prova (pulsante)
let view = 'body';

// ------------------------------------------------------------------ scena

const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 20);
const light = new THREE.DirectionalLight(0xffffff, Math.PI * 0.9);
light.position.set(0.5, 1.5, 2).normalize();
scene.add(light, new THREE.AmbientLight(0xffffff, 0.6));
const pivot = new THREE.Group();
scene.add(pivot);
const clock = new THREE.Clock();

function resize() {
  const r = canvas.parentElement.getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix();
  frame();
}
window.addEventListener('resize', resize);

function frame() {
  if (!vrm) return;
  const headY = vrm.humanoid.getNormalizedBoneNode('head').getWorldPosition(new THREE.Vector3()).y;
  const top = headTop(vrm, look) + 0.02;
  const bottom = view === 'face' ? headY - 0.12 : 0;
  const h = (top - bottom) * 1.12;
  const dist = h / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.min(1, camera.aspect * 1.6);
  const cy = (top + bottom) / 2;
  camera.position.set(0, cy, dist);
  camera.lookAt(0, cy, 0);
  $('btn-face').classList.toggle('on', view === 'face');
  $('btn-body').classList.toggle('on', view === 'body');
}

// Rotazione trascinando.
let drag = null;
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, r: pivot.rotation.y }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => { if (drag) pivot.rotation.y = drag.r + (e.clientX - drag.x) * 0.01; });
canvas.addEventListener('pointerup', () => { drag = null; });

function restPose() {
  // Braccia lungo i fianchi (i modelli arrivano in T-pose).
  const flip = vrm.meta?.metaVersion === '0' ? -1 : 1;
  const set = (name, z) => { const b = vrm.humanoid.getNormalizedBoneNode(name); if (b) b.rotation.z = z * flip; };
  set('leftUpperArm', -1.2);
  set('rightUpperArm', 1.2);
  set('leftLowerArm', -0.1);
  set('rightLowerArm', 0.1);
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  if (vrm) {
    const em = vrm.expressionManager;
    if (em) em.setValue('happy', Math.max(look.smile, smileTest));
    const t = clock.elapsedTime;
    const spine = vrm.humanoid.getNormalizedBoneNode('spine');
    if (spine) spine.rotation.x = Math.sin(t * 1.6) * 0.01;
    animateExtras(vrm, t);
    vrm.update(dt);
  }
  renderer.render(scene, camera);
}

async function loadModel(info) {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(await window.editor.readModel(), '');
  vrm = gltf.userData.vrm;
  if (!vrm) throw new Error('Il file non contiene un modello VRM');
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((o) => (o.frustumCulled = false));
  pivot.add(vrm.scene);
  restPose();
  vrm.update(0);
  parts = findParts(vrm);
  saved = normalizeLook(info.look);
  look = applyLook(vrm, saved, parts);
  $('model-name').textContent = info.name;
  buildPanel();
  resize();
}

// ------------------------------------------------------------------ pannello

let pending = null;
function update(immediate = false) {
  // La ricolorazione costa qualche decina di ms: mentre si trascina il selettore si aggiorna al massimo ogni 120 ms.
  clearTimeout(pending);
  const run = () => { look = applyLook(vrm, look, parts); refreshPanel(); frame(); };
  if (immediate) run(); else pending = setTimeout(run, 120);
}

function buildPanel() {
  const box = $('parts');
  box.replaceChildren();
  if (!parts.length) {
    box.textContent = 'Questo modello non ha parti con texture da ricolorare.';
  }
  for (const p of parts) {
    const row = document.createElement('div');
    row.className = 'part';
    row.dataset.id = p.id;
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: p.label });
    const changed = Object.assign(document.createElement('span'), { className: 'changed' });
    const sw = document.createElement('span');
    sw.className = 'swatches';
    for (const c of SWATCHES[p.id] || CLOTH) {
      const dot = document.createElement('span');
      dot.style.background = c;
      dot.title = c;
      dot.addEventListener('click', () => { look.colors[p.id] = c; update(true); });
      sw.append(dot);
    }
    const input = Object.assign(document.createElement('input'), { type: 'color', title: 'Scegli un colore' });
    input.addEventListener('input', () => { look.colors[p.id] = input.value; update(); });
    const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: '↺', title: 'Colore originale' });
    reset.addEventListener('click', () => { delete look.colors[p.id]; update(true); });
    name.append(' ', changed);
    row.append(name, sw, input, reset);
    box.append(row);
  }
  for (const [id, options] of [['ears', EARS], ['tail', TAILS], ['horns', HORNS]]) {
    const sel = $(id);
    sel.replaceChildren(...Object.entries(options).map(([v, label]) => Object.assign(document.createElement('option'), { value: v, textContent: label })));
    sel.addEventListener('change', () => { look[id] = sel.value; update(true); });
  }
  $('extra-color').addEventListener('input', () => { look.extraColor = $('extra-color').value; update(); });
  // Testa e sorriso non toccano i colori: niente ricolorazione (lenta sui tablet) a ogni passo del cursore.
  // Il sorriso lo applica animate() a ogni fotogramma; la testa basta scalarla (orecchie e corna sono attaccate a lei).
  $('smile').addEventListener('input', () => { look.smile = Number($('smile').value); refreshPanel(); });
  $('head').addEventListener('input', () => {
    look.head = Number($('head').value);
    vrm?.humanoid.getRawBoneNode('head')?.scale.setScalar(look.head);
    refreshPanel();
  });
  $('head').addEventListener('change', () => frame());
  refreshPanel();
}

function refreshPanel() {
  for (const p of parts) {
    const row = document.querySelector(`.part[data-id="${CSS.escape(p.id)}"]`);
    const input = row.querySelector('input');
    const cur = look.colors[p.id];
    if (document.activeElement !== input) input.value = cur || p.base;
    row.querySelector('.changed').textContent = cur ? '● modificato' : '';
  }
  for (const id of ['ears', 'tail', 'horns']) $(id).value = look[id];
  $('extra-color').value = look.extraColor;
  $('head').value = look.head;
  $('smile').value = look.smile;
  $('head-out').textContent = `${Math.round(look.head * 100)}%`;
  $('smile-out').textContent = `${Math.round((look.smile / 0.5) * 100)}%`;
}

const same = (a, b) => JSON.stringify(normalizeLook(a)) === JSON.stringify(normalizeLook(b));

$('btn-face').addEventListener('click', () => { view = 'face'; frame(); });
$('btn-body').addEventListener('click', () => { view = 'body'; frame(); });
$('btn-smile').addEventListener('pointerdown', () => { smileTest = 1; });
for (const ev of ['pointerup', 'pointerleave']) $('btn-smile').addEventListener(ev, () => { smileTest = 0; });
$('btn-reset').addEventListener('click', () => { look = normalizeLook(null); update(true); });
$('btn-cancel').addEventListener('click', () => {
  if (!same(look, saved) && !confirm('Uscire senza salvare le modifiche?')) return;
  window.close();
});
$('btn-save').addEventListener('click', async () => {
  $('btn-save').disabled = true;
  try {
    await window.editor.save(normalizeLook(look));
    saved = normalizeLook(look);
    window.close();
  } catch (e) {
    alert(`Non riesco a salvare: ${e.message}`);
    $('btn-save').disabled = false;
  }
});

// ------------------------------------------------------------------ avvio

animate();
try {
  const info = await window.editor.info();
  if (!info.model) {
    $('model-name').textContent = 'Nessun modello: scegline uno da Impostazioni… o trascina un .vrm sull\'avatar.';
  } else {
    await loadModel(info);
  }
} catch (e) {
  $('model-name').textContent = `Non riesco a caricare il modello: ${e.message}`;
}
