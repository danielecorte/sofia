"""Profilo dell'assistente: nome, avatar, voce, chiave API (solo libreria standard).

Usato dalla procedura guidata dell'app (tramite `python -m sofia setup`) e dall'installer
da sorgenti. Modifica config.yaml riga per riga, così i commenti restano.
"""
from __future__ import annotations

import re
import shutil
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Callable

from .paths import AVATAR_DIR, CONFIG_FILE, ENV_FILE, EXAMPLE_CONFIG, INSTALLED, MODELS_DIR

Log = Callable[[str], None]

# Modelli d'esempio di VRoid Studio, liberamente utilizzabili e ridistribuibili
# (https://opengameart.org/content/vroid-studio-cc0-models).
AVATARS = {
    "female": {
        "label": "Femmina",
        "model": "Sendagaya Shino",
        "file": "sendagaya_shino.vrm",
        "url": "https://opengameart.org/sites/default/files/sendagaya_shino.zip",
    },
    "male": {
        "label": "Maschio",
        "model": "Sakurada Fumiriya",
        "file": "sakurada_fumiriya.vrm",
        "url": "https://opengameart.org/sites/default/files/sakurada_fumiriya.zip",
    },
}
VOICES = {
    "female": {"kokoro": "if_sara", "piper": "it_IT-paola-medium", "label": "Sara (femminile)"},
    "male": {"kokoro": "im_nicola", "piper": "it_IT-riccardo-x_low", "label": "Nicola (maschile)"},
}
PERSONAS = {
    "female": (
        "Sei una ragazza anime allegra, gentile e un po' scherzosa che vive sul desktop "
        "dell'utente e lo aiuta con il computer. Parli in modo naturale e affettuoso, "
        "e a volte esageri con l'esuberanza."
    ),
    "male": (
        "Sei un ragazzo anime allegro, gentile e un po' scherzoso che vive sul desktop "
        "dell'utente e lo aiuta con il computer. Parli in modo naturale e cordiale, "
        "e a volte esageri con l'entusiasmo."
    ),
}
# Personalità predefinite riconosciute (anche quella di config.example.yaml): solo queste vengono
# sostituite quando cambia il genere; una personalità scritta dall'utente resta com'è.
KNOWN_PERSONAS = {
    "female": [PERSONAS["female"],
               "Sei una ragazza anime allegra, gentile e un po' scherzosa che vive sul desktop "
               "dell'utente e lo aiuta con il computer. Parli in modo naturale e affettuoso, ma senza esagerare."],
    "male": [PERSONAS["male"]],
}
NAME_RE = re.compile(r"^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ' -]{0,19}$")
PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/it/it_IT"
KOKORO_BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
KOKORO_FILES = ("kokoro-v1.0.int8.onnx", "voices-v1.0.bin")


def valid_name(name: str) -> bool:
    return bool(NAME_RE.match(name))


# =========================================================== chiave API (.env)

def read_env(name: str) -> str:
    try:
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith(name + "="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return ""


def write_env(name: str, value: str) -> None:
    lines = []
    if ENV_FILE.exists():
        lines = [l for l in ENV_FILE.read_text(encoding="utf-8").splitlines()
                 if not l.strip().startswith(name + "=")]
    if not lines:
        lines = ["# Chiavi segrete di sofIA: non condividere questo file."]
    if value:
        lines.append(f"{name}={value}")
    ENV_FILE.parent.mkdir(parents=True, exist_ok=True)
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
    try:
        ENV_FILE.chmod(0o600)
    except OSError:
        pass


def read_key() -> str:
    return read_env("ANTHROPIC_API_KEY")


def write_key(key: str) -> None:
    write_env("ANTHROPIC_API_KEY", key)


def looks_like_key(key: str) -> bool:
    return key.startswith("sk-ant-") and len(key) >= 30 and not any(c.isspace() for c in key)


def verify_key(key: str) -> tuple[bool | None, str]:
    """True = valida, False = rifiutata, None = impossibile verificare adesso. Richiede l'SDK anthropic."""
    import anthropic

    try:
        anthropic.Anthropic(api_key=key, max_retries=1, timeout=20).models.list(limit=1)
    except anthropic.AuthenticationError:
        return False, "La chiave non è valida (rifiutata da Anthropic)."
    except anthropic.PermissionDeniedError:
        return False, "La chiave non ha i permessi necessari."
    except anthropic.APIStatusError as e:
        return None, f"Anthropic ha risposto con un errore ({e.status_code}): riprova più tardi."
    except anthropic.APIConnectionError:
        return None, "Non riesco a contattare Anthropic: controlla la connessione."
    return True, "Chiave valida."


# =========================================================== cervello: OpenAI e modelli locali

PROVIDERS = ("claude", "openai", "local")
OPENAI_KEY_ENV = "OPENAI_API_KEY"
# Server locali compatibili con l'API di OpenAI, sulle porte standard.
LOCAL_SERVERS = (("Ollama", "http://localhost:11434/v1"), ("LM Studio", "http://localhost:1234/v1"))
# Modelli di OpenAI che non servono per conversare (audio, immagini, embedding, ...).
_OPENAI_SKIP = ("audio", "realtime", "transcribe", "tts", "image", "search", "embedding", "moderation",
                "instruct", "dall-e", "whisper", "davinci", "babbage", "codex", "computer-use", "deep-research", "sora")


def looks_like_openai_key(key: str) -> bool:
    return key.startswith("sk-") and not key.startswith("sk-ant-") and len(key) >= 20 and not any(c.isspace() for c in key)


def _openai_error(e: Exception, who: str) -> tuple[bool | None, str]:
    import openai

    if isinstance(e, openai.AuthenticationError):
        return False, "La chiave non è valida (rifiutata da OpenAI)." if who == "OpenAI" else f"{who} rifiuta l'accesso."
    if isinstance(e, openai.PermissionDeniedError):
        return False, "La chiave non ha i permessi necessari."
    if isinstance(e, openai.APITimeoutError):
        return None, f"{who} non ha risposto in tempo."
    if isinstance(e, openai.APIConnectionError):
        return None, ("Non riesco a contattare OpenAI: controlla la connessione." if who == "OpenAI"
                      else f"Nessun server all'indirizzo indicato: {who} è acceso?")
    if isinstance(e, openai.APIStatusError):
        return None, f"{who} ha risposto con un errore ({e.status_code}): {str(e.message)[:200]}"
    return None, f"Errore: {e}"

def _sort_openai_models(models: list) -> list[str]:

    ids = [m for m in models if re.match(r"^(gpt-|chatgpt-|o\d)", m.id) and not any(s in m.id for s in _OPENAI_SKIP)]
    dated = lambda m: bool(re.search(r"-\d{4}-\d{2}-\d{2}$", m.id))  # noqa: E731  (snapshot con la data: in fondo)
    ids.sort(key=lambda m: (dated(m), -(getattr(m, "created", 0) or 0), m.id))
    return [m.id for m in ids]


def list_models(provider: str, key: str = "", url: str = "") -> dict:
    """Modelli disponibili. Locale: prova l'indirizzo dato e poi le porte standard di Ollama e LM Studio."""
    from .llm import openai_client

    if provider == "openai":
        key = key or read_env(OPENAI_KEY_ENV)
        if not key:
            return {"ok": False, "message": "Inserisci prima la chiave di OpenAI.", "models": []}
        try:
            models = _sort_openai_models(list(openai_client("openai", key=key, timeout=20).models.list()))
        except Exception as e:  # noqa: BLE001
            ok, msg = _openai_error(e, "OpenAI")
            return {"ok": ok, "message": msg, "models": []}
        if not models:
            return {"ok": False, "message": "La chiave funziona, ma l'account non ha modelli per conversare.", "models": []}
        return {"ok": True, "message": f"Chiave valida: {_n_models(models)} disponibili.", "models": models}

    if provider != "local":
        return {"ok": False, "message": "Cervello sconosciuto.", "models": []}
    candidates = []
    if url.strip():
        candidates.append(("il server", normalize_local_url(url)))
    candidates += [c for c in LOCAL_SERVERS if c[1] not in (u for _, u in candidates)]
    last = "Nessun server trovato: avvia Ollama o LM Studio (in LM Studio: scheda Developer → Start Server)."
    for name, u in candidates:
        try:
            found = list(openai_client("local", url=u, timeout=4).models.list())
        except Exception as e:  # noqa: BLE001
            if url.strip() and u == candidates[0][1]:
                last = _openai_error(e, "Il server")[1]
            continue
        models = sorted(m.id for m in found if "embed" not in m.id.lower())
        if not models:
            return {"ok": False, "url": u, "models": [],
                    "message": f"{name if name != 'il server' else 'Il server'} risponde ma non ha modelli: "
                               "scaricane uno (es. «ollama pull» seguito dal nome del modello)."}
        label = name if name != "il server" else u
        return {"ok": True, "url": u, "models": models, "message": f"Trovato {label}: {_n_models(models)}."}
    return {"ok": False, "message": last, "models": []}


def _n_models(models: list) -> str:
    return "1 modello" if len(models) == 1 else f"{len(models)} modelli"


def normalize_local_url(url: str) -> str:
    url = url.strip().rstrip("/")
    if url and "://" not in url:
        url = "http://" + url
    if url and not url.endswith("/v1"):
        url += "/v1"
    return url


def test_model(provider: str, model: str, key: str = "", url: str = "") -> tuple[bool | None, str]:
    """Prova vera: una domanda che si risolve solo con uno strumento. Così si vede se il modello li sa usare."""
    from .llm import openai_client

    if not model:
        return False, "Scegli prima un modello."
    key = key or (read_env(OPENAI_KEY_ENV) if provider == "openai" else "")
    client = openai_client(provider, key=key, url=normalize_local_url(url) if provider == "local" else None,
                           timeout=300)
    tool = {"type": "function", "function": {
        "name": "imposta_timer",
        "description": "Imposta un timer.",
        "parameters": {"type": "object", "properties": {"minuti": {"type": "integer"}}, "required": ["minuti"]},
    }}
    t0 = time.monotonic()
    try:
        r = client.chat.completions.create(
            model=model, tools=[tool],
            messages=[{"role": "system", "content": "Sei un assistente vocale. Usa gli strumenti quando servono."},
                      {"role": "user", "content": "Mettimi un timer di 5 minuti."}],
        )
    except Exception as e:  # noqa: BLE001
        text = str(getattr(e, "message", e)).lower()
        if "tool" in text and "support" in text:
            return False, "Questo modello non supporta gli strumenti: scegline un altro (es. qwen, llama 3.1+, mistral)."
        return _openai_error(e, "OpenAI" if provider == "openai" else "Il server")
    secs = time.monotonic() - t0
    msg = r.choices[0].message if r.choices else None
    calls = (msg.tool_calls or []) if msg else []
    if not calls or calls[0].function.name != "imposta_timer":
        return False, ("Il modello risponde ma non usa gli strumenti: non potrebbe agire sul PC. "
                       "Scegline uno più capace (es. qwen, llama 3.1+, mistral).")
    slow = (" È lento: su questo PC le risposte arriveranno con ritardo (con una GPU va molto meglio)."
            if secs > 20 else "")
    return True, f"Funziona: sa usare gli strumenti (risposta in {secs:.0f} s).{slow}"


def apply_brain(provider: str, model: str = "", url: str = "", key: str | None = None) -> None:
    """Scrive il cervello scelto in config.yaml; la chiave di OpenAI va nel file .env."""
    text = config_text()
    text = set_scalar(text, "llm", "provider", _yaml_str(provider))
    if provider == "openai":
        text = set_scalar(text, "llm", "openai_model", _yaml_str(model), after="web_search")
    elif provider == "local":
        text = set_scalar(text, "llm", "local_url", _yaml_str(normalize_local_url(url)), after="web_search")
        text = set_scalar(text, "llm", "local_model", _yaml_str(model), after="local_url")
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(text, encoding="utf-8")
    if key is not None:
        write_env(OPENAI_KEY_ENV, key.strip())


def verify_brain() -> tuple[bool | None, str]:
    """Controllo finale della procedura guidata, sul cervello salvato."""
    text = config_text()
    provider = get_scalar(text, "llm", "provider") or "claude"
    if provider == "claude":
        key = read_key()
        return verify_key(key) if key else (None, "Nessuna chiave: accedi con «ant auth login».")
    if provider == "openai":
        r = list_models("openai")
        model = get_scalar(text, "llm", "openai_model") or ""
        if r["ok"] and model not in r["models"]:
            return False, f"Il modello {model or '(nessuno)'} non è tra quelli del tuo account."
        return r["ok"], r["message"] if not r["ok"] else f"OpenAI pronto ({model})."
    r = list_models("local", url=get_scalar(text, "llm", "local_url") or "")
    model = get_scalar(text, "llm", "local_model") or ""
    if not r["ok"]:
        return None, r["message"] + " Avvialo prima di parlare con l'assistente."
    if model not in r["models"]:
        return False, f"Il modello {model or '(nessuno)'} non c'è più sul server: sceglilo di nuovo."
    return True, f"Modello locale pronto ({model})."


# =========================================================== config.yaml (modifiche riga per riga)

def _section_span(text: str, section: str) -> tuple[int, int]:
    """Inizio e fine (esclusa) della sezione YAML di primo livello `section:`."""
    m = re.search(rf"^{re.escape(section)}:[^\n]*\n", text, re.M)
    if not m:
        raise ValueError(f"sezione {section} non trovata in config.yaml")
    end = re.search(r"^\S", text[m.end():], re.M)
    return m.end(), (m.end() + end.start()) if end else len(text)


def _yaml_str(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def set_scalar(text: str, section: str, key: str, value: str, after: str | None = None) -> str:
    """Imposta `  key: value` nella sezione, conservando il commento in fondo alla riga.
    Se la chiave manca la aggiunge dopo la chiave `after` (o in cima alla sezione)."""
    start, end = _section_span(text, section)
    body = text[start:end]
    pat = re.compile(rf"^(  {re.escape(key)}:[ \t]*)([^#\n]*?)([ \t]*#[^\n]*)?$", re.M)
    m = pat.search(body)
    if m:
        comment = m.group(3) or ""
        if comment:  # tiene il commento nella stessa colonna, se c'è spazio
            col = len(m.group(1)) + len(m.group(2)) + len(comment) - len(comment.lstrip())
            comment = " " * max(1, col - len(m.group(1)) - len(value)) + comment.lstrip()
        body = body[:m.start()] + m.group(1) + value + comment + body[m.end():]
    else:
        line = f"  {key}: {value}\n"
        a = re.search(rf"^  {re.escape(after)}:[^\n]*\n", body, re.M) if after else None
        pos = a.end() if a else 0
        body = body[:pos] + line + body[pos:]
    return text[:start] + body + text[end:]


def get_scalar(text: str, section: str, key: str) -> str | None:
    try:
        start, end = _section_span(text, section)
    except ValueError:
        return None
    m = re.search(rf"^  {re.escape(key)}:[ \t]*([^#\n]*)", text[start:end], re.M)
    return m.group(1).strip().strip('"').strip("'") if m else None


def _persona_span(text: str) -> tuple[int, int] | None:
    start, end = _section_span(text, "assistant")
    m = re.search(r"^  persona:[ \t]*[>|][^\n]*\n((?:    [^\n]*\n|[ \t]*\n)*)", text[start:end], re.M)
    if not m:
        return None
    return start + m.start(1), start + m.end(1)


def get_persona(text: str) -> str:
    span = _persona_span(text)
    return " ".join(text[span[0]:span[1]].split()) if span else ""


def set_persona(text: str, persona: str) -> str:
    span = _persona_span(text)
    if not span:
        return text
    lines, cur = [], ""
    for w in persona.split():
        if cur and len(cur) + 1 + len(w) > 84:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        lines.append(cur)
    return text[:span[0]] + "".join(f"    {l}\n" for l in lines) + text[span[1]:]


def ensure_section(text: str, section: str, body: str) -> str:
    """Aggiunge in fondo la sezione `section:` (con `body` già indentato) se manca."""
    if re.search(rf"^{re.escape(section)}:", text, re.M):
        return text
    return text.rstrip("\n") + f"\n\n{section}:\n{body}"


def config_text() -> str:
    if CONFIG_FILE.exists():
        return CONFIG_FILE.read_text(encoding="utf-8")
    return EXAMPLE_CONFIG.read_text(encoding="utf-8")


def apply_profile(name: str, gender: str) -> list[str]:
    """Scrive nome, genere, personalità, wake word e voce in config.yaml. Restituisce note per l'utente."""
    notes = []
    text = config_text()
    text = set_scalar(text, "assistant", "name", _yaml_str(name))
    text = set_scalar(text, "assistant", "gender", _yaml_str(gender), after="name")
    current = get_persona(text)
    known = {g: [" ".join(p.split()) for p in ps] for g, ps in KNOWN_PERSONAS.items()}
    if current in known[gender]:
        pass  # già del genere giusto
    elif not current or any(current in ps for ps in known.values()):
        text = set_persona(text, PERSONAS[gender])
    else:
        notes.append("Hai una personalità personalizzata in config.yaml: l'ho lasciata com'è.")
    text = set_scalar(text, "wake_word", "words", "[" + _yaml_str(name.lower()) + "]")
    v = VOICES[gender]
    text = set_scalar(text, "tts", "kokoro_voice", _yaml_str(v["kokoro"]))
    text = set_scalar(text, "tts", "voice", _yaml_str(f"models/piper/{v['piper']}.onnx"))
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(text, encoding="utf-8")
    return notes


# =========================================================== Home Assistant

HA_SECTION = (
    '  url: ""                      # es. "http://homeassistant.local:8123"\n'
    '  token_env: "HOME_ASSISTANT_TOKEN"      # il token sta in questa variabile (o nel file .env)\n'
    "  verify_ssl: true             # false se usi https con un certificato autofirmato\n"
)


def ha_token_env(text: str | None = None) -> str:
    return get_scalar(text or config_text(), "home_assistant", "token_env") or "HOME_ASSISTANT_TOKEN"


def apply_home_assistant(enabled: bool, url: str, token: str | None) -> None:
    """Attiva o disattiva Home Assistant in config.yaml; il token va nel file .env."""
    from .homeassistant import normalize_url

    text = ensure_section(config_text(), "home_assistant", HA_SECTION)
    text = set_scalar(text, "tools", "home_assistant", "true" if enabled else "false", after="email")
    if enabled or url:
        text = set_scalar(text, "home_assistant", "url", _yaml_str(normalize_url(url)))
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(text, encoding="utf-8")
    if token is not None:
        write_env(ha_token_env(text), token.strip())


# =========================================================== rete di sofIA

NETWORK_SECTION = (
    "  enabled: false\n"
    '  device_name: ""              # come si chiama questa sofIA per le altre (vuoto = nome del computer)\n'
    "  port: 8766\n"
)


def apply_network(enabled: bool, device_name: str, code: str | None) -> None:
    """Rete di sofIA in config.yaml; il codice della casa va nel file .env."""
    from .network import KEY_ENV

    text = ensure_section(config_text(), "network", NETWORK_SECTION)
    text = set_scalar(text, "network", "enabled", "true" if enabled else "false")
    text = set_scalar(text, "network", "device_name", _yaml_str(" ".join(device_name.split())[:40]), after="enabled")
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(text, encoding="utf-8")
    if code is not None:
        write_env(KEY_ENV, code.strip().upper())


FAMILY_SECTION = (
    "  enabled: true                # riconosce le persone di casa; a chi non conosce chiede il nome\n"
    "  voice: true                  # dalla voce\n"
    "  camera: false                # dal volto con la webcam (si accende anche dal menu dell'avatar)\n"
    "  camera_device: 0\n"
)


def apply_camera(enabled: bool) -> None:
    """Webcam accesa o spenta (dal menu dell'avatar), in config.yaml."""
    text = ensure_section(config_text(), "family", FAMILY_SECTION)
    text = set_scalar(text, "family", "camera", "true" if enabled else "false", after="voice")
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(text, encoding="utf-8")


def verify_home_assistant(url: str, token: str) -> tuple[bool, str]:
    from .homeassistant import HomeAssistant, normalize_url, valid_url

    url = normalize_url(url)
    if not valid_url(url):
        return False, "Indirizzo non valido: ad esempio http://homeassistant.local:8123"
    if not token:
        return False, "Manca il token di accesso."
    verify = (get_scalar(config_text(), "home_assistant", "verify_ssl") or "true").lower() != "false"
    return HomeAssistant(url, token, verify_ssl=verify).check()


# =========================================================== download

def download(url: str, dest: Path, log: Log) -> None:
    if dest.exists():
        log(f"già presente: {dest.name}")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    log(f"scarico {dest.name}")
    req = urllib.request.Request(url, headers={"User-Agent": "sofia-installer"})
    with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length", 0))
        done, last = 0, -10
        while chunk := r.read(1 << 16):
            f.write(chunk)
            done += len(chunk)
            pct = done * 100 // total if total else 0
            if total and pct >= last + 10:
                log(f"  {pct}% di {max(1, total >> 20)} MB")
                last = pct
    tmp.replace(dest)


def download_voices(gender: str, log: Log, kokoro: bool = True) -> None:
    """Voce Piper del genere scelto e (una volta sola) Kokoro, che contiene tutte le voci."""
    name = VOICES[gender]["piper"]
    _lang, speaker, quality = name.split("-", 2)
    for ext in (".onnx", ".onnx.json"):
        download(f"{PIPER_BASE}/{speaker}/{quality}/{name}{ext}?download=true", MODELS_DIR / "piper" / f"{name}{ext}", log)
    if kokoro:
        for f in KOKORO_FILES:
            download(f"{KOKORO_BASE}/{f}", MODELS_DIR / "kokoro" / f, log)


# =========================================================== avatar

def is_vrm(path: Path) -> bool:
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"glTF"
    except OSError:
        return False


def current_model() -> Path | None:
    try:
        files = sorted(p for p in AVATAR_DIR.iterdir() if p.suffix.lower() == ".vrm")
    except OSError:
        return None
    return files[0] if files else None


def current_avatar_kind(model: Path | None) -> str | None:
    if model is None:
        return None
    for kind, a in AVATARS.items():
        if model.name == a["file"]:
            return kind
    return "custom"


def fetch_stock_avatar(kind: str, log: Log) -> Path:
    info = AVATARS[kind]
    cache = MODELS_DIR / "avatar"
    dest = cache / info["file"]
    if dest.exists() and is_vrm(dest):
        log(f"{info['model']}: già scaricato")
        return dest
    local = AVATAR_DIR / info["file"]
    for candidate in (local, local.with_name(local.name + ".bak")):
        if candidate.exists() and is_vrm(candidate):  # già sul PC: niente download
            cache.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(candidate, dest)
            return dest
    zpath = cache / (info["file"] + ".zip")
    download(info["url"], zpath, log)
    with zipfile.ZipFile(zpath) as z:
        names = [n for n in z.namelist() if n.lower().endswith(".vrm")]
        if not names:
            raise RuntimeError("l'archivio non contiene un file .vrm")
        with z.open(names[0]) as src, open(dest, "wb") as out:
            shutil.copyfileobj(src, out)
    zpath.unlink(missing_ok=True)
    if not is_vrm(dest):
        dest.unlink(missing_ok=True)
        raise RuntimeError("il file scaricato non è un modello VRM valido")
    return dest


def install_model(src: Path, log: Log) -> Path:
    """Rende `src` il modello dell'avatar (come quando lo trascini sulla finestra)."""
    if not is_vrm(src):
        raise RuntimeError(f"{src.name} non è un modello VRM valido")
    AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    dest = AVATAR_DIR / src.name
    same = dest.exists() and src.resolve() == dest.resolve()
    for f in AVATAR_DIR.iterdir():
        if f.suffix.lower() == ".vrm" and f.resolve() != dest.resolve():
            f.replace(f.with_name(f.name + ".bak"))
    if same:
        log(f"{src.name} è già l'avatar in uso")
    else:
        shutil.copyfile(src, dest)
        log(f"avatar impostato: {dest.name}")
    return dest


def _calendar_sources() -> list[dict]:
    from .calendars import load_sources

    return load_sources()


def read_profile() -> dict:
    """Le scelte attuali, per precompilare la procedura guidata (la chiave non esce mai intera)."""
    text = config_text()
    gender = get_scalar(text, "assistant", "gender") or "female"
    gender = gender if gender in VOICES else "female"
    model = current_model()
    key = read_key()
    openai_key = read_env(OPENAI_KEY_ENV)
    provider = get_scalar(text, "llm", "provider") or "claude"
    ha_token = read_env(ha_token_env(text))
    return {
        "configured": CONFIG_FILE.exists() and model is not None,
        "installed": INSTALLED,
        "name": get_scalar(text, "assistant", "name") or "Sofia",
        "gender": gender,
        "avatar": current_avatar_kind(model) or gender,
        "model": str(model) if model else "",
        "has_key": bool(key),
        "key_hint": ("…" + key[-4:]) if key else "",
        "provider": provider if provider in PROVIDERS else "claude",
        "openai_model": get_scalar(text, "llm", "openai_model") or "",
        "has_openai_key": bool(openai_key),
        "openai_key_hint": ("…" + openai_key[-4:]) if openai_key else "",
        "local_url": get_scalar(text, "llm", "local_url") or LOCAL_SERVERS[0][1],
        "local_model": get_scalar(text, "llm", "local_model") or "",
        "ha_enabled": (get_scalar(text, "tools", "home_assistant") or "").lower() == "true",
        "ha_url": get_scalar(text, "home_assistant", "url") or "",
        "has_ha_token": bool(ha_token),
        "ha_token_hint": ("…" + ha_token[-4:]) if ha_token else "",
        "calendars": _calendar_sources(),
        "network_enabled": (get_scalar(text, "network", "enabled") or "").lower() == "true",
        "network_name": get_scalar(text, "network", "device_name") or "",
        "network_code": read_env("SOFIA_NETWORK_KEY"),
        "hostname": __import__("socket").gethostname(),
        "avatars": {k: {"label": a["label"], "model": a["model"]} for k, a in AVATARS.items()},
        "voices": {k: v["label"] for k, v in VOICES.items()},
    }
