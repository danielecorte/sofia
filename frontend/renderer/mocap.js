// Movimenti registrati (motion capture del CMU, convertiti da tools/converti_mocap.mjs) applicati al modello VRM.
// Ogni movimento dà, per ogni osso, la rotazione nel mondo rispetto alla posa di riposo del BVH e la direzione
// dell'osso a riposo. Qui, una volta per modello, si calcola la correzione tra la posa di riposo del BVH e quella
// del VRM (osso per osso: la rotazione che porta la direzione del VRM su quella del BVH); poi a ogni fotogramma:
//   rotazione nel mondo = movimento × correzione × riposo del VRM,  locale = (mondo del genitore)⁻¹ × mondo.
// Funziona con qualsiasi modello VRM (0.x o 1.0): tutto è calcolato nel mondo, dove il modello guarda verso +Z.
import * as THREE from 'three';

// Osso -> osso figlio, per la direzione a riposo nel VRM (il primo che il modello ha).
const CHILD = {
  spine: ['chest', 'upperChest', 'neck'], chest: ['upperChest', 'neck'], upperChest: ['neck'], neck: ['head'],
  leftShoulder: ['leftUpperArm'], leftUpperArm: ['leftLowerArm'], leftLowerArm: ['leftHand'], leftHand: ['leftMiddleProximal'],
  rightShoulder: ['rightUpperArm'], rightUpperArm: ['rightLowerArm'], rightLowerArm: ['rightHand'], rightHand: ['rightMiddleProximal'],
  leftUpperLeg: ['leftLowerLeg'], leftLowerLeg: ['leftFoot'], leftFoot: ['leftToes'],
  rightUpperLeg: ['rightLowerLeg'], rightLowerLeg: ['rightFoot'], rightFoot: ['rightToes'],
};

// Ossa che i movimenti toccano ma l'animazione fatta a mano rimette a posto solo in parte (per esempio solo la
// rotazione attorno a un asse): reset() le azzera a ogni fotogramma, prima dei gesti, così finito un movimento
// non resta niente di storto.
const RESET_BONES = ['chest', 'upperChest', 'neck', 'leftShoulder', 'rightShoulder', 'leftLowerLeg', 'rightLowerLeg',
  'leftFoot', 'rightFoot'];

const UP = new THREE.Vector3(0, 1, 0);

export function createRetarget(vrm) {
  const node = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  const pos = (n) => node(n)?.getWorldPosition(new THREE.Vector3());
  const hips = node('hips');
  const hipsHeight = hips.getWorldPosition(new THREE.Vector3()).y;
  const hipsRest = hips.position.clone();
  const restWorld = new Map();   // osso -> rotazione nel mondo a riposo (le locali del VRM normalizzato sono nulle)
  const fix = new Map();         // osso + movimento -> correzione, calcolata alla prima volta
  const restDir = new Map();
  for (const n of ['hips', ...Object.keys(CHILD), 'head']) {
    const b = node(n);
    if (!b) continue;
    restWorld.set(n, b.getWorldQuaternion(new THREE.Quaternion()));
    const child = (CHILD[n] || []).find((c) => node(c));
    if (child) restDir.set(n, pos(child).sub(pos(n)).normalize());
  }

  const correction = (clip, i, name) => {
    const key = `${clip.fonte}|${name}`;
    if (!fix.has(key)) {
      const from = restDir.get(name), to = clip.rest[i];
      const ok = from && to && (to[0] || to[1] || to[2]); // direzione nulla: nessuna correzione
      fix.set(key, ok ? new THREE.Quaternion().setFromUnitVectors(from, new THREE.Vector3(...to).normalize())
        : new THREE.Quaternion());
    }
    return fix.get(key);
  };

  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), w = new THREE.Quaternion();
  const local = new THREE.Quaternion(), tmp = new THREE.Quaternion();
  const p = new THREE.Vector3(), p2 = new THREE.Vector3(), turn = new THREE.Quaternion();

  return {
    reset() {
      for (const n of RESET_BONES) node(n)?.quaternion.identity();
      const head = node('head');
      if (head) head.rotation.y = 0;
      hips.position.x = hipsRest.x;
      hips.position.z = hipsRest.z;
    },
    duration: (clip) => (clip.frames.length - 1) / clip.fps,
    /** Porta la posa attuale verso il movimento al tempo t (secondi), con peso 0-1, girato di yaw attorno alla verticale. */
    apply(clip, t, weight, yaw = 0) {
      if (weight <= 0) return;
      const n = clip.frames.length;
      const fi = Math.min(Math.max(t * clip.fps, 0), n - 1);
      const i0 = Math.floor(fi), i1 = Math.min(i0 + 1, n - 1), a = fi - i0;
      const f0 = clip.frames[i0], f1 = clip.frames[i1];
      const worlds = new Map();
      turn.setFromAxisAngle(UP, yaw);
      clip.bones.forEach((name, i) => {
        const b = node(name);
        if (!b || !restWorld.has(name)) return;
        const o = 3 + i * 4;
        qa.fromArray(f0, o);
        qb.fromArray(f1, o);
        w.slerpQuaternions(qa, qb, a).premultiply(turn).multiply(correction(clip, i, name)).multiply(restWorld.get(name));
        const parentWorld = worlds.get(b.parent) || b.parent.getWorldQuaternion(tmp);
        local.copy(parentWorld).invert().multiply(w);
        b.quaternion.slerp(local, weight);
        worlds.set(b, parentWorld.clone().multiply(b.quaternion));
        if (name === 'hips') {
          p.fromArray(f0, 0).lerp(p2.fromArray(f1, 0), a).multiplyScalar(hipsHeight).applyQuaternion(turn);
          b.parent.updateWorldMatrix(true, false);
          b.position.lerp(b.parent.worldToLocal(p), weight);
        }
      });
    },
  };
}
