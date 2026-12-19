// Finestre di vetro (Impostazioni, editor): prima di disegnare, dice al CSS se è il chiosco e quale sfondo
// riprendere (main.js lo passa nell'indirizzo). Va caricato nel <head>, senza defer.
(() => {
  const q = new URLSearchParams(location.search);
  const root = document.documentElement;
  root.classList.add('vetro');
  if (q.get('kiosk') === '1') {
    root.classList.add('vetro-kiosk');
    const s = q.get('sfondo');
    if (/^[a-z]+$/.test(s || '')) root.dataset.sfondo = s;
  }
})();

// Chiosco: una finestra lasciata aperta si chiude da sola dopo un po' senza tocchi. Negli ultimi secondi lo dice,
// e basta toccare per restare. canClose() può rimandare (es. mentre la procedura sta lavorando).
window.chiudiDaSolo = ({ seconds = 120, warn = 10, canClose = () => true, close }) => {
  if (!document.documentElement.classList.contains('vetro-kiosk')) return;
  let last = Date.now();
  let toast = null;
  const poke = () => { last = Date.now(); toast?.remove(); toast = null; };
  for (const ev of ['pointerdown', 'keydown', 'input', 'wheel']) document.addEventListener(ev, poke, true);
  setInterval(() => {
    if (!canClose()) { poke(); return; }
    const left = Math.ceil(seconds - (Date.now() - last) / 1000);
    if (left <= 0) { close(); return; }
    if (left <= warn) {
      if (!toast) { toast = document.createElement('div'); toast.className = 'vetro-toast'; document.body.append(toast); }
      toast.textContent = `Nessuno la usa: chiudo fra ${left} s (tocca per restare)`;
    }
  }, 500);
};
