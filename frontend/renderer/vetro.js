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
