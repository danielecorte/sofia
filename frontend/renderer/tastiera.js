// Chiosco: tastiera a schermo. Sotto cage non c'è una tastiera di sistema: con il solo touch i campi di testo
// non si potrebbero riempire. Compare da sola quando si tocca un campo e sparisce quando il campo perde il fuoco.
//  - italiana: tenendo premuto a, e, i, o, u escono le accentate; ⇧ una volta = una maiuscola, due volte = blocco;
//  - nei campi per indirizzi (type=url o con «http» nel suggerimento) c'è una riga con : / . - _ @;
//  - nei campi per l'email c'è una riga con @ . - _ @gmail.com;
//  - nelle pagine web del pannello la mette main.js (addPageKeyboard);
//  - 📱 (solo dove serve, cioè nelle impostazioni): il campo si scrive dal telefono, inquadrando un codice QR.
// Uso: Tastiera.init({ phone: { start(campo) -> Promise<{url, qr}>, stop() } }); poi Tastiera.phoneValue(testo)
// quando il testo arriva dal telefono e Tastiera.phoneClosed() quando la sessione finisce.
(() => {
  const LETTERS = [
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
    ['shift', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'back'],
  ];
  const SYMBOLS = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['@', '#', '€', '%', '&', '-', '+', '(', ')', '/'],
    ['sym2', '*', '"', "'", ':', ';', '!', '?', '_', 'back'],
  ];
  const SYMBOLS2 = [
    ['~', '`', '|', '•', '√', 'π', '÷', '×', '§', '°'],
    ['$', '£', '^', '=', '{', '}', '[', ']', '<', '>'],
    ['sym2', '\\', '¿', '¡', '«', '»', '…', '·', '¬', 'back'],
  ];
  const MAIL_ROW = ['@', '.', '-', '_', '@gmail.com', '.com', '.it'];
  const URL_ROW = ['http://', 'https://', ':', '/', '.', '-', '_', '@', '.local'];
  const ACCENTS = {
    a: ['à', 'á', 'â', 'ä'], e: ['è', 'é', 'ê', 'ë', '€'], i: ['ì', 'í', 'î', 'ï'], o: ['ò', 'ó', 'ô', 'ö'],
    u: ['ù', 'ú', 'û', 'ü'], c: ['ç'], n: ['ñ'], s: ['ß'],
  };
  const LABEL = { shift: '⇧', back: '⌫', sym2: '=\\<' };

  let opts = {};
  let box = null;
  let field = null;          // il campo che riceve i tasti
  let layer = 'letters';     // letters | symbols | symbols2
  let shift = 0;             // 0 = minuscole, 1 = una maiuscola, 2 = blocco maiuscole
  let lastShiftTap = 0;
  let popup = null;
  let overlay = null;

  const editable = (el) =>
    el && !el.disabled && !el.readOnly && (el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && ['text', 'password', 'url', 'search', 'email', 'tel', 'number', ''].includes(el.type)));
  // email e number non hanno il cursore (setRangeText): lì si scrive sempre in fondo.
  const noCaret = (el) => el.type === 'number' || el.type === 'email';
  const isUrl = (el) => el.type === 'url' || /https?:|\.local|\/\//.test(el.placeholder || '') || /url|indirizzo/i.test(el.id);

  const isMail = (el) => el.type === 'email' || el.inputMode === 'email' || /email|username/i.test(el.autocomplete || '');

  function fieldLabel(el) {
    const own = el.getAttribute('aria-label') || el.labels?.[0]?.textContent || '';
    const near = el.closest('.field')?.firstChild?.textContent || '';
    return (own || near || el.placeholder || 'Testo').replace(/\s+/g, ' ').trim();
  }

  // ------------------------------------------------------------------ scrivere nel campo

  function insert(text) {
    if (!field) return;
    if (noCaret(field)) { field.value += text; field.dispatchEvent(new Event('input', { bubbles: true })); return; }
    const max = field.maxLength > 0 ? field.maxLength : Infinity;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? field.value.length;
    text = text.slice(0, Math.max(0, max - (field.value.length - (end - start))));
    if (!text) return;
    field.setRangeText(text, start, end, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function backspace() {
    if (!field) return;
    if (noCaret(field)) { field.value = field.value.slice(0, -1); field.dispatchEvent(new Event('input', { bubbles: true })); return; }
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? field.value.length;
    if (start === end && start === 0) return;
    field.setRangeText('', start === end ? start - 1 : start, end, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function enter() {
    if (!field) return;
    if (field.tagName === 'TEXTAREA') return insert('\n');
    const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
    const go = field.dispatchEvent(ev);
    if (go && field.form) field.form.requestSubmit();
    field.blur();
  }

  // ------------------------------------------------------------------ disegno

  function key(name, cls = '') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tk ${cls}`.trim();
    b.dataset.k = name;
    let text = LABEL[name] || name;
    if (name === 'sym2') text = layer === 'symbols2' ? '?123' : '=\\<';
    if (layer === 'letters' && name.length === 1 && shift) text = name.toUpperCase();
    b.textContent = text;
    if (name === 'shift') b.classList.toggle('on', shift > 0), b.classList.toggle('lock', shift === 2);
    if (layer === 'letters' && ACCENTS[name]) b.classList.add('acc');
    return b;
  }

  function render() {
    box.textContent = '';
    if (field && (isMail(field) || isUrl(field))) {
      const row = document.createElement('div');
      row.className = 'tk-row tk-url';
      for (const t of isMail(field) ? MAIL_ROW : URL_ROW) row.append(key(t, 'tk-small'));
      box.append(row);
    }
    const rows = layer === 'letters' ? LETTERS : layer === 'symbols' ? SYMBOLS : SYMBOLS2;
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'tk-row';
      for (const k of r) row.append(key(k, ['shift', 'back', 'sym2'].includes(k) ? 'tk-wide tk-fn' : ''));
      box.append(row);
    }
    const last = document.createElement('div');
    last.className = 'tk-row';
    last.append(key(layer === 'letters' ? '?123' : 'ABC', 'tk-wide tk-fn'));
    if (opts.phone) last.append(Object.assign(key('phone', 'tk-fn'), { textContent: '📱', title: 'Scrivi dal telefono' }));
    last.append(key(','), Object.assign(key('space', 'tk-space'), { textContent: ' ' }), key('.'));
    last.append(Object.assign(key('enter', 'tk-wide tk-enter'), { textContent: field?.tagName === 'TEXTAREA' ? '↵' : 'Invio' }));
    last.append(Object.assign(key('hide', 'tk-fn'), { textContent: '⌄', title: 'Chiudi la tastiera' }));
    box.append(last);
  }

  // ------------------------------------------------------------------ tasti

  function press(name) {
    switch (name) {
      case 'shift': {
        const now = Date.now();
        shift = shift === 0 ? (now - lastShiftTap < 350 ? 2 : 1) : shift === 1 && now - lastShiftTap < 350 ? 2 : 0;
        lastShiftTap = now;
        return render();
      }
      case 'back': return backspace();
      case 'space': return insert(' ');
      case 'enter': return enter();
      case 'hide': return field?.blur();
      case '?123': layer = 'symbols'; return render();
      case 'ABC': layer = 'letters'; return render();
      case 'sym2': layer = layer === 'symbols2' ? 'symbols' : 'symbols2'; return render();
      case 'phone': return openPhone();
      default: {
        insert(layer === 'letters' && shift ? name.toUpperCase() : name);
        if (shift === 1) { shift = 0; render(); }
      }
    }
  }

  function closePopup() {
    popup?.remove();
    popup = null;
  }

  function showAccents(btn, name) {
    closePopup();
    popup = document.createElement('div');
    popup.className = 'tk-popup';
    for (const a of ACCENTS[name]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tk';
      b.dataset.accent = shift ? a.toUpperCase() : a;
      b.textContent = b.dataset.accent;
      popup.append(b);
    }
    document.body.append(popup);
    const r = btn.getBoundingClientRect();
    const w = popup.offsetWidth;
    popup.style.left = `${Math.max(4, Math.min(window.innerWidth - w - 4, r.left + r.width / 2 - w / 2))}px`;
    popup.style.top = `${r.top - popup.offsetHeight - 6}px`;
  }

  let holdTimer = null;
  let repeatTimer = null;
  let held = false;

  function onDown(e) {
    e.preventDefault(); // il campo non perde il fuoco
    const accent = e.target.closest('[data-accent]');
    if (accent) {
      insert(accent.dataset.accent);
      if (shift === 1) { shift = 0; render(); }
      closePopup();
      return;
    }
    const btn = e.target.closest('.tk');
    if (!btn || !box.contains(btn)) return closePopup();
    closePopup();
    const name = btn.dataset.k;
    btn.classList.add('down');
    held = false;
    clearTimeout(holdTimer);
    clearInterval(repeatTimer);
    if (name === 'back') {
      backspace();
      held = true;
      holdTimer = setTimeout(() => { repeatTimer = setInterval(backspace, 70); }, 450);
    } else if (layer === 'letters' && ACCENTS[name]) {
      holdTimer = setTimeout(() => { held = true; showAccents(btn, name); }, 420);
    }
  }

  function onUp(e) {
    clearTimeout(holdTimer);
    clearInterval(repeatTimer);
    box.querySelectorAll('.down').forEach((b) => b.classList.remove('down'));
    const btn = e.target.closest('.tk');
    if (!btn || !box.contains(btn) || held) return;
    press(btn.dataset.k);
  }

  // ------------------------------------------------------------------ mostra / nascondi

  function show(el) {
    field = el;
    layer = el.type === 'number' || el.type === 'tel' ? 'symbols' : 'letters';
    // Inizia con la maiuscola solo nei campi per nomi e frasi.
    shift = !el.value && el.type === 'text' && !isUrl(el) && !isMail(el) && el.autocapitalize !== 'none' && el.spellcheck !== false ? 1 : 0;
    render();
    box.classList.add('open');
    document.body.classList.add('tastiera-aperta');
    requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  function hide() {
    field = null;
    closePopup();
    box.classList.remove('open');
    document.body.classList.remove('tastiera-aperta');
  }

  // ------------------------------------------------------------------ dal telefono

  let phoneField = null;

  async function openPhone() {
    if (!field || !opts.phone) return;
    phoneField = field;
    const label = fieldLabel(field);
    overlay?.remove();
    overlay = document.createElement('div');
    overlay.className = 'tk-overlay';
    overlay.innerHTML = '<div class="tk-card"><h2></h2><div class="tk-qr">…</div><p class="tk-url"></p>' +
      '<p class="tk-hint">Inquadra il codice con la fotocamera del telefono (stessa rete Wi-Fi di casa), incolla il testo ' +
      'e premi «Manda a sofIA».</p><button type="button" class="tk-cancel">Annulla</button></div>';
    overlay.querySelector('h2').textContent = label;
    overlay.querySelector('.tk-cancel').addEventListener('click', () => { opts.phone.stop(); closeOverlay(); });
    document.body.append(overlay);
    field.blur();
    try {
      const { url, qr } = await opts.phone.start({ label, secret: phoneField.type === 'password' });
      if (!overlay) return;
      overlay.querySelector('.tk-qr').innerHTML = qr; // SVG generato nel processo principale
      overlay.querySelector('.tk-url').textContent = url;
    } catch (err) {
      if (!overlay) return;
      overlay.querySelector('.tk-qr').textContent = '';
      overlay.querySelector('.tk-hint').textContent = err.message || String(err);
    }
  }

  function closeOverlay() {
    overlay?.remove();
    overlay = null;
    phoneField = null;
  }

  function phoneValue(value) {
    const el = phoneField;
    closeOverlay();
    if (!el) return;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ------------------------------------------------------------------ avvio

  function init(options = {}) {
    opts = options; // una seconda chiamata cambia solo le opzioni (es. dopo lo sblocco delle Impostazioni)
    if (box) return;
    box = document.createElement('div');
    box.id = 'tastiera';
    box.addEventListener('pointerdown', onDown);
    box.addEventListener('pointerup', onUp);
    box.addEventListener('pointercancel', () => { clearTimeout(holdTimer); clearInterval(repeatTimer); });
    box.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.append(box);
    // Lo spazio da lasciare sotto: segue l'altezza vera (cambia con la riga per gli indirizzi).
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--tastiera-h', `${box.classList.contains('open') ? box.offsetHeight : 0}px`);
      if (field) field.scrollIntoView({ block: 'nearest' });
    }).observe(box);
    document.addEventListener('pointerdown', (e) => { if (popup && !popup.contains(e.target)) closePopup(); }, true);
    document.addEventListener('pointerdown', (e) => { if (popup?.contains(e.target)) onDown(e); }, false);
    document.addEventListener('focusin', (e) => { if (editable(e.target)) show(e.target); });
    // Riserva: il campo ha già il fuoco (messo dalla pagina prima che ci fosse la tastiera) e lo si tocca.
    document.addEventListener('click', (e) => { if (editable(e.target) && field !== e.target && document.activeElement === e.target) show(e.target); });
    document.addEventListener('focusout', () => {
      // un attimo: il fuoco può passare a un altro campo
      setTimeout(() => { if (!editable(document.activeElement)) hide(); }, 0);
    });
    if (editable(document.activeElement)) show(document.activeElement);
  }

  window.Tastiera = { init, phoneValue, phoneClosed: () => { if (overlay && !overlay.querySelector('.tk-qr svg')) return; closeOverlay(); } };
})();
