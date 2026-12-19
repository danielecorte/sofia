// Cosa sta facendo sofIA mentre il cervello lavora (messaggi «activity» dal backend, con il testo scritto finora):
//  - cerca su internet: una nuvoletta sopra la testa con la lente e la ricerca (la posa pensierosa la fa app.js);
//  - scrive un file (documento, presentazione, foglio, file di testo): compare una lavagna di tre quarti accanto a
//    lei, si gira e ci scrive col gesso, con un movimento vero (motion capture del CMU, 79_32 «writing on a
//    chalkboard», renderer/mocap/lavagna2.js); sulla lavagna compare il testo man mano che il cervello lo scrive.
// Finito (documento pronto, comincia a rispondere o torna a riposo) la lavagna svanisce e lei torna di fronte.
import * as THREE from 'three';
import LAVAGNA from './mocap/lavagna2.js';

const SEARCH = new Set(['web_search', 'web_fetch']);
const WRITE = new Set(['create_document', 'create_presentation', 'create_spreadsheet', 'ws_write_file', 'ws_edit_file']);
const WRITE_FROM = 1.0, WRITE_TO = 6.8;  // il tratto di «lavagna2» in cui scrive (secondi), ripetuto
const LOOP_FADE = 0.6;                   // dissolvenza tra la fine del tratto e il suo inizio
const TURN = 1.3;                        // secondi per girarsi verso la lavagna (e per tornare): più in fretta i capelli volano
const YAW = 2.36;                        // di tre quarti, quasi di schiena: la lavagna si legge
const BOARD_W = 1.15, BOARD_H = 0.72;    // metri, per un modello alto come quello di riferimento
const TEX_W = 1024, TEX_H = 640;
const TEXT_X = 250;                      // il testo parte qui: a sinistra c'è lei che scrive

export function createActivity({ scene, camera, canvas, bone }) {
  const act = { kind: null, name: '', text: '', since: 0, last: 0 };
  let weight = 0;        // 0 = posa di sempre, 1 = alla lavagna
  let loopT = WRITE_FROM;
  let boardShown = 0;

  // ------------------------------------------------------------ lavagna
  const tex = document.createElement('canvas');
  tex.width = TEX_W; tex.height = TEX_H;
  const g = tex.getContext('2d');
  const texture = new THREE.CanvasTexture(tex);
  texture.colorSpace = THREE.SRGBColorSpace;
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(BOARD_W, BOARD_H),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0 }),
  );
  board.visible = false;
  scene.add(board);
  let written = '';      // testo già disegnato (con effetto gesso man mano)
  let shown = 0;         // quanti caratteri del testo sono già comparsi

  function paint() {
    // Ardesia verde con un velo di gesso cancellato, cornice di legno.
    g.fillStyle = '#7a4b25'; g.fillRect(0, 0, TEX_W, TEX_H);
    g.fillStyle = '#9a6332'; g.fillRect(6, 6, TEX_W - 12, TEX_H - 12);
    const grad = g.createLinearGradient(0, 0, TEX_W, TEX_H);
    grad.addColorStop(0, '#2f5d48'); grad.addColorStop(1, '#244a3a');
    g.fillStyle = grad; g.fillRect(26, 26, TEX_W - 52, TEX_H - 52);
    for (let i = 0; i < 7; i++) {  // aloni di gesso cancellato
      const x = 120 + i * 130, y = 120 + ((i * 197) % 380), r = 90 + (i % 3) * 30;
      const halo = g.createRadialGradient(x, y, 0, x, y, r);
      halo.addColorStop(0, 'rgba(255,255,255,0.05)'); halo.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = halo; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    g.fillStyle = '#c9a36a'; g.fillRect(26, TEX_H - 40, TEX_W - 52, 14); // la mensola del gesso
    const text = written.slice(0, Math.floor(shown));
    const lines = wrap(text, TEX_W - TEXT_X - 60);
    const visible = lines.slice(-11);
    let y = 78;
    g.textBaseline = 'top';
    for (const line of visible) {
      const big = /^#\s?/.test(line);
      const clean = line.replace(/^#+\s?/, '').replace(/\*\*|__|`/g, '');
      g.font = `${big ? 700 : 500} ${big ? 46 : 34}px "Comic Sans MS", "Comic Neue", "Noto Sans", sans-serif`;
      g.fillStyle = 'rgba(245,245,235,0.92)';
      g.shadowColor = 'rgba(255,255,255,0.35)'; g.shadowBlur = 3;
      g.fillText(clean, TEXT_X, y);
      y += big ? 60 : 46;
    }
    g.shadowBlur = 0;
    texture.needsUpdate = true;
  }

  function wrap(text, width) {
    const out = [];
    for (const para of text.split('\n')) {
      if (!para.trim()) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
      const big = /^#\s?/.test(para);
      g.font = `${big ? 700 : 500} ${big ? 46 : 34}px "Comic Sans MS", "Comic Neue", "Noto Sans", sans-serif`;
      let line = '';
      for (const word of para.split(/\s+/)) {
        const tryLine = line ? `${line} ${word}` : word;
        if (g.measureText(tryLine).width > width && line) { out.push((big ? '# ' : '') + line); line = word; }
        else line = tryLine;
      }
      if (line) out.push((big && !line.startsWith('#') ? '# ' : '') + line);
    }
    return out;
  }

  function placeBoard() {
    // Davanti a lei quando è girata di YAW (dove arriva la mano nel movimento), alla sua altezza.
    const head = bone('head')?.getWorldPosition(new THREE.Vector3());
    if (!head) return;
    const s = head.y / 1.45;  // il modello di riferimento ha la testa a ~1,45 m
    const fwd = new THREE.Vector3(Math.sin(YAW), 0, Math.cos(YAW));
    const side = new THREE.Vector3(Math.cos(YAW), 0, -Math.sin(YAW));
    // Spostata alla sua destra: la mano scrive sul bordo sinistro e il testo resta visibile accanto a lei.
    board.position.copy(fwd.multiplyScalar(0.27 * s)).add(side.multiplyScalar(-0.34 * s));
    board.position.y = head.y - 0.06 * s;
    board.scale.setScalar(s);
    board.rotation.set(0, YAW + Math.PI, 0);
  }

  // ------------------------------------------------------------ nuvoletta della ricerca
  const cloud = document.createElement('div');
  cloud.id = 'cerca';
  cloud.className = 'hidden';
  cloud.innerHTML = '<div class="cerca-lente">🔍</div><div class="cerca-testo"><b>Cerco su internet…</b><span></span></div>';
  document.body.append(cloud);

  function placeCloud() {
    const head = bone('head');
    if (!head) return;
    const p = head.getWorldPosition(new THREE.Vector3()).project(camera);
    const r = canvas.getBoundingClientRect();
    cloud.style.left = `${r.left + ((p.x + 1) / 2) * r.width + 40}px`;
    cloud.style.top = `${r.top + ((1 - p.y) / 2) * r.height - 150}px`;
  }

  // ------------------------------------------------------------ stato
  function set(name, text) {
    const kind = SEARCH.has(name) ? 'search' : WRITE.has(name) ? 'write' : null;
    const now = performance.now();
    if (kind !== act.kind) {
      act.kind = kind;
      act.since = now;
      if (kind === 'write') { written = ''; shown = 0; loopT = WRITE_FROM; placeBoard(); }
    }
    act.name = name;
    act.last = now;
    if (text) act.text = text;
    if (kind === 'write' && text) {
      // Il testo arriva come «ultime righe»: se è andato avanti, continua; se è cambiato del tutto, riparte.
      const overlap = written && text.startsWith(written.slice(0, 30));
      if (!overlap && written && !written.endsWith(text.slice(0, 30))) shown = Math.max(0, text.length - 40);
      written = text;
    }
    if (kind === 'search') cloud.querySelector('span').textContent = text ? `«${text.trim().slice(0, 70)}»` : '';
  }

  function end() { act.kind = null; }

  /**
   * A ogni fotogramma. state: stato di sofIA; free: niente sonno o risveglio in corso (il movimento registrato
   * è libero); mo: l'oggetto dei movimenti registrati di app.js, che qui viene impostato mentre scrive.
   */
  function update(dt, state, free, mo) {
    const now = performance.now();
    // Finisce da sola: risponde da un po' senza scrivere, è a riposo, o non arriva niente da tanto.
    if (act.kind === 'search' && state === 'speaking' && now - act.last > 800) end();
    if (act.kind === 'write' && ((state === 'speaking' && now - act.last > 1500) || now - act.last > 90000)) end();
    if (state === 'idle' && now - act.last > 1500) end();

    cloud.classList.toggle('hidden', act.kind !== 'search');
    if (act.kind === 'search') placeCloud();

    const writing = act.kind === 'write' && free;
    weight = Math.max(0, Math.min(1, weight + (writing ? dt : -dt) / TURN));
    boardShown = Math.max(0, Math.min(1, boardShown + (act.kind === 'write' ? dt / 0.5 : -dt / 0.8)));
    board.visible = boardShown > 0;
    document.body.classList.toggle('alla-lavagna', boardShown > 0); // il fumetto coprirebbe la lavagna
    board.material.opacity = boardShown;
    if (board.visible) {
      if (shown < written.length) { shown = Math.min(written.length, shown + dt * 28); paint(); }
      else if (boardShown < 1 && !shown) paint();
    }
    if (!free) return false;
    if (weight <= 0) {
      if (mo.clip === LAVAGNA) { mo.weight = 0; mo.next = null; mo.clip = null; }
      return false;
    }
    loopT += dt;
    // Alla fine del tratto riparte da dove era già arrivata la dissolvenza (niente salti).
    if (loopT > WRITE_TO) loopT = WRITE_FROM + LOOP_FADE + (loopT - WRITE_TO);
    mo.clip = LAVAGNA; mo.t = loopT; mo.yaw = YAW;
    mo.weight = weight * weight * (3 - 2 * weight);
    const fade = (loopT - (WRITE_TO - LOOP_FADE)) / LOOP_FADE;
    if (fade > 0) { mo.next = LAVAGNA; mo.nextT = WRITE_FROM + (loopT - (WRITE_TO - LOOP_FADE)); mo.nextWeight = Math.min(1, fade) * mo.weight; }
    else mo.next = null;
    return true;
  }

  return { set, end, update, isWriting: () => weight > 0.3, kind: () => act.kind, boardPos: () => board.position };
}
