// Accessori del meteo e delle stagioni (chiosco): col freddo paraorecchie, sciarpa e muffole; col fresco la
// sciarpa; in primavera un fiocco tra i capelli e un mazzolino di fiori in mano; col caldo e il sole cappello di
// paglia e occhiali da sole. Sono attaccati alle ossa del modello come le orecchie di look.js (pensati nel mondo,
// con il modello a riposo), tranne i fiori, che restano dritti nella mano sinistra (aggiornati a ogni fotogramma).
import * as THREE from 'three';
import { headInfo } from './look.js';
import { festiveItems } from './feste.js';

const toon = (hex) => new THREE.MeshToonMaterial({ color: new THREE.Color(hex) });

/** Paraorecchie: archetto sopra la testa e due cuscinetti pelosi. span = distanza tra i cuscinetti, h = altezza
 *  dell'archetto sopra il loro centro. Origine: a metà tra i cuscinetti. */
function earmuffs(span, h) {
  const g = new THREE.Group();
  const band = toon('#e9e2ee'), fluff = toon('#f7aac4'), inner = toon('#ffd3e1');
  const R = span / 2;
  const arc = new THREE.Mesh(new THREE.TorusGeometry(R, 0.009, 8, 40, Math.PI), band);
  arc.scale.y = h / R;   // l'arco arriva in cima ai capelli
  g.add(arc);
  for (const side of [-1, 1]) {
    const pad = new THREE.Group();
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(0.048, 2), fluff);
    puff.scale.set(0.62, 1, 1);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 10), inner);
    cap.scale.set(0.35, 1, 1);
    cap.position.x = side * 0.026;
    pad.add(puff, cap);
    pad.position.x = side * R;
    g.add(pad);
  }
  return g;
}

function scarf(neckR) {
  const g = new THREE.Group();
  const red = toon('#c93c4e'), cream = toon('#f5ede2');
  const collar = new THREE.Mesh(new THREE.TorusGeometry(neckR, neckR * 0.5, 12, 32), red);
  collar.rotation.x = Math.PI / 2;
  collar.scale.set(1, 0.85, 1);   // un po' schiacciata davanti e dietro
  g.add(collar);
  // Due lembi che pendono davanti, a sinistra, con le frange chiare.
  for (const [dx, len, tilt] of [[0.03, 0.19, 0.04], [0.065, 0.15, 0.12]]) {
    const tail = new THREE.Group();
    const cloth = new THREE.Mesh(new THREE.BoxGeometry(neckR * 0.8, len, neckR * 0.28), red);
    cloth.position.y = -len / 2;
    const fringe = new THREE.Mesh(new THREE.BoxGeometry(neckR * 0.8, 0.02, neckR * 0.3), cream);
    fringe.position.y = -len - 0.008;
    tail.add(cloth, fringe);
    tail.position.set(dx, -neckR * 0.2, neckR * 1.1);
    tail.rotation.set(-0.12, 0, tilt);
    g.add(tail);
  }
  return g;
}

function bow() {
  const g = new THREE.Group();
  const pink = toon('#f06b9b'), dark = toon('#d24d80');
  for (const side of [-1, 1]) {
    const loop = new THREE.Mesh(new THREE.SphereGeometry(0.05, 18, 12), pink);
    loop.scale.set(1.15, 0.75, 0.35);
    loop.position.x = side * 0.052;
    loop.rotation.z = side * -0.25;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.075, 0.008), pink);
    tail.position.set(side * 0.018, -0.045, -0.004);
    tail.rotation.z = side * 0.35;
    g.add(loop, tail);
  }
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 14, 10), dark);
  knot.scale.set(1, 1.1, 0.7);
  g.add(knot);
  return g;
}

function bouquet() {
  const g = new THREE.Group();
  const wrap = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.15, 16, 1, true), new THREE.MeshToonMaterial({
    color: new THREE.Color('#f1dcc0'), side: THREE.DoubleSide }));
  wrap.rotation.x = Math.PI;   // a punta in giù
  wrap.position.y = 0.02;
  const ribbon = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.006, 6, 18), toon('#f06b9b'));
  ribbon.rotation.x = Math.PI / 2; ribbon.position.y = -0.02;
  g.add(wrap, ribbon);
  const colors = ['#ff8fb1', '#ffffff', '#ffd54a', '#c9a7ff', '#ff6b6b', '#ffffff', '#ffb3c8'];
  const spots = [[0, 0.115, 0], [0.04, 0.1, 0.012], [-0.04, 0.1, 0.01], [0.018, 0.098, 0.042], [-0.022, 0.098, -0.038],
                 [0.025, 0.1, -0.035], [-0.03, 0.098, 0.038]];
  spots.forEach(([x, y, z], i) => {
    const flower = new THREE.Group();
    const petal = toon(colors[i]);
    for (let k = 0; k < 5; k++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 8), petal);
      const a = (k / 5) * Math.PI * 2;
      p.position.set(Math.cos(a) * 0.014, 0, Math.sin(a) * 0.014);
      p.scale.set(1, 0.45, 1);
      flower.add(p);
    }
    const heart = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), toon('#ffb52e'));
    heart.position.y = 0.004;
    flower.add(heart);
    flower.position.set(x, y, z);
    flower.rotation.set(z * 6, 0, -x * 6);   // quelli di lato guardano un po' in fuori
    g.add(flower);
  });
  for (let k = 0; k < 6; k++) {   // foglie tra i fiori
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), toon('#6fbf73'));
    const a = (k / 6) * Math.PI * 2 + 0.3;
    leaf.position.set(Math.cos(a) * 0.045, 0.085, Math.sin(a) * 0.045);
    leaf.scale.set(0.5, 0.25, 1.2);
    leaf.rotation.y = -a;
    g.add(leaf);
  }
  return g;
}

function sunglasses(eyeGap) {
  const g = new THREE.Group();
  const lens = new THREE.MeshBasicMaterial({ color: 0x1d1b2a, transparent: true, opacity: 0.88 });
  const frame = toon('#2b2330');
  for (const side of [-1, 1]) {
    const l = new THREE.Mesh(new THREE.CircleGeometry(0.028, 24), lens);
    l.scale.set(1.15, 0.85, 1);
    l.position.x = side * eyeGap / 2;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.004, 6, 28), frame);
    rim.scale.set(1.15, 0.85, 1);
    rim.position.copy(l.position);
    const shine = new THREE.Mesh(new THREE.CircleGeometry(0.007, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    shine.position.set(side * eyeGap / 2 - 0.01, 0.008, 0.001);
    g.add(l, rim, shine);
  }
  const bridge = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, eyeGap - 0.064, 6), frame);
  bridge.rotation.z = Math.PI / 2; bridge.position.y = 0.01;
  g.add(bridge);
  return g;
}

function strawHat(r) {
  const g = new THREE.Group();
  const straw = toon('#efd28a');
  const crown = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.78, r * 0.88, r * 0.55, 28, 1), straw);
  crown.position.y = r * 0.27;
  const top = new THREE.Mesh(new THREE.SphereGeometry(r * 0.78, 28, 8, 0, Math.PI * 2, 0, Math.PI / 2), straw);
  top.scale.y = 0.25; top.position.y = r * 0.55;
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.6, r * 1.65, 0.008, 40), straw);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.885, r * 0.895, r * 0.16, 28, 1, true), toon('#e04f6a'));
  band.position.y = r * 0.09;
  g.add(crown, top, brim, band);
  return g;
}

/** Microfono da karaoke lungo +Y: la mano lo tiene all'origine, la griglia è in alto. */
function microphone() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.012, 0.15, 18), toon('#d9467f'));
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.019, 0.014, 18), toon('#f3d36b'));
  ring.position.y = 0.08;
  const grille = new THREE.Mesh(new THREE.SphereGeometry(0.029, 18, 14), toon('#c9ccd6'));
  grille.position.y = 0.105;
  const net = new THREE.Mesh(new THREE.SphereGeometry(0.0296, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x5b5f70, wireframe: true }));
  net.position.copy(grille.position);
  g.add(body, ring, grille, net);
  return g;
}

/** Muffola tonda che copre il pugno chiuso, con il pollice a parte e il polsino. Assi come la mano a riposo:
 *  X lungo le dita, Y il dorso, Z la larghezza delle nocche. Posizionata a ogni fotogramma (update). */
function mittenFist() {
  const g = new THREE.Group();
  const wool = toon('#d6455a'), cream = toon('#f5ede2');
  const fist = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), wool);
  fist.scale.set(0.053, 0.042, 0.048);
  const thumb = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), wool);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.024, 16), cream);
  cuff.rotation.z = Math.PI / 2;
  g.add(fist, thumb, cuff);
  return { group: g, fist, thumb, cuff };
}

/** Il punto più avanti del petto (vestiti compresi) vicino a x, y: per appuntarci la coccarda. */
function chestSurface(vrm, x, y) {
  const v = new THREE.Vector3();
  let best = -Infinity;
  vrm.scene.traverse((o) => {
    const pos = o.isMesh && o.geometry?.attributes?.position;
    if (!pos || /hair/i.test(o.name) || /hair/i.test([].concat(o.material)[0]?.name || '')) return;
    for (let i = 0; i < pos.count; i += 2) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      if (Math.abs(v.y - y) < 0.02 && Math.abs(v.x - x) < 0.02 && v.z > best) best = v.z;
    }
  });
  return Number.isFinite(best) ? new THREE.Vector3(x, y, best + 0.008) : null;
}

/** Il punto più avanti del viso all'altezza degli occhi (le palpebre), per appoggiarci gli occhiali. */
function faceFront(vrm, x, y, gap, fallback) {
  const v = new THREE.Vector3();
  let best = -Infinity;
  vrm.scene.traverse((o) => {
    const pos = o.isMesh && o.geometry?.attributes?.position;
    if (!pos || o.isSkinnedMesh === false) return;
    for (let i = 0; i < pos.count; i += 2) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      if (Math.abs(v.y - y) < 0.012 && Math.abs(Math.abs(v.x - x) - gap / 2) < 0.012 && v.z > best && v.z < fallback + 0.08) best = v.z;
    }
  });
  return Number.isFinite(best) ? best : fallback;
}

/** Crea gli accessori per questo modello (a riposo, appena caricato). set(nomi) dice quali mostrare. */
export function createAccessories(vrm) {
  const raw = (n) => vrm.humanoid.getRawBoneNode(n);
  const norm = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  const info = headInfo(vrm);
  vrm.scene.updateMatrixWorld(true);
  const sceneRot = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
  const items = {};
  const add = (name, obj, bone, world) => {
    if (!bone) return;
    obj.position.copy(vrm.scene.worldToLocal(world.clone()));
    obj.quaternion.premultiply(sceneRot);
    vrm.scene.add(obj);
    obj.updateMatrixWorld(true);
    bone.attach(obj);
    obj.userData.base = obj.scale.clone();
    obj.userData.k = 0;
    obj.scale.setScalar(0.0001);
    obj.visible = false;
    (items[name] ||= []).push(obj);
  };
  const P = (n) => norm(n)?.getWorldPosition(new THREE.Vector3());
  const half = info.width / 2;
  const r = half * 1.02;
  const head = raw('head');

  // Cappello di paglia.
  const hat = strawHat(r * 0.95);
  hat.rotation.x = -0.18;
  add('paglia', hat, head, new THREE.Vector3(info.cx, info.top - r * 0.62, info.cz - 0.01));
  // Fiocco: in alto, dalla sua sinistra.
  const bw = bow();
  bw.rotation.set(-0.1, 0.5, 0.35);
  add('fiocco', bw, head, new THREE.Vector3(info.cx + half * 0.62, info.top - 0.05, info.cz - 0.005));
  // Occhiali: davanti agli occhi (ossa degli occhi, se il modello le ha).
  const le = P('leftEye'), re = P('rightEye'), hp = P('head');
  const eyeY = le && re ? (le.y + re.y) / 2 : hp.y + (info.top - hp.y) * 0.4;
  const eyeGap = le && re ? Math.abs(le.x - re.x) : half * 0.6;
  const eyeX = le && re ? (le.x + re.x) / 2 : info.cx;
  const eyeZ = faceFront(vrm, eyeX, eyeY, eyeGap, le && re ? Math.max(le.z, re.z) + 0.035 : info.cz + half * 0.9) + 0.005;
  add('occhiali', sunglasses(Math.max(0.07, eyeGap)), head, new THREE.Vector3(info.cx, eyeY + 0.003, eyeZ));
  // Paraorecchie: i cuscinetti ai lati della testa (sopra i capelli), un po' sotto gli occhi e più indietro.
  const earY = eyeY - 0.025, earZ = eyeZ - 0.09;
  add('paraorecchie', earmuffs(info.width * 0.98, info.top + 0.006 - earY), head, new THREE.Vector3(info.cx, earY, earZ));
  // Sciarpa: attorno al collo, attaccata al petto.
  const neck = P('neck'), chestBone = raw('upperChest') || raw('chest');
  if (neck && chestBone) {
    const nr = Math.max(0.05, half * 0.55);
    add('sciarpa', scarf(nr), chestBone, new THREE.Vector3(neck.x, neck.y - 0.01, neck.z + 0.005));
  }
  // Muffole: seguono i pugni (le dita restano chiuse mentre le porta: app.js).
  const mitts = ['left', 'right'].map((side) => {
    const m = mittenFist();
    m.group.visible = false;
    m.side = side;
    vrm.scene.parent?.add(m.group);
    return m;
  });
  let mittK = 0;
  const tmp = new THREE.Vector3(), acc = new THREE.Vector3(), q = new THREE.Quaternion();
  // Costumi delle feste (feste.js).
  const festive = festiveItems({ add, info, r, head, chestBone, neck, eye: { x: eyeX, y: eyeY, z: eyeZ, gap: Math.max(0.07, eyeGap) },
    surface: (x, y) => chestSurface(vrm, x, y)?.z ?? null,
    chestFront: neck && chestSurface(vrm, neck.x + 0.06, neck.y - 0.13) });
  // Fiori, cestino, zucca e calza: non attaccati, li tiene la mano sinistra (update).
  const held = { fiori: bouquet(), ...festive };
  for (const o of Object.values(held)) {
    o.visible = false;
    o.userData.k = 0;
    vrm.scene.parent?.add(o);
  }
  const hand = new THREE.Vector3();
  // Microfono del karaoke: nel pugno destro, puntato verso la bocca.
  const mic = microphone();
  mic.visible = false;
  mic.userData.k = 0;
  vrm.scene.parent?.add(mic);
  let micWanted = false;
  const mouthLocal = new THREE.Vector3(0, 0, 0);   // la bocca, nelle coordinate della testa
  if (norm('head')) norm('head').worldToLocal(mouthLocal.set(info.cx, eyeY - 0.075, eyeZ));
  const mouthPos = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);

  let wanted = new Set();
  return {
    set(names) {
      for (const n of names) if (!wanted.has(n)) for (const o of items[n] || []) o.userData.dress?.();
      wanted = new Set(names);
    },
    holding: () => Object.keys(held).some((n) => wanted.has(n)),
    has: (name) => wanted.has(name),
    holdMic(on) { micWanted = on; },
    /** Comparsa e scomparsa con un piccolo «pop»; i fiori seguono la mano sinistra. */
    update(dt) {
      const k = 1 - Math.exp(-6 * dt);
      for (const [name, objs] of Object.entries(items)) {
        for (const o of objs) {
          o.userData.k += ((wanted.has(name) ? 1 : 0) - o.userData.k) * k;
          o.visible = o.userData.k > 0.01;
          const pop = o.userData.k * (1 + 0.25 * Math.sin(Math.PI * o.userData.k));
          o.scale.copy(o.userData.base).multiplyScalar(Math.max(0.0001, pop));
        }
      }
      mittK += ((wanted.has('muffole') ? 1 : 0) - mittK) * k;
      for (const m of mitts) {
        m.group.visible = mittK > 0.01;
        if (!m.group.visible) continue;
        const hand = norm(`${m.side}Hand`);
        if (!hand) { m.group.visible = false; continue; }
        // Centro del pugno: tra polso, nocche e dita piegate.
        acc.set(0, 0, 0);
        let n = 0;
        for (const b of ['Hand', 'IndexProximal', 'LittleProximal', 'MiddleIntermediate', 'MiddleDistal']) {
          const o = norm(m.side + b);
          if (o) { acc.add(o.getWorldPosition(tmp)); n++; }
        }
        acc.multiplyScalar(1 / n);
        hand.getWorldQuaternion(q);
        m.group.position.copy(acc);
        m.group.quaternion.copy(q);
        m.group.scale.setScalar(Math.max(0.0001, mittK * (1 + 0.25 * Math.sin(Math.PI * mittK))));
        // Polsino al polso, pollice sulla punta del pollice (in coordinate del gruppo).
        const wrist = hand.getWorldPosition(tmp);
        m.cuff.position.copy(m.group.worldToLocal(wrist.clone()));
        // Il pollice vero tutto dentro: dal suo ultimo snodo fin oltre la punta, nella sua direzione.
        const t1 = norm(`${m.side}ThumbProximal`), t2 = norm(`${m.side}ThumbDistal`);
        if (t1 && t2) {
          const a = m.group.worldToLocal(t1.getWorldPosition(tmp).clone());
          const b = m.group.worldToLocal(t2.getWorldPosition(tmp).clone());
          const tip = b.clone().addScaledVector(b.clone().sub(a), 0.6);
          const dir = tip.clone().sub(a);
          const half = dir.length() / 2;
          m.thumb.position.copy(a).add(tip).multiplyScalar(0.5);   // un lobo dalla base alla punta
          m.thumb.scale.set(half + 0.012, 0.019, 0.019);
          if (half > 1e-4) m.thumb.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.normalize());
        }
      }
      for (const [name, o] of Object.entries(held)) {
        o.userData.k += ((wanted.has(name) ? 1 : 0) - o.userData.k) * k;
        o.visible = o.userData.k > 0.01;
        if (!o.visible) continue;
        if (name === 'fiori') {
          norm('leftHand')?.getWorldPosition(hand);
          o.position.copy(hand).add(new THREE.Vector3(-0.01, -0.02, 0.03));
          o.rotation.set(0.25, 0, 0.15);   // un po' verso chi guarda e in fuori
        } else {   // appesi alla mano chiusa: restano dritti
          (norm('leftMiddleProximal') || norm('leftHand'))?.getWorldPosition(hand);
          o.position.copy(hand).add(new THREE.Vector3(0, -0.012, 0.012));
        }
        o.scale.setScalar(Math.max(0.0001, o.userData.k));
      }
      mic.userData.k += ((micWanted ? 1 : 0) - mic.userData.k) * k;
      mic.visible = mic.userData.k > 0.01;
      if (mic.visible && norm('rightHand')) {
        acc.set(0, 0, 0);
        let n = 0;
        for (const b of ['IndexProximal', 'LittleProximal', 'MiddleIntermediate', 'MiddleDistal']) {
          const o = norm('right' + b);
          if (o) { acc.add(o.getWorldPosition(tmp)); n++; }
        }
        if (n) acc.multiplyScalar(1 / n); else norm('rightHand').getWorldPosition(acc);
        norm('head')?.localToWorld(mouthPos.copy(mouthLocal));
        mic.position.copy(acc);
        mic.quaternion.setFromUnitVectors(UP, mouthPos.sub(acc).normalize());
        mic.scale.setScalar(Math.max(0.0001, mic.userData.k));
      }
    },
    dispose() {
      for (const objs of Object.values(items)) for (const o of objs) {
        o.removeFromParent();
        o.traverse((m) => { m.geometry?.dispose(); m.material?.dispose(); });
      }
      for (const o of Object.values(held)) o.removeFromParent();
      mic.removeFromParent();
      for (const m of mitts) m.group.removeFromParent();
    },
  };
}
