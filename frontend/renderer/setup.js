// Procedura guidata: primo avvio (benvenuto, chiave, avatar, opzioni) e Impostazioni.
const $ = (id) => document.getElementById(id);
const NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ' -]{0,19}$/;
const VOICE_LABEL = { female: 'Sara (femminile)', male: 'Nicola (maschile)' };

let info = null;
let pages = [];
let index = 0;
let customModel = '';
let running = false;

const sections = Object.fromEntries([...document.querySelectorAll('section')].map((s) => [s.dataset.page, s]));
const radio = (name) => document.querySelector(`input[name=${name}]:checked`)?.value;
const setRadio = (name, value) => {
  const el = document.querySelector(`input[name=${name}][value=${value}]`);
  if (el) el.checked = true;
};
const voice = () => (radio('avatar') === 'custom' ? radio('voice') || 'female' : radio('avatar'));
const isMale = () => voice() === 'male';

function setStatus(el, text, ok) {
  el.textContent = text;
  el.className = 'status' + (ok === true ? ' ok' : ok === false ? ' bad' : '');
}

// ------------------------------------------------------------------ navigazione

function show() {
  const page = pages[index];
  for (const [name, s] of Object.entries(sections)) s.classList.toggle('active', name === page);
  const s = sections[page];
  $('h-title').textContent = s.dataset.title;
  $('h-sub').textContent = s.dataset.sub;
  $('btn-back').disabled = index === 0 || page === 'progress' || page === 'done';
  $('btn-next').disabled = false;
  $('btn-next').textContent = 'Avanti ›';
  $('btn-cancel').classList.toggle('hidden', page === 'done');
  enter[page]?.();
}

const enter = {
  key() {
    $('key').focus();
  },
  avatar() {
    refreshAvatar();
  },
  options() {
    const name = $('name').value.trim();
    $('autostart-hint').textContent = `${name} si avvierà automaticamente quando accedi al computer.`;
    const av = radio('avatar');
    const avatar = av === 'custom' ? customModel.split(/[\\/]/).pop() : `${av === 'male' ? 'Maschio' : 'Femmina'} (${info.avatars[av].model})`;
    const key = $('key').value.trim();
    const keyText = key ? '…' + key.slice(-4) : info.has_key ? `quella salvata (${info.key_hint})` : 'nessuna (accesso con ant auth login)';
    const rows = [['Nome', name], ['Avatar', avatar], ['Voce', VOICE_LABEL[voice()]], ['API key', keyText]];
    rows.push(['Home Assistant', $('ha-enabled').checked ? $('ha-url').value.trim() || '(indirizzo mancante)' : 'no']);
    rows.push(['Dati', info.dataDir]);
    $('summary').replaceChildren(...rows.flatMap(([k, v]) => {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      return [dt, dd];
    }));
    $('btn-next').textContent = info.mode === 'first-run' ? 'Installa' : 'Salva';
    refreshHa();
  },
  progress() {
    runSetup();
  },
  done() {
    const name = $('name').value.trim();
    $('h-sub').textContent = `${name} è ${isMale() ? 'pronto' : 'pronta'}`;
    $('done-call').textContent = `Chiama${isMale() ? 'lo' : 'la'} per nome: «${name}, che ore sono?»`;
    $('btn-next').textContent = info.mode === 'first-run' ? 'Inizia' : 'Chiudi';
  },
};

const validate = {
  key() {
    const key = $('key').value.trim();
    $('key').value = key;
    if (!key) {
      if (info.has_key) return true;
      return confirm('Non hai inserito una API key.\n\nContinuare comunque? Potrai accedere con «ant auth login» o aggiungere la chiave dalle Impostazioni.');
    }
    if (!/^sk-ant-\S{20,}$/.test(key)) {
      return confirm('La chiave non sembra una API key di Anthropic (di solito inizia con «sk-ant-»).\n\nUsarla comunque?');
    }
    return true;
  },
  avatar() {
    const name = $('name').value.trim().replace(/\s+/g, ' ');
    $('name').value = name;
    if (!NAME_RE.test(name)) {
      alert('Il nome deve avere da 1 a 20 caratteri e contenere solo lettere, spazi, apostrofi o trattini.');
      $('name').focus();
      return false;
    }
    if (radio('avatar') === 'custom' && !customModel) {
      alert('Scegli il file .vrm del tuo modello.');
      return false;
    }
    return true;
  },
  options() {
    if (!$('ha-enabled').checked) return true;
    const url = normalizeHaUrl($('ha-url').value);
    $('ha-url').value = url;
    $('ha-token').value = $('ha-token').value.trim();
    if (!/^https?:\/\/[^\s/]+/.test(url)) {
      alert("Scrivi l'indirizzo di Home Assistant, ad esempio http://homeassistant.local:8123");
      $('ha-url').focus();
      return false;
    }
    if (!$('ha-token').value && !info.has_ha_token) {
      alert('Incolla il token di accesso di Home Assistant (o togli la spunta).');
      $('ha-token').focus();
      return false;
    }
    return true;
  },
};

$('btn-next').addEventListener('click', async () => {
  const page = pages[index];
  if (page === 'done') {
    $('btn-next').disabled = true;
    await window.setup.finish();
    return;
  }
  if (page === 'progress') { // "Riprova" dopo un errore
    show();
    return;
  }
  if (validate[page] && !validate[page]()) return;
  index += 1;
  show();
});
$('btn-back').addEventListener('click', () => {
  if (index > 0) index -= 1;
  if (pages[index] === 'progress') index -= 1;
  show();
});
$('btn-cancel').addEventListener('click', () => {
  if (running && !confirm('La preparazione è in corso. Vuoi interromperla?')) return;
  window.close();
});

// ------------------------------------------------------------------ chiave

$('key-show').addEventListener('change', () => { $('key').type = $('key-show').checked ? 'text' : 'password'; });
$('btn-keys').addEventListener('click', () => window.setup.openKeysPage());
$('btn-verify').addEventListener('click', async () => {
  const key = $('key').value.trim();
  if (!key && !info.has_key) return setStatus($('key-status'), 'Inserisci prima la chiave.', false);
  setStatus($('key-status'), 'Verifico…');
  $('btn-verify').disabled = true;
  try {
    const r = await window.setup.verifyKey(key); // vuota = verifica quella salvata
    setStatus($('key-status'), r.message, r.ok);
  } catch (e) {
    setStatus($('key-status'), `Verifica non riuscita: ${e.message}`, false);
  } finally {
    $('btn-verify').disabled = false;
  }
});

// ------------------------------------------------------------------ avatar

function refreshAvatar() {
  const av = radio('avatar');
  const custom = av === 'custom';
  $('custom-row').classList.toggle('hidden', !custom);
  $('voice-pick').classList.toggle('hidden', !custom);
  $('voice-auto').textContent = custom ? 'Scegli la voce per il tuo modello:' : `${VOICE_LABEL[av]}: cambia in base all'avatar`;
  $('custom-path').textContent = customModel || 'nessun file scelto';
  $('model-custom').textContent = customModel ? customModel.split(/[\\/]/).pop() : 'file .vrm';
}
document.querySelectorAll('input[name=avatar]').forEach((r) => r.addEventListener('change', refreshAvatar));
$('btn-pick').addEventListener('click', async () => {
  try {
    const file = await window.setup.pickModel();
    if (file) {
      customModel = file;
      setRadio('avatar', 'custom');
      refreshAvatar();
    }
  } catch (e) {
    alert(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
});

// ------------------------------------------------------------------ Home Assistant

function normalizeHaUrl(value) {
  let url = value.trim().replace(/\/+$/, '');
  if (url && !/^[a-z]+:\/\//i.test(url)) url = 'http://' + url;
  return url.replace(/\/api$/, '');
}

function refreshHa() {
  $('ha-fields').classList.toggle('hidden', !$('ha-enabled').checked);
}

$('ha-enabled').addEventListener('change', () => {
  refreshHa();
  if ($('ha-enabled').checked && !$('ha-url').value) $('ha-url').focus();
});
$('ha-token-show').addEventListener('change', () => { $('ha-token').type = $('ha-token-show').checked ? 'text' : 'password'; });
$('btn-ha-verify').addEventListener('click', async () => {
  const url = normalizeHaUrl($('ha-url').value);
  const token = $('ha-token').value.trim();
  if (!url) return setStatus($('ha-status'), "Scrivi prima l'indirizzo.", false);
  if (!token && !info.has_ha_token) return setStatus($('ha-status'), 'Incolla prima il token.', false);
  $('ha-url').value = url;
  setStatus($('ha-status'), 'Verifico…');
  $('btn-ha-verify').disabled = true;
  try {
    const r = await window.setup.verifyHa({ url, token }); // token vuoto = quello salvato
    setStatus($('ha-status'), r.message, r.ok);
  } catch (e) {
    setStatus($('ha-status'), `Verifica non riuscita: ${e.message}`, false);
  } finally {
    $('btn-ha-verify').disabled = false;
  }
});

// ------------------------------------------------------------------ esecuzione

function log(text) {
  const el = $('log');
  el.textContent += text + '\n';
  el.scrollTop = el.scrollHeight;
}

let lastResult = null;
window.setup.onEvent((ev) => {
  if (ev.event === 'step') {
    $('step-title').textContent = `${ev.index + 1}/${ev.total}  ${ev.title}`;
    $('bar').max = ev.total;
    $('bar').value = ev.index;
    log(`== ${ev.title}`);
  } else if (ev.event === 'log') {
    log(ev.text);
  } else if (ev.event === 'error') {
    log(`ERRORE: ${ev.message}`);
    lastResult = ev;
  } else if (ev.event === 'done') {
    lastResult = ev;
  }
});

async function runSetup() {
  running = true;
  lastResult = null;
  $('log').textContent = '';
  $('step-title').classList.remove('bad');
  $('btn-next').disabled = true;
  const key = $('key').value.trim();
  const opts = {
    name: $('name').value.trim(),
    avatar: radio('avatar'),
    model: customModel,
    voice: voice(),
    autostart: $('autostart').checked,
  };
  if (key) opts.key = key;
  else if (!info.has_key) opts.key = '';
  opts.homeAssistant = { enabled: $('ha-enabled').checked, url: normalizeHaUrl($('ha-url').value) };
  const haToken = $('ha-token').value.trim();
  if (haToken) opts.homeAssistant.token = haToken;
  let ok = false;
  try {
    ok = (await window.setup.run(opts)).ok;
  } catch (e) {
    log(`ERRORE: ${e.message}`);
  }
  running = false;
  if (ok && lastResult?.event === 'done') {
    $('bar').value = $('bar').max;
    const k = lastResult.key || {};
    setStatus($('done-key'), `API key: ${k.message || ''}`, k.ok);
    const notes = [...(lastResult.notes || [])];
    if (k.ok === false) notes.push("Puoi correggere la chiave dopo: tasto destro sull'avatar → Impostazioni…");
    const ha = lastResult.home_assistant;
    if (ha) {
      notes.unshift(`Home Assistant: ${ha.message}`);
      if (!ha.ok) notes.push("Puoi correggere indirizzo e token di Home Assistant dalle Impostazioni.");
    }
    $('done-notes').replaceChildren(...notes.map((n) => Object.assign(document.createElement('li'), { textContent: n })));
    index += 1;
    show();
    return;
  }
  $('step-title').textContent = 'Non è andata a buon fine: controlla il registro, correggi e riprova.';
  $('step-title').classList.add('bad');
  $('btn-back').disabled = false;
  $('btn-next').disabled = false;
  $('btn-next').textContent = 'Riprova';
}

// ------------------------------------------------------------------ avvio

(async () => {
  try {
    info = await window.setup.info();
  } catch (e) {
    document.body.textContent = `Impossibile avviare la configurazione: ${e.message}`;
    return;
  }
  pages = info.mode === 'first-run'
    ? ['welcome', 'key', 'avatar', 'options', 'progress', 'done']
    : ['key', 'avatar', 'options', 'progress', 'done'];
  $('name').value = info.name || 'Sofia';
  $('model-female').textContent = info.avatars.female.model;
  $('model-male').textContent = info.avatars.male.model;
  setRadio('avatar', info.avatar);
  setRadio('voice', info.gender);
  if (info.avatar === 'custom') customModel = info.model;
  $('autostart').checked = info.autostart;
  $('ha-enabled').checked = !!info.ha_enabled;
  $('ha-url').value = info.ha_url || '';
  if (info.has_ha_token) {
    $('ha-saved').textContent = `C'è già un token salvato (${info.ha_token_hint}): lascia vuoto per tenerlo.`;
    $('ha-saved').classList.remove('hidden');
    $('ha-token').placeholder = `token salvato ${info.ha_token_hint}`;
  }
  refreshHa();
  if (info.has_key) {
    $('key-saved').textContent = `C'è già una chiave salvata (${info.key_hint}): lascia vuoto per tenerla.`;
    $('key-saved').classList.remove('hidden');
    $('key').placeholder = `chiave salvata ${info.key_hint}`;
  }
  show();
})();
