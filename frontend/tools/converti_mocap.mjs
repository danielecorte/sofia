// Converte un movimento in BVH (motion capture del CMU, scheletro «Hips/LowerBack/LeftUpLeg…») in un modulo
// JavaScript per l'avatar (renderer/mocap/NOME.js), indipendente dal modello: per ogni osso la rotazione nel
// mondo rispetto alla posa di riposo del BVH e la direzione dell'osso a riposo; per il bacino la posizione,
// divisa per l'altezza del bacino in piedi. L'adattamento al modello VRM lo fa renderer/mocap.js al caricamento.
//
//   node tools/converti_mocap.mjs FILE.bvh NOME [--da S] [--a S] [--fps 30] [--allinea fine|inizio]
//
// --allinea: quale fotogramma va messo al centro, rivolto verso lo schermo (fine: in piedi alla fine del movimento).
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const [file, name] = args;
if (!file || !name) { console.error('uso: node tools/converti_mocap.mjs FILE.bvh NOME [--da S] [--a S] [--fps 30] [--allinea fine|inizio]'); process.exit(1); }

const { skeleton, clip } = new BVHLoader().parse(readFileSync(file, 'utf8'));
const bones = Object.fromEntries(skeleton.bones.map((b) => [b.name, b]));
const root = skeleton.bones[0];
const tracks = clip.tracks.map((t) => {
  const [bone, prop] = t.name.split('.');
  return { bone: bones[bone], prop, interp: t.createInterpolant() };
});

// Osso del VRM <- articolazione del BVH che lo ruota, e articolazione figlia (per la direzione a riposo).
const MAP = [
  ['hips', 'Hips', null], ['spine', 'LowerBack', 'Spine'], ['chest', 'Spine', 'Spine1'], ['upperChest', 'Spine1', 'Neck'],
  ['neck', 'Neck', 'Head'], ['head', 'Head', null],
  ['leftShoulder', 'LeftShoulder', 'LeftArm'], ['leftUpperArm', 'LeftArm', 'LeftForeArm'],
  ['leftLowerArm', 'LeftForeArm', 'LeftHand'], ['leftHand', 'LeftHand', 'LeftFingerBase'],
  ['rightShoulder', 'RightShoulder', 'RightArm'], ['rightUpperArm', 'RightArm', 'RightForeArm'],
  ['rightLowerArm', 'RightForeArm', 'RightHand'], ['rightHand', 'RightHand', 'RightFingerBase'],
  ['leftUpperLeg', 'LeftUpLeg', 'LeftLeg'], ['leftLowerLeg', 'LeftLeg', 'LeftFoot'], ['leftFoot', 'LeftFoot', 'LeftToeBase'],
  ['rightUpperLeg', 'RightUpLeg', 'RightLeg'], ['rightLowerLeg', 'RightLeg', 'RightFoot'], ['rightFoot', 'RightFoot', 'RightToeBase'],
];

// Direzione a riposo nel mondo: le rotazioni a riposo del BVH sono nulle, quindi è la somma degli offset.
const restDir = (joint, child) => {
  if (!child) return null;
  const v = new THREE.Vector3();
  for (let b = bones[child]; b && b !== bones[joint]; b = b.parent) v.add(b.position);
  return v.lengthSq() > 1e-12 ? v.normalize() : null; // osso lungo zero (capita in alcuni BVH): nessuna direzione
};
const rest = MAP.map(([, j, c]) => restDir(j, c));

function poseAt(t) {
  for (const tr of tracks) {
    const v = tr.interp.evaluate(t);
    if (tr.prop === 'position') tr.bone.position.fromArray(v);
    else tr.bone.quaternion.fromArray(v);
  }
  root.updateMatrixWorld(true);
}

const dur = clip.duration;
// Il primo fotogramma dei BVH del CMU è una posa a T di riferimento, non fa parte del movimento: si salta.
const from = Math.max(Number(opt('da', 0)), 2 / 120), to = Math.min(dur, Number(opt('a', dur)));
const fps = Number(opt('fps', 30));
const align = opt('allinea', 'fine');

// Allineamento: il fotogramma di riferimento in mezzo (x, z = 0) e rivolto verso +Z (verso chi guarda).
poseAt(align === 'fine' ? to : from);
const ref = root.getWorldPosition(new THREE.Vector3());
const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(fwd.x, fwd.z));
// Scala: l'altezza del bacino a riposo (gambe dritte), cioè la somma degli offset dal bacino alla punta del piede.
// L'app la moltiplica per la stessa misura del modello: le proporzioni restano giuste.
let standY = 0;
for (let b = bones.LeftToeBase; b && b !== root; b = b.parent) standY -= b.position.y;

const r4 = (x) => Math.round(x * 10000) / 10000;
const frames = [];
const q = new THREE.Quaternion(), p = new THREE.Vector3();
for (let t = from; t <= to + 1e-6; t += 1 / fps) {
  poseAt(t);
  root.getWorldPosition(p).sub(new THREE.Vector3(ref.x, 0, ref.z)).applyQuaternion(yaw).divideScalar(standY);
  const f = [r4(p.x), r4(p.y), r4(p.z)];
  for (const [, j] of MAP) {
    bones[j].getWorldQuaternion(q).premultiply(yaw);
    f.push(r4(q.x), r4(q.y), r4(q.z), r4(q.w));
  }
  frames.push(f);
}

const out = {
  fonte: `CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu), ${file.split('/').pop()}`,
  fps,
  bones: MAP.map(([vrm]) => vrm),
  rest: rest.map((v) => (v ? [r4(v.x), r4(v.y), r4(v.z)] : null)),
  frames,
};
const header = `// Movimento «${name}», generato da tools/converti_mocap.mjs: non modificare a mano.\n`
  + '// The data used in this project was obtained from mocap.cs.cmu.edu.\n'
  + '// The database was created with funding from NSF EIA-0196217.\n';
writeFileSync(`renderer/mocap/${name}.js`, `${header}export default ${JSON.stringify(out)};\n`);
console.log(`renderer/mocap/${name}.js: ${frames.length} fotogrammi, ${(to - from).toFixed(1)} s, bacino a riposo ${standY.toFixed(2)}`);
