// Aggiornamenti di sistema del chiosco (Debian). Li cerca e li installa un servizio di root (installa_chiosco.sh);
// il backend manda lo stato con {type: 'sistema', stato, pacchetti, progresso, pacchetto, riavvio}.
//  - in alto al centro, un'etichetta: «12 aggiornamenti» (un tocco: «Installo?» Sì/No), «Riavvio necessario»;
//  - mentre installa i pacchetti (non mentre scarica): tema Matrix, pioggia di caratteri verdi dietro di lei, lei
//    tutta verde e l'avanzamento in basso;
//  - quando si aggiorna sofIA stessa: una barra in alto (initSofiaUpdate).

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789ABCDEFZ:.=*+-<>';

// Pioggia di caratteri: colonne che scendono, la testa chiara e una scia che sbiadisce.
function matrixRain() {
  const canvas = el('canvas', 'hidden');
  canvas.id = 'matrix';
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  let drops = [];
  let size = 20;
  let running = false;
  let last = 0;
  const glyph = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    size = Math.max(16, Math.round(window.innerHeight / 40));
    const rows = canvas.height / size;
    drops = Array.from({ length: Math.ceil(canvas.width / size) }, () => -Math.random() * rows * 0.6);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  function frame(ts) {
    if (!running) return;
    requestAnimationFrame(frame);
    if (ts - last < 55) return;
    last = ts;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.09)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = `${size}px monospace`;
    ctx.textAlign = 'center';
    drops.forEach((y, i) => {
      const x = i * size + size / 2;
      if (y > 0) {
        ctx.fillStyle = '#1fd65f';                      // il carattere di prima diventa verde
        ctx.fillText(glyph(), x, (y - 1) * size);
        ctx.fillStyle = '#d8ffe0';                      // la testa, quasi bianca
        ctx.fillText(glyph(), x, y * size);
      }
      drops[i] = y * size > canvas.height && Math.random() > 0.97 ? 0 : y + 1;
    });
  }
  window.addEventListener('resize', () => { if (running) resize(); });
  return (on) => {
    if (on === running) return;
    running = on;
    canvas.classList.toggle('hidden', !on);
    if (on) {
      resize();
      requestAnimationFrame(frame);
    }
  };
}

export function initSystemUpdates({ send }) {
  const rain = matrixRain();

  // Avanzamento, in basso.
  const info = el('div', 'hidden');
  info.id = 'matrix-info';
  const head = el('div', 'mx-titolo', 'AGGIORNAMENTO DEL SISTEMA');
  const bar = el('div', 'mx-barra');
  const fill = el('div', 'mx-pieno');
  bar.append(fill);
  const detail = el('div', 'mx-dettaglio');
  info.append(head, bar, detail);
  document.body.append(info);

  // Etichetta in alto, con la domanda di conferma.
  const pill = el('div', 'hidden');
  pill.id = 'agg';
  const label = el('span', 'agg-testo');
  const ask = el('span', 'agg-domanda hidden');
  const question = el('span');
  const yes = el('button', 'agg-si', 'Sì');
  const no = el('button', 'agg-no', 'No');
  ask.append(question, yes, no);
  pill.append(label, ask);
  document.body.append(pill);

  let action = null;   // 'installa' | 'riavvia' | null
  let asking = false;
  let askTimer = 0;
  const setAsking = (on) => {
    asking = on;
    label.classList.toggle('hidden', on);
    ask.classList.toggle('hidden', !on);
    clearTimeout(askTimer);
    if (on) askTimer = setTimeout(() => setAsking(false), 15000);  // nessuna risposta: torna com'era
  };
  pill.onclick = (e) => {
    e.stopPropagation();
    if (action && !asking) setAsking(true);
  };
  yes.onclick = (e) => {
    e.stopPropagation();
    setAsking(false);
    if (action === 'installa') send({ type: 'sistema_installa' });
    else if (action === 'riavvia') send({ type: 'sistema_riavvia' });
    pill.classList.add('hidden');
  };
  no.onclick = (e) => {
    e.stopPropagation();
    setAsking(false);
  };

  return function update(msg) {
    const stato = msg.stato || 'nessuno';
    const n = Number(msg.pacchetti) || 0;
    const installing = stato === 'installo';
    document.body.classList.toggle('matrix', installing);
    rain(installing);
    info.classList.toggle('hidden', !installing);
    if (installing) {
      const p = Math.max(0, Math.min(100, Number(msg.progresso) || 0));
      fill.style.width = `${p}%`;
      detail.textContent = `${Math.round(p)}%${msg.pacchetto ? `  ·  ${msg.pacchetto}` : ''}`;
    }

    action = null;
    let text = '';
    if (stato === 'scarico') text = 'Preparo gli aggiornamenti…';
    else if (!installing && n > 0 && (stato === 'disponibili' || stato === 'errore')) {
      text = n === 1 ? '1 aggiornamento di sistema' : `${n} aggiornamenti di sistema`;
      action = 'installa';
      question.textContent = n === 1 ? 'Installo l\'aggiornamento?' : `Installo ${n} aggiornamenti?`;
    } else if (!installing && msg.riavvio) {
      text = 'Riavvio necessario';
      action = 'riavvia';
      question.textContent = 'Riavvio il computer adesso?';
    }
    if (!action) setAsking(false);
    label.textContent = text;
    pill.classList.toggle('cliccabile', !!action);
    pill.classList.toggle('hidden', !text || installing);
  };
}

// Aggiornamento di sofIA: scarico (fino al 70% della barra), installazione, riavvio; ripartita, dice la versione nuova.
export function initSofiaUpdate() {
  const box = el('div', 'hidden');
  box.id = 'agg-sofia';
  const text = el('div', 'as-testo');
  const bar = el('div', 'as-barra');
  const fill = el('div', 'as-pieno');
  bar.append(fill);
  box.append(text, bar);
  document.body.append(box);

  let endSeen = 0;    // l'ultimo «fatto» o «errore» mostrato: resta qualche secondo e non torna
  let endUntil = 0;
  async function check() {
    const s = await window.sofia.sofiaUpdate().catch(() => null);
    const p = Math.max(0, Math.min(100, Number(s?.progresso) || 0));
    const v = s?.versione ? ` ${s.versione}` : '';
    let label = '';
    let total = 0;
    if (s?.stato === 'scarico') [label, total] = [`Scarico sofIA${v}`, p * 0.7];
    else if (s?.stato === 'installo') [label, total] = [`Installo sofIA${v}`, 70 + p * 0.28];
    else if (s?.stato === 'riavvio') [label, total] = ['Mi riavvio: torno subito', 100];
    else if (s?.stato === 'fatto' || s?.stato === 'errore') {
      if (s.aggiornato !== endSeen) {
        endSeen = s.aggiornato;
        endUntil = Date.now() + 15000;
      }
      if (Date.now() < endUntil) {
        label = s.stato === 'fatto' ? `sofIA aggiornata${v && ` alla${v}`} ✓` : 'Aggiornamento non riuscito: riproverò';
      }
    }
    const busy = ['scarico', 'installo'].includes(s?.stato);
    text.textContent = busy ? `${label}  ·  ${Math.round(total)}%` : label;
    fill.style.width = `${total}%`;
    bar.classList.toggle('hidden', !total);
    box.classList.toggle('hidden', !label);
    document.body.classList.toggle('sofia-si-aggiorna', !!label);
  }
  check();
  setInterval(check, 1500);
}
