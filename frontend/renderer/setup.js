// Procedura guidata: primo avvio (benvenuto, cervello, avatar, opzioni) e Impostazioni.
const $ = (id) => document.getElementById(id);
const NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ' -]{0,19}$/;
const VOICE_LABEL = { female: 'Sara (femminile)', male: 'Nicola (maschile)' };
const PROVIDER_LABEL = { claude: 'Claude', openai: 'OpenAI', local: 'Modello locale' };

let info = null;
let pages = [];
let index = 0;
let customModel = '';
let running = false;
let openaiLoaded = false;
let localSearched = false;
let testedLocal = ''; // "url|modello" provato con successo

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
  brain() {
    refreshBrain();
  },
  avatar() {
    refreshAvatar();
  },
  options() {
    const name = $('name').value.trim();
    $('autostart-hint').textContent = `${name} si avvierà automaticamente quando accedi al computer.`;
    const av = radio('avatar');
    const avatar = av === 'custom' ? customModel.split(/[\\/]/).pop() : `${av === 'male' ? 'Maschio' : 'Femmina'} (${info.avatars[av].model})`;
    const rows = [['Nome', name], ['Avatar', avatar], ['Voce', VOICE_LABEL[voice()]], ['Cervello', brainSummary()]];
    rows.push(['Home Assistant', $('ha-enabled').checked ? $('ha-url').value.trim() || '(indirizzo mancante)' : 'no']);
    const cals = calendarList();
    rows.push(['Calendari', cals.length ? cals.map((c) => c.name).join(', ') : 'nessuno']);
    rows.push(['Rete di sofIA', $('net-enabled').checked ? `sì, come «${$('net-name').value.trim() || info.hostname}»` : 'no']);
    if (info.kiosk) {
      const mode = { entrambi: 'scheda e disegnato', grafico: 'disegnato', scheda: 'scheda' }[$('sky-mode').value];
      rows.push(['Meteo', mode]);
      rows.push(['Notte', $('sky-sleep').checked ? `a letto alle ${$('sky-time').value || '23:00'}` : 'resta sveglia']);
    }
    rows.push(['Password', $('pw-enabled').checked ? ($('pw1').value ? 'sì (nuova)' : 'sì') : 'no']);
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
  brain() {
    const p = provider();
    if (p === 'openai') return validateOpenai();
    if (p === 'local') return validateLocal();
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
    if (!checkCalendars()) return false;
    if (!checkPassword()) return false;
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
    document.body.classList.add('closing');
    await new Promise((r) => setTimeout(r, 220));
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
  closeWindow();
});

// ------------------------------------------------------------------ chiave

$('key-show').addEventListener('change', () => { $('key').type = $('key-show').checked ? 'text' : 'password'; });
$('btn-keys').addEventListener('click', () => window.setup.openKeysPage('claude'));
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

// ------------------------------------------------------------------ cervello: OpenAI e modello locale

const provider = () => radio('provider') || 'claude';
const errText = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function brainSummary() {
  const p = provider();
  if (p === 'openai') return `OpenAI · ${$('openai-model').value || '(nessun modello)'}`;
  if (p === 'local') return `Locale · ${$('local-model').value || '(nessun modello)'} · ${$('local-url').value.trim()}`;
  const key = $('key').value.trim();
  return 'Claude · ' + (key ? 'chiave …' + key.slice(-4) : info.has_key ? `chiave salvata (${info.key_hint})` : 'accesso con ant auth login');
}

function fillSelect(el, models, preferred) {
  const keep = preferred || el.value;
  el.replaceChildren(...models.map((m) => Object.assign(document.createElement('option'), { value: m, textContent: m })));
  if (models.includes(keep)) el.value = keep;
}

function refreshBrain() {
  const p = provider();
  for (const name of ['claude', 'openai', 'local']) $(`p-${name}`).classList.toggle('hidden', name !== p);
  if (p === 'openai' && !openaiLoaded && ($('openai-key').value.trim() || info.has_openai_key)) loadOpenai();
  if (p === 'local' && !localSearched) findLocal();
}
document.querySelectorAll('input[name=provider]').forEach((r) => r.addEventListener('change', refreshBrain));

async function loadOpenai() {
  const key = $('openai-key').value.trim();
  if (!key && !info.has_openai_key) return setStatus($('openai-status'), 'Inserisci prima la chiave.', false);
  setStatus($('openai-status'), 'Verifico e carico i modelli…');
  $('btn-openai-load').disabled = true;
  try {
    const r = await window.setup.listModels({ provider: 'openai', key }); // vuota = quella salvata
    setStatus($('openai-status'), r.message, r.ok);
    if (r.ok) {
      fillSelect($('openai-model'), r.models, $('openai-model').value || info.openai_model);
      openaiLoaded = true;
    }
  } catch (e) {
    setStatus($('openai-status'), `Verifica non riuscita: ${errText(e)}`, false);
  } finally {
    $('btn-openai-load').disabled = false;
  }
}

async function findLocal() {
  localSearched = true;
  setStatus($('local-status'), 'Cerco il server…');
  setStatus($('local-test'), '');
  $('btn-local-find').disabled = true;
  try {
    const r = await window.setup.listModels({ provider: 'local', url: $('local-url').value.trim() });
    setStatus($('local-status'), r.message, r.ok);
    if (r.url) $('local-url').value = r.url;
    if (r.ok) fillSelect($('local-model'), r.models, $('local-model').value || info.local_model);
  } catch (e) {
    setStatus($('local-status'), `Ricerca non riuscita: ${errText(e)}`, false);
  } finally {
    $('btn-local-find').disabled = false;
  }
}

async function testLocal() {
  const model = $('local-model').value;
  const url = $('local-url').value.trim();
  if (!model) return setStatus($('local-test'), 'Scegli prima un modello.', false);
  setStatus($('local-test'), 'Provo il modello… (la prima volta può volerci qualche minuto: lo carica in memoria)');
  $('btn-local-test').disabled = true;
  $('btn-next').disabled = true;
  try {
    const r = await window.setup.testModel({ provider: 'local', model, url });
    setStatus($('local-test'), r.message, r.ok);
    testedLocal = r.ok ? `${url}|${model}` : '';
  } catch (e) {
    setStatus($('local-test'), `Prova non riuscita: ${errText(e)}`, false);
  } finally {
    $('btn-local-test').disabled = false;
    $('btn-next').disabled = false;
  }
}

function validateOpenai() {
  $('openai-key').value = $('openai-key').value.trim();
  const key = $('openai-key').value;
  if (!key && !info.has_openai_key) {
    alert('Inserisci la API key di OpenAI.');
    $('openai-key').focus();
    return false;
  }
  if (key && !/^sk-\S{16,}$/.test(key)) {
    if (!confirm('La chiave non sembra una API key di OpenAI (di solito inizia con «sk-»).\n\nUsarla comunque?')) return false;
  }
  if (!$('openai-model').value) {
    alert('Premi «Verifica e carica i modelli» e scegli un modello.');
    return false;
  }
  return true;
}

function validateLocal() {
  const url = $('local-url').value.trim();
  const model = $('local-model').value;
  if (!url || !model) {
    alert('Premi «Cerca» per trovare il server e scegli un modello.');
    return false;
  }
  const unchanged = info.provider === 'local' && model === info.local_model && url === info.local_url;
  if (!unchanged && testedLocal !== `${url}|${model}`) {
    return confirm('Non hai ancora provato questo modello: se non sa usare gli strumenti, l\'assistente non potrà agire sul PC.\n\nContinuare comunque?');
  }
  return true;
}

$('openai-key-show').addEventListener('change', () => { $('openai-key').type = $('openai-key-show').checked ? 'text' : 'password'; });
$('btn-openai-keys').addEventListener('click', () => window.setup.openKeysPage('openai'));
$('btn-openai-load').addEventListener('click', loadOpenai);
$('openai-key').addEventListener('change', () => { openaiLoaded = false; });
$('btn-local-find').addEventListener('click', findLocal);
$('btn-local-test').addEventListener('click', testLocal);
$('local-model').addEventListener('change', () => setStatus($('local-test'), ''));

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
  if (ev.event === 'phone-value') {
    window.Tastiera?.phoneValue(ev.value);
  } else if (ev.event === 'phone-closed') {
    window.Tastiera?.phoneClosed();
  } else if (ev.event === 'step') {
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
  const p = provider();
  if (p === 'claude') {
    if (key) opts.key = key;
    else if (!info.has_key) opts.key = '';
  }
  opts.brain = { provider: p };
  if (p === 'openai') {
    opts.brain.model = $('openai-model').value;
    const okey = $('openai-key').value.trim();
    if (okey) opts.brain.key = okey; // assente = mantieni quella salvata
  } else if (p === 'local') {
    opts.brain.model = $('local-model').value;
    opts.brain.url = $('local-url').value.trim();
  }
  opts.calendars = calendarList();
  opts.network = { enabled: $('net-enabled').checked, name: $('net-name').value.trim(), code: $('net-code').value.trim() };
  opts.homeAssistant = { enabled: $('ha-enabled').checked, url: normalizeHaUrl($('ha-url').value) };
  const haToken = $('ha-token').value.trim();
  if (haToken) opts.homeAssistant.token = haToken;
  if (info.kiosk) opts.kioskPrefs = { meteo: $('sky-mode').value, nanna: $('sky-sleep').checked, ora: $('sky-time').value || '23:00' };
  opts.password = { enabled: $('pw-enabled').checked };
  if ($('pw-enabled').checked && $('pw1').value) opts.password.value = $('pw1').value;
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
    setStatus($('done-key'), `${PROVIDER_LABEL[provider()]}: ${k.message || ''}`, k.ok);
    const notes = [...(lastResult.notes || [])];
    if (k.ok === false) notes.push("Puoi correggere il cervello dopo: tasto destro sull'avatar → Impostazioni…");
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

// ------------------------------------------------------------------ calendari

function addCalendarRow(name = '', url = '') {
  const row = document.createElement('div');
  row.className = 'row cal-row';
  const n = document.createElement('input');
  n.type = 'text';
  n.placeholder = 'Di chi (es. Mario)';
  n.className = 'cal-name';
  n.value = name;
  const u = document.createElement('input');
  u.type = 'password'; // è un indirizzo segreto
  u.placeholder = 'https://…/basic.ics oppure …@group.calendar.google.com';
  u.className = 'cal-url';
  u.spellcheck = false;
  u.autocomplete = 'off';
  u.value = url;
  u.addEventListener('focus', () => (u.type = 'text'));
  u.addEventListener('blur', () => (u.type = 'password'));
  const del = document.createElement('button');
  del.type = 'button';
  del.textContent = '✕';
  del.title = 'Togli';
  del.addEventListener('click', () => row.remove());
  row.append(n, u, del);
  $('cal-rows').appendChild(row);
  return n;
}

function calendarList() {
  return [...document.querySelectorAll('.cal-row')]
    .map((r) => ({ name: r.querySelector('.cal-name').value.trim(), url: r.querySelector('.cal-url').value.trim() }))
    .filter((c) => c.url);
}

function checkCalendars() {
  const bad = calendarList().find((c) => !/^((https?|webcal):\/\/\S+|[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+)$/i.test(c.url) || !c.name);
  $('cal-error').textContent = bad ? `Calendario «${bad.name || bad.url}»: servono il nome e un indirizzo https:// (o l'ID di un calendario Google)` : '';
  $('cal-error').classList.toggle('hidden', !bad);
  return !bad;
}

$('btn-cal-add').addEventListener('click', () => addCalendarRow().focus());

// ------------------------------------------------------------------ rete di sofIA

function newNetworkCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint32Array(12));
  const chars = [...r].map((n) => alphabet[n % alphabet.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

$('net-enabled').addEventListener('change', () => {
  $('net-fields').classList.toggle('hidden', !$('net-enabled').checked);
  if ($('net-enabled').checked && !$('net-code').value) $('net-code').value = newNetworkCode();
});
$('btn-net-new').addEventListener('click', () => {
  if ($('net-code').value && !confirm('Con un nuovo codice le altre sofIA non vedranno più questa finché non lo scrivi anche lì. Continuo?')) return;
  $('net-code').value = newNetworkCode();
});

// ------------------------------------------------------------------ password delle Impostazioni

$('sky-sleep').addEventListener('change', () => $('sky-time-row').classList.toggle('hidden', !$('sky-sleep').checked));
$('pw-enabled').addEventListener('change', () => {
  $('pw-fields').classList.toggle('hidden', !$('pw-enabled').checked);
  if ($('pw-enabled').checked && !info.has_password) $('pw1').focus();
  enter.options(); // riepilogo
});

function checkPassword() {
  const a = $('pw1').value, b = $('pw2').value;
  let err = '';
  if ($('pw-enabled').checked && (a || b || !info.has_password)) {
    if (a.length < 4) err = 'La password deve avere almeno 4 caratteri.';
    else if (a !== b) err = 'Le due password non sono uguali: riscrivile.';
  }
  $('pw-error').textContent = err;
  $('pw-error').classList.toggle('hidden', !err);
  if (err) { $('pw2').value = ''; $('pw1').focus(); }
  return !err;
}

// Finestra bloccata: chiede la password e si sblocca (main.js la controlla e solo dopo risponde al resto).
function unlock(kiosk) {
  return new Promise((resolve) => {
    if (kiosk) window.Tastiera.init({});
    $('lock').classList.remove('hidden');
    $('lock-pw').focus();
    $('lock-cancel').onclick = () => closeWindow();
    $('lock-form').onsubmit = async (e) => {
      e.preventDefault();
      $('lock-ok').disabled = true;
      const ok = await window.setup.unlock($('lock-pw').value);
      $('lock-ok').disabled = false;
      if (!ok) {
        $('lock-error').textContent = 'Password sbagliata.';
        $('lock-pw').value = '';
        $('lock-form').classList.remove('shake');
        void $('lock-form').offsetWidth;
        $('lock-form').classList.add('shake');
        $('lock-pw').focus();
        return;
      }
      $('lock-pw').blur();
      $('lock').classList.add('leaving');
      setTimeout(() => { $('lock').classList.add('hidden'); document.body.classList.add('reopen'); resolve(); }, 250);
    };
  });
}

// Chiusura con dissolvenza (la apertura è un'animazione CSS).
function closeWindow() {
  document.body.classList.add('closing');
  setTimeout(() => window.close(), 220);
}

// Non riesce a leggere le impostazioni (es. sofIA si sta aggiornando): scheda con Riprova e Chiudi.
function showStartError(e) {
  const msg = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const box = document.createElement('div');
  box.id = 'setup-error';
  box.innerHTML = '<div class="lock-card"><div class="lock-icon">⚠️</div><h1>Non riesco ad aprire le Impostazioni</h1>'
    + '<p class="hint"></p><div class="row"><button type="button" class="se-close">Chiudi</button>'
    + '<span class="spacer"></span><button type="button" class="accent se-retry">Riprova</button></div></div>';
  box.querySelector('.hint').textContent = /protette/.test(msg)
    ? 'La password non è stata accettata.'
    : `Forse sofIA si sta aggiornando: riprova fra qualche secondo. (${msg.slice(0, 160)})`;
  box.querySelector('.se-close').onclick = () => closeWindow();
  box.querySelector('.se-retry').onclick = () => location.reload();
  document.body.append(box);
}

// ------------------------------------------------------------------ avvio

window.chiudiDaSolo({ canClose: () => !running, close: () => closeWindow() });

(async () => {
  try {
    const lock = await window.setup.lockState();
    if (lock.locked) await unlock(lock.kiosk);
    info = await window.setup.info();
  } catch (e) {
    showStartError(e);
    return;
  }
  // Chiosco (solo touch): tastiera a schermo, e le chiavi lunghe si possono mandare dal telefono.
  if (info.kiosk) {
    window.Tastiera.init({ phone: { start: (o) => window.setup.phoneStart(o), stop: () => window.setup.phoneStop() } });
  }
  pages = info.mode === 'first-run'
    ? ['welcome', 'brain', 'avatar', 'options', 'progress', 'done']
    : ['brain', 'avatar', 'options', 'progress', 'done'];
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
  for (const c of info.calendars || []) addCalendarRow(c.name, c.url);
  $('net-enabled').checked = !!info.network_enabled;
  $('net-name').value = info.network_name || '';
  $('net-name').placeholder = info.hostname || '';
  $('net-code').value = info.network_code || '';
  $('net-fields').classList.toggle('hidden', !$('net-enabled').checked);
  $('pw-enabled').checked = !!info.has_password;
  if (info.kiosk && info.kiosk_prefs) {
    $('kiosk-sky').classList.remove('hidden');
    $('sky-mode').value = info.kiosk_prefs.meteo;
    $('sky-sleep').checked = info.kiosk_prefs.nanna;
    $('sky-time').value = info.kiosk_prefs.ora;
    $('sky-time-row').classList.toggle('hidden', !info.kiosk_prefs.nanna);
  }
  $('pw-saved').classList.toggle('hidden', !info.has_password);
  $('pw-fields').classList.toggle('hidden', !info.has_password);
  setRadio('provider', info.provider || 'claude');
  $('local-url').value = info.local_url || '';
  if (info.openai_model) fillSelect($('openai-model'), [info.openai_model]);
  if (info.local_model) fillSelect($('local-model'), [info.local_model]);
  if (info.has_openai_key) {
    $('openai-saved').textContent = `C'è già una chiave salvata (${info.openai_key_hint}): lascia vuoto per tenerla.`;
    $('openai-saved').classList.remove('hidden');
    $('openai-key').placeholder = `chiave salvata ${info.openai_key_hint}`;
  }
  if (info.has_key) {
    $('key-saved').textContent = `C'è già una chiave salvata (${info.key_hint}): lascia vuoto per tenerla.`;
    $('key-saved').classList.remove('hidden');
    $('key').placeholder = `chiave salvata ${info.key_hint}`;
  }
  show();
})();
