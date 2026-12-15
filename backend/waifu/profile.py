"""Profilo dell'assistente: nome, avatar, voce, chiave API (solo libreria standard).

Usato dalla procedura guidata dell'app (tramite `python -m waifu setup`) e dall'installer
da sorgenti. Modifica config.yaml riga per riga, così i commenti restano.
"""
from __future__ import annotations

import re
import shutil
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


def read_profile() -> dict:
    """Le scelte attuali, per precompilare la procedura guidata (la chiave non esce mai intera)."""
    text = config_text()
    gender = get_scalar(text, "assistant", "gender") or "female"
    gender = gender if gender in VOICES else "female"
    model = current_model()
    key = read_key()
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
        "ha_enabled": (get_scalar(text, "tools", "home_assistant") or "").lower() == "true",
        "ha_url": get_scalar(text, "home_assistant", "url") or "",
        "has_ha_token": bool(ha_token),
        "ha_token_hint": ("…" + ha_token[-4:]) if ha_token else "",
        "avatars": {k: {"label": a["label"], "model": a["model"]} for k, a in AVATARS.items()},
        "voices": {k: v["label"] for k, v in VOICES.items()},
    }
