"""Installer grafico di sofIA per Linux e Windows (solo libreria standard: tkinter).

Uso:
    python installer/installa_gui.py                 installazione completa
    python installer/installa_gui.py --impostazioni  cambia chiave, avatar, voce, nome e avvio automatico

Passaggi: requisiti -> chiave API di Claude -> avatar, voce e nome -> opzioni -> installazione.
"""
from __future__ import annotations

import ctypes.util
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import urllib.request
import webbrowser
import zipfile
from pathlib import Path

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
MODELS_DIR = FRONTEND / "models"
AVATAR_CACHE = BACKEND / "models" / "avatar"
CONFIG = ROOT / "config.yaml"
CONFIG_EXAMPLE = ROOT / "config.example.yaml"
ENV_FILE = ROOT / ".env"
IS_WIN = sys.platform == "win32"
APP = "sofIA"
KEYS_URL = "https://platform.claude.com/settings/keys"
NODE_URL = "https://nodejs.org/it/download"

# Modelli d'esempio di VRoid Studio rilasciati in CC0 (https://opengameart.org/content/vroid-studio-cc0-models).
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
NO_WINDOW = 0x08000000 if IS_WIN else 0  # CREATE_NO_WINDOW: niente finestre di console su Windows


# =========================================================== file di configurazione

def read_env_key() -> str:
    try:
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("ANTHROPIC_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return ""


def write_env_key(key: str) -> None:
    lines = []
    if ENV_FILE.exists():
        lines = [l for l in ENV_FILE.read_text(encoding="utf-8").splitlines()
                 if not l.strip().startswith("ANTHROPIC_API_KEY=")]
    if not lines:
        lines = ["# Chiavi segrete di sofIA: non condividere questo file."]
    if key:
        lines.append(f"ANTHROPIC_API_KEY={key}")
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if not IS_WIN:
        os.chmod(ENV_FILE, 0o600)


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
    if not span:
        return ""
    return " ".join(text[span[0]:span[1]].split())


def set_persona(text: str, persona: str) -> str:
    span = _persona_span(text)
    if not span:
        return text
    words, lines, cur = persona.split(), [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > 84:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        lines.append(cur)
    block = "".join(f"    {l}\n" for l in lines)
    return text[:span[0]] + block + text[span[1]:]


def load_config_text() -> str:
    if not CONFIG.exists():
        shutil.copyfile(CONFIG_EXAMPLE, CONFIG)
    return CONFIG.read_text(encoding="utf-8")


def apply_profile(name: str, gender: str, voice_gender: str) -> list[str]:
    """Scrive nome, genere, persona, wake word e voce in config.yaml. Restituisce le note per l'utente."""
    notes = []
    text = load_config_text()
    text = set_scalar(text, "assistant", "name", _yaml_str(name))
    text = set_scalar(text, "assistant", "gender", _yaml_str(voice_gender), after="name")
    current = get_persona(text)
    known = {g: [" ".join(p.split()) for p in ps] for g, ps in KNOWN_PERSONAS.items()}
    if current in known[voice_gender]:
        pass  # già del genere giusto
    elif not current or any(current in ps for ps in known.values()):
        text = set_persona(text, PERSONAS[voice_gender])
    else:
        notes.append("Hai una personalità personalizzata in config.yaml: l'ho lasciata com'è.")
    words = "[" + ", ".join(_yaml_str(w) for w in [name.lower()]) + "]"
    text = set_scalar(text, "wake_word", "words", words)
    v = VOICES[voice_gender]
    text = set_scalar(text, "tts", "kokoro_voice", _yaml_str(v["kokoro"]))
    text = set_scalar(text, "tts", "voice", _yaml_str(f"models/piper/{v['piper']}.onnx"))
    CONFIG.write_text(text, encoding="utf-8")
    return notes


# =========================================================== avatar

def current_model() -> Path | None:
    try:
        files = sorted(p for p in MODELS_DIR.iterdir() if p.suffix.lower() == ".vrm")
    except OSError:
        return None
    return files[0] if files else None


def is_vrm(path: Path) -> bool:
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"glTF"
    except OSError:
        return False


def download(url: str, dest: Path, log) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "sofia-installer"})
    with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length", 0))
        done, last = 0, -10
        while chunk := r.read(1 << 16):
            f.write(chunk)
            done += len(chunk)
            pct = done * 100 // total if total else 0
            if total and pct >= last + 10:
                log(f"  {pct}% di {total // (1 << 20)} MB")
                last = pct
    tmp.replace(dest)


def fetch_stock_avatar(kind: str, log) -> Path:
    info = AVATARS[kind]
    dest = AVATAR_CACHE / info["file"]
    if dest.exists() and is_vrm(dest):
        log(f"  {info['model']}: già scaricato")
        return dest
    local = MODELS_DIR / info["file"]
    for candidate in [local, local.with_name(local.name + ".bak")]:
        if candidate.exists() and is_vrm(candidate):  # già presente sul PC: niente download
            AVATAR_CACHE.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(candidate, dest)
            return dest
    zpath = AVATAR_CACHE / (info["file"] + ".zip")
    log(f"  scarico {info['model']} da {info['url']}")
    download(info["url"], zpath, log)
    with zipfile.ZipFile(zpath) as z:
        names = [n for n in z.namelist() if n.lower().endswith(".vrm")]
        if not names:
            raise RuntimeError("l'archivio non contiene un file .vrm")
        with z.open(names[0]) as src, open(dest, "wb") as out:
            shutil.copyfileobj(src, out)
    zpath.unlink(missing_ok=True)
    if not is_vrm(dest):
        raise RuntimeError("il file scaricato non è un modello VRM valido")
    return dest


def install_model(src: Path, log) -> None:
    """Rende `src` il modello dell'avatar (come quando lo trascini sulla finestra)."""
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dest = MODELS_DIR / src.name
    if src.resolve() == dest.resolve():
        log(f"  {src.name} è già l'avatar in uso")
    for f in MODELS_DIR.iterdir():
        if f.suffix.lower() == ".vrm" and f.resolve() != dest.resolve():
            f.replace(f.with_name(f.name + ".bak"))
    if src.resolve() != dest.resolve():
        shutil.copyfile(src, dest)
        log(f"  avatar impostato: {dest.name}")


# =========================================================== collegamenti e avvio automatico

def electron_exe() -> Path:
    dist = FRONTEND / "node_modules" / "electron" / "dist"
    return dist / "electron.exe" if IS_WIN else dist / "electron"


def autostart_path() -> Path:
    if IS_WIN:
        return Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs/Startup" / f"{APP}.lnk"
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "autostart" / "sofia.desktop"


def _win_desktop() -> Path:
    """Cartella Desktop reale (può essere spostata, per esempio su OneDrive)."""
    buf = ctypes.create_unicode_buffer(260)
    if ctypes.windll.shell32.SHGetFolderPathW(None, 0x10, None, 0, buf) == 0:  # CSIDL_DESKTOPDIRECTORY
        return Path(buf.value)
    return Path.home() / "Desktop"


def menu_shortcut_paths() -> list[Path]:
    if IS_WIN:
        start = Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs" / f"{APP}.lnk"
        return [start, _win_desktop() / f"{APP}.lnk"]
    apps = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "applications" / "sofia.desktop"
    return [apps]


def _win_shortcut(lnk: Path, name: str) -> None:
    lnk.parent.mkdir(parents=True, exist_ok=True)
    ps = (
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:W_LNK);"
        "$s.TargetPath=$env:W_TARGET;$s.Arguments=$env:W_ARGS;$s.WorkingDirectory=$env:W_CWD;"
        "$s.Description=$env:W_DESC;$s.IconLocation=$env:W_TARGET+',0';$s.Save()"
    )
    env = {**os.environ, "W_LNK": str(lnk), "W_TARGET": str(electron_exe()), "W_ARGS": f'"{FRONTEND}"',
           "W_CWD": str(FRONTEND), "W_DESC": f"{name}, assistente vocale"}
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                   env=env, check=True, creationflags=NO_WINDOW, capture_output=True)


def _linux_desktop(path: Path, name: str, autostart: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    launcher = '"' + str(ROOT / "avvia.sh").replace("\\", "\\\\").replace('"', '\\"') + '"'
    lines = [
        "[Desktop Entry]", "Type=Application", f"Name={name}",
        f"Comment={name}, assistente vocale con avatar ({APP})",
        f"Exec={launcher}", f"Icon={FRONTEND / 'assets' / 'icon.png'}",
        "Terminal=false", "Categories=Utility;",
    ]
    if autostart:
        lines += ["X-GNOME-Autostart-enabled=true", "X-GNOME-Autostart-Delay=5"]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    path.chmod(0o755)


def _remove_old_shortcuts() -> None:
    """Collegamenti creati quando il programma si chiamava wAIfu."""
    for p in [autostart_path(), *menu_shortcut_paths()]:
        old = p.with_name(p.name.replace("sofia", "waifu").replace(APP, "wAIfu"))
        if old != p:
            old.unlink(missing_ok=True)


def set_autostart(enabled: bool, name: str) -> None:
    _remove_old_shortcuts()
    p = autostart_path()
    if not enabled:
        p.unlink(missing_ok=True)
    elif IS_WIN:
        _win_shortcut(p, name)
    else:
        _linux_desktop(p, name, autostart=True)


def create_shortcuts(name: str) -> None:
    for p in menu_shortcut_paths():
        if IS_WIN:
            _win_shortcut(p, name)
        else:
            _linux_desktop(p, name, autostart=False)


def launch_app() -> None:
    if IS_WIN:
        subprocess.Popen([str(electron_exe()), str(FRONTEND)], cwd=FRONTEND,
                         creationflags=0x00000008 | NO_WINDOW)  # DETACHED_PROCESS
    else:
        subprocess.Popen([str(ROOT / "avvia.sh")], cwd=ROOT, start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# =========================================================== requisiti

def venv_python() -> Path:
    v = BACKEND / ".venv"
    return v / "Scripts" / "python.exe" if IS_WIN else v / "bin" / "python"


def check_requirements() -> list[tuple[str, bool, str]]:
    """(descrizione, ok, cosa fare se manca)"""
    out = []
    py_ok = sys.version_info >= (3, 10)
    out.append((f"Python {sys.version.split()[0]}", py_ok, "Serve Python 3.10 o più recente: https://www.python.org/downloads/"))
    node = shutil.which("node")
    node_ok = False
    ver = ""
    if node:
        try:
            ver = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=10,
                                 creationflags=NO_WINDOW).stdout.strip()
            node_ok = int(ver.lstrip("v").split(".")[0]) >= 20
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    out.append((f"Node.js {ver or 'non trovato'}", node_ok and bool(shutil.which("npm")),
                "Serve Node.js 20 o più recente (con npm): installalo da nodejs.org e riapri l'installer."))
    if not IS_WIN:
        pa = bool(ctypes.util.find_library("portaudio"))
        out.append(("PortAudio (microfono)", pa,
                    "Installa PortAudio:  sudo apt install libportaudio2   (Fedora: portaudio, Arch: portaudio)"))
    return out


# =========================================================== verifica della chiave

VERIFY_SCRIPT = """
import anthropic, sys
try:
    anthropic.Anthropic(max_retries=1, timeout=20).models.list(limit=1)
except anthropic.AuthenticationError:
    print("La chiave non è valida (rifiutata da Anthropic)."); sys.exit(2)
except anthropic.PermissionDeniedError:
    print("La chiave non ha i permessi necessari."); sys.exit(2)
except anthropic.APIStatusError as e:
    print(f"Anthropic ha risposto con un errore ({e.status_code}): riprova più tardi."); sys.exit(3)
except anthropic.APIConnectionError:
    print("Non riesco a contattare Anthropic: controlla la connessione."); sys.exit(3)
print("ok")
"""


def verify_key(key: str) -> tuple[bool | None, str]:
    """True = valida, False = rifiutata, None = impossibile verificare adesso."""
    py = venv_python()
    if not py.exists():
        return None, "La verifica sarà possibile dopo l'installazione."
    env = {k: v for k, v in os.environ.items() if not k.startswith("ANTHROPIC_")}
    env["ANTHROPIC_API_KEY"] = key  # passata nell'ambiente, mai sulla riga di comando
    try:
        r = subprocess.run([str(py), "-c", VERIFY_SCRIPT], env=env, capture_output=True, text=True,
                           timeout=60, creationflags=NO_WINDOW)
    except (OSError, subprocess.SubprocessError) as e:
        return None, f"Verifica non riuscita: {e}"
    msg = (r.stdout.strip().splitlines() or [r.stderr.strip()[-200:]])[-1]
    if r.returncode == 0:
        return True, "Chiave valida."
    return (False if r.returncode == 2 else None), msg


# =========================================================== interfaccia

ACCENT = "#e0457b"
BG = "#fbf7fa"


class Wizard(tk.Tk):
    def __init__(self, settings_only: bool):
        super().__init__()
        self.settings_only = settings_only
        self.title(f"{APP}: impostazioni" if settings_only else f"Installazione di {APP}")
        self.geometry("700x640")
        self.minsize(640, 600)
        self.configure(bg=BG)
        self.result_ok = False
        self._busy = False
        self._validate = None
        self.notes: list[str] = []
        self.key_status: tuple[bool | None, str] | None = None
        self._style()

        cfg = CONFIG.read_text(encoding="utf-8") if CONFIG.exists() else CONFIG_EXAMPLE.read_text(encoding="utf-8")
        gender = get_scalar(cfg, "assistant", "gender") or "female"
        gender = gender if gender in VOICES else "female"
        model = current_model()
        stock = {v["file"]: k for k, v in AVATARS.items()}
        if model is None:
            avatar = gender
        elif model.name in stock:
            avatar = stock[model.name]
        else:
            avatar = "custom"

        self.v_key = tk.StringVar(value=read_env_key())
        self.v_show = tk.BooleanVar(value=False)
        self.v_name = tk.StringVar(value=get_scalar(cfg, "assistant", "name") or "Sofia")
        self.v_avatar = tk.StringVar(value=avatar)
        self.v_custom = tk.StringVar(value=str(model) if avatar == "custom" else "")
        self.v_voice = tk.StringVar(value=gender)
        self.v_autostart = tk.BooleanVar(value=autostart_path().exists())
        self.v_shortcut = tk.BooleanVar(value=not settings_only)

        header = tk.Frame(self, bg=ACCENT)
        header.pack(fill="x")
        self.h_title = tk.Label(header, bg=ACCENT, fg="white", font=("TkDefaultFont", 16, "bold"), anchor="w")
        self.h_title.pack(fill="x", padx=20, pady=(14, 0))
        self.h_sub = tk.Label(header, bg=ACCENT, fg="#ffe3ee", anchor="w")
        self.h_sub.pack(fill="x", padx=20, pady=(0, 12))

        # La barra dei pulsanti va impacchettata prima del corpo, così non viene mai tagliata.
        nav = ttk.Frame(self, padding=(16, 10))
        nav.pack(fill="x", side="bottom")
        ttk.Separator(self).pack(fill="x", side="bottom")
        self.body = ttk.Frame(self, padding=(24, 18))
        self.body.pack(fill="both", expand=True)
        self.b_cancel = ttk.Button(nav, text="Annulla", command=self.on_cancel)
        self.b_cancel.pack(side="left")
        self.b_next = ttk.Button(nav, text="Avanti ›", style="Accent.TButton", command=self.next)
        self.b_next.pack(side="right")
        self.b_back = ttk.Button(nav, text="‹ Indietro", command=self.back)
        self.b_back.pack(side="right", padx=8)

        self.pages = ([] if settings_only else [self.page_welcome]) + [
            self.page_key, self.page_avatar, self.page_options, self.page_progress, self.page_done]
        self.index = 0
        self.protocol("WM_DELETE_WINDOW", self.on_cancel)
        self.show()

    # ---------------------------------------------------------- stile

    def _style(self):
        if IS_WIN:
            try:
                ctypes.windll.shcore.SetProcessDpiAwareness(1)
            except Exception:  # noqa: BLE001
                pass
        s = ttk.Style(self)
        s.theme_use("clam")  # stesso aspetto ovunque; i temi nativi di Windows ignorano i colori dei pulsanti
        for w in ("TFrame", "TLabel", "TCheckbutton", "TRadiobutton", "TLabelframe", "TLabelframe.Label"):
            s.configure(w, background=BG)
        s.configure("Title.TLabel", font=("TkDefaultFont", 11, "bold"))
        s.configure("Hint.TLabel", foreground="#6b5d66")
        s.configure("Ok.TLabel", foreground="#1f8a4c")
        s.configure("Bad.TLabel", foreground="#c0392b")
        s.configure("Accent.TButton", foreground="white", background=ACCENT)
        s.map("Accent.TButton", background=[("active", "#c73468"), ("disabled", "#d9b3c3")])
        s.configure("Card.TRadiobutton", font=("TkDefaultFont", 11), padding=6)

    def voice(self) -> str:
        """La voce segue l'avatar; solo con un modello personale la sceglie l'utente."""
        av = self.v_avatar.get()
        return self.v_voice.get() if av == "custom" else av

    def clear(self):
        for w in self.body.winfo_children():
            w.destroy()

    def header(self, title, sub):
        self.h_title.config(text=title)
        self.h_sub.config(text=sub)

    def show(self):
        self.clear()
        self.b_back.state(["!disabled"] if self.index > 0 else ["disabled"])
        self.b_next.state(["!disabled"])
        self.b_next.config(text="Avanti ›", command=self.next)
        self.pages[self.index]()

    def next(self):
        validate = getattr(self, "_validate", None)
        if validate and not validate():
            return
        self._validate = None
        self.index += 1
        self.show()

    def back(self):
        self._validate = None
        self.index -= 1
        self.show()

    def on_cancel(self):
        if getattr(self, "_busy", False):
            if not messagebox.askyesno(APP, "L'installazione è in corso. Vuoi interromperla?"):
                return
        self.destroy()

    def hint(self, parent, text, **kw):
        lbl = ttk.Label(parent, text=text, style="Hint.TLabel", wraplength=600, justify="left", **kw)
        lbl.pack(anchor="w", pady=(2, 0))
        return lbl

    # ---------------------------------------------------------- pagine

    def page_welcome(self):
        self.header(f"Benvenuto in {APP}", "Un assistente vocale 3D per il tuo desktop")
        ttk.Label(self.body, text="Cosa verrà installato", style="Title.TLabel").pack(anchor="w")
        self.hint(self.body, "• il cervello in Python (riconoscimento vocale, voce e collegamento a Claude), ~1,5 GB\n"
                             "• l'avatar 3D (Electron)\n"
                             "• il modello 3D e la voce che sceglierai")
        ttk.Label(self.body, text="Controllo dei requisiti", style="Title.TLabel").pack(anchor="w", pady=(18, 4))
        ok_all = True
        for desc, ok, fix in check_requirements():
            row = ttk.Frame(self.body)
            row.pack(anchor="w", fill="x", pady=2)
            ttk.Label(row, text="✔" if ok else "✘", style="Ok.TLabel" if ok else "Bad.TLabel",
                      font=("TkDefaultFont", 12, "bold")).pack(side="left")
            ttk.Label(row, text=desc).pack(side="left", padx=6)
            if not ok:
                ok_all = False
                self.hint(self.body, "   " + fix)
                if desc.startswith("Node"):
                    ttk.Button(self.body, text="Scarica Node.js", command=lambda: webbrowser.open(NODE_URL)).pack(anchor="w", padx=18, pady=2)
        if not IS_WIN:
            self.hint(self.body, "\nNota: la finestra trasparente richiede un compositor (GNOME, KDE, Picom…).")
        if not ok_all:
            self.b_next.state(["disabled"])
            ttk.Button(self.body, text="Ricontrolla", command=self.show).pack(anchor="w", pady=(14, 0))

    def page_key(self):
        self.header("Accesso a Claude", "Il cervello dell'assistente è Claude di Anthropic")
        ttk.Label(self.body, text="La tua API key di Claude", style="Title.TLabel").pack(anchor="w")
        self.hint(self.body, "La chiave resta sul tuo PC, nel file .env della cartella del programma. "
                             "Solo il testo delle conversazioni viene inviato ad Anthropic; l'audio resta sul PC.")
        row = ttk.Frame(self.body)
        row.pack(fill="x", pady=(12, 4))
        entry = ttk.Entry(row, textvariable=self.v_key, show="" if self.v_show.get() else "•", font=("TkFixedFont", 11))
        entry.pack(side="left", fill="x", expand=True)
        entry.focus_set()
        ttk.Checkbutton(row, text="Mostra", variable=self.v_show,
                        command=lambda: entry.config(show="" if self.v_show.get() else "•")).pack(side="left", padx=8)
        btns = ttk.Frame(self.body)
        btns.pack(fill="x", pady=4)
        ttk.Button(btns, text="Crea una API key…", command=lambda: webbrowser.open(KEYS_URL)).pack(side="left")
        status = ttk.Label(self.body, text="", wraplength=600)
        verify_btn = ttk.Button(btns, text="Verifica la chiave")
        verify_btn.pack(side="left", padx=8)

        def do_verify():
            key = self.v_key.get().strip()
            if not key:
                status.config(text="Inserisci prima la chiave.", style="Bad.TLabel")
                return
            status.config(text="Verifico…", style="Hint.TLabel")
            verify_btn.state(["disabled"])

            def work():
                ok, msg = verify_key(key)
                self.after(0, lambda: (status.config(text=msg, style={True: "Ok.TLabel", False: "Bad.TLabel"}.get(ok, "Hint.TLabel")),
                                       verify_btn.winfo_exists() and verify_btn.state(["!disabled"])))
            threading.Thread(target=work, daemon=True).start()

        verify_btn.config(command=do_verify)
        if not venv_python().exists():
            verify_btn.state(["disabled"])
            self.hint(self.body, "La chiave verrà verificata alla fine dell'installazione.")
        status.pack(anchor="w", pady=(8, 0))
        self.hint(self.body, "\nNon hai una chiave? Creala su platform.claude.com (Settings → API keys): "
                             "inizia con sk-ant-. In alternativa lascia vuoto e, dopo l'installazione, "
                             "accedi dal terminale con:  ant auth login")
        if os.environ.get("ANTHROPIC_API_KEY"):
            self.hint(self.body, "Attenzione: la variabile d'ambiente ANTHROPIC_API_KEY è già impostata sul sistema "
                                 "e ha la precedenza sulla chiave inserita qui.")

        def validate():
            key = self.v_key.get().strip()
            self.v_key.set(key)
            if not key:
                return messagebox.askyesno(APP, "Non hai inserito una API key.\n\n"
                                                "Continuare comunque? Potrai accedere dopo con «ant auth login» "
                                                "o aggiungere la chiave dalle Impostazioni.")
            if not key.startswith("sk-ant-") or len(key) < 30 or any(c.isspace() for c in key):
                return messagebox.askyesno(APP, "La chiave non sembra una API key di Anthropic (di solito inizia con «sk-ant-»).\n\n"
                                                "Usarla comunque?")
            return True
        self._validate = validate

    def page_avatar(self):
        self.header("Il tuo assistente", "Scegli aspetto, voce e nome")
        ttk.Label(self.body, text="Nome (è anche la parola che lo attiva)", style="Title.TLabel").pack(anchor="w")
        ttk.Entry(self.body, textvariable=self.v_name, font=("TkDefaultFont", 12), width=24).pack(anchor="w", pady=(4, 0))
        self.hint(self.body, "Meglio un nome italiano comune di 2-3 sillabe (Sofia, Giulia, Marco, Luca): "
                             "nomi stranieri vengono riconosciuti peggio.")

        ttk.Label(self.body, text="Avatar", style="Title.TLabel").pack(anchor="w", pady=(16, 4))
        cards = ttk.Frame(self.body)
        cards.pack(fill="x")
        for kind in ("female", "male"):
            a = AVATARS[kind]
            sym = "♀" if kind == "female" else "♂"
            ttk.Radiobutton(cards, text=f"{sym}  {a['label']}  ({a['model']})", value=kind, variable=self.v_avatar,
                            style="Card.TRadiobutton", command=lambda: refresh()).pack(anchor="w")
        custom_row = ttk.Frame(cards)
        custom_row.pack(anchor="w", fill="x")
        ttk.Radiobutton(custom_row, text="★  Un mio modello .vrm", value="custom", variable=self.v_avatar,
                        style="Card.TRadiobutton", command=lambda: refresh()).pack(side="left")
        browse = ttk.Button(custom_row, text="Sfoglia…", command=lambda: pick())
        browse.pack(side="left", padx=8)
        path_lbl = ttk.Label(cards, textvariable=self.v_custom, style="Hint.TLabel", wraplength=560)
        path_lbl.pack(anchor="w", padx=32)

        voice_box = ttk.Frame(self.body)
        voice_box.pack(fill="x", pady=(14, 0))
        ttk.Label(voice_box, text="Voce", style="Title.TLabel").pack(anchor="w")
        voice_lbl = ttk.Label(voice_box, text="")
        voice_lbl.pack(anchor="w")
        voice_pick = ttk.Frame(voice_box)
        for g in ("female", "male"):
            ttk.Radiobutton(voice_pick, text=VOICES[g]["label"], value=g, variable=self.v_voice,
                            command=lambda: refresh()).pack(side="left", padx=(0, 16))
        self.hint(self.body, "\nI modelli femmina e maschio sono gli esempi di VRoid Studio, liberamente utilizzabili (CC0). "
                             "Puoi crearne uno tuo gratis con VRoid Studio (vroid.com/studio) o scaricarne da VRoid Hub, "
                             "rispettando la licenza dell'autore.")

        def pick():
            f = filedialog.askopenfilename(title="Scegli un modello VRM", filetypes=[("Modelli VRM", "*.vrm *.VRM")])
            if f:
                self.v_custom.set(f)
                self.v_avatar.set("custom")
                refresh()

        def refresh():
            kind = self.v_avatar.get()
            if kind == "custom":
                voice_lbl.config(text="Scegli la voce per il tuo modello:")
                voice_pick.pack(anchor="w", pady=2)
                path_lbl.pack(anchor="w", padx=32)
            else:
                self.v_voice.set(kind)
                voice_pick.pack_forget()
                voice_lbl.config(text=f"{VOICES[kind]['label']}: cambia in base all'avatar")
                path_lbl.pack_forget()
        refresh()

        def validate():
            name = " ".join(self.v_name.get().split())
            self.v_name.set(name)
            if not NAME_RE.match(name):
                messagebox.showerror(APP, "Il nome deve avere da 1 a 20 caratteri e contenere solo lettere, spazi, apostrofi o trattini.")
                return False
            if self.v_avatar.get() == "custom":
                p = Path(self.v_custom.get())
                if not self.v_custom.get() or not p.is_file():
                    messagebox.showerror(APP, "Scegli il file .vrm del tuo modello con «Sfoglia…».")
                    return False
                if p.suffix.lower() != ".vrm" or not is_vrm(p):
                    messagebox.showerror(APP, "Il file scelto non è un modello VRM valido.")
                    return False
            return True
        self._validate = validate

    def page_options(self):
        self.header("Opzioni", "Ultimi dettagli")
        ttk.Checkbutton(self.body, text="Avvia all'avvio del sistema operativo", variable=self.v_autostart).pack(anchor="w", pady=4)
        self.hint(self.body, f"{self.v_name.get()} si avvierà automaticamente quando accedi al computer.")
        ttk.Checkbutton(self.body, text="Crea un collegamento sul desktop e nel menu" if IS_WIN else "Aggiungi al menu delle applicazioni",
                        variable=self.v_shortcut).pack(anchor="w", pady=(14, 4))
        ttk.Label(self.body, text="Riepilogo", style="Title.TLabel").pack(anchor="w", pady=(22, 4))
        av = self.v_avatar.get()
        avatar = Path(self.v_custom.get()).name if av == "custom" else f"{AVATARS[av]['label']} ({AVATARS[av]['model']})"
        key = self.v_key.get()
        summary = (f"Nome: {self.v_name.get()}\nAvatar: {avatar}\nVoce: {VOICES[self.voice()]['label']}\n"
                   f"API key: {('…' + key[-4:]) if key else 'nessuna (accesso con ant auth login)'}\n"
                   f"Cartella: {ROOT}")
        ttk.Label(self.body, text=summary, justify="left").pack(anchor="w")
        self.b_next.config(text="Salva" if self.settings_only else "Installa")

    def page_progress(self):
        self.header("Salvataggio…" if self.settings_only else "Installazione in corso…",
                    "Può richiedere alcuni minuti: servono i modelli vocali e le librerie")
        self.b_back.state(["disabled"])
        self.b_next.state(["disabled"])
        self.step_lbl = ttk.Label(self.body, text="", style="Title.TLabel")
        self.step_lbl.pack(anchor="w")
        self.bar = ttk.Progressbar(self.body, mode="determinate")
        self.bar.pack(fill="x", pady=8)
        frame = ttk.Frame(self.body)
        frame.pack(fill="both", expand=True)
        self.log_txt = tk.Text(frame, height=12, wrap="word", font=("TkFixedFont", 9), bg="#2b2330", fg="#f3e9f0",
                               relief="flat", padx=8, pady=6)
        sb = ttk.Scrollbar(frame, command=self.log_txt.yview)
        self.log_txt.config(yscrollcommand=sb.set, state="disabled")
        sb.pack(side="right", fill="y")
        self.log_txt.pack(side="left", fill="both", expand=True)
        self.q: queue.Queue = queue.Queue()
        self._busy = True
        self.notes: list[str] = []
        self.key_status: tuple[bool | None, str] | None = None
        threading.Thread(target=self.run_steps, daemon=True).start()
        self.after(100, self.poll)

    def page_done(self):
        name = self.v_name.get()
        self.header("Fatto!", f"{name} è pronta" if self.voice() == "female" else f"{name} è pronto")
        self.b_back.state(["disabled"])
        self.b_cancel.pack_forget()
        self.b_next.config(text="Chiudi", command=self.finish)
        ttk.Label(self.body, text=f"Chiamalo per nome: «{name}, che ore sono?»" if self.voice() == "male"
                  else f"Chiamala per nome: «{name}, che ore sono?»", style="Title.TLabel").pack(anchor="w")
        self.hint(self.body, "Clic sull'avatar: parla senza nome. Doppio clic: scrivi. Tasto destro: menu.\n"
                             "Trascina una cartella sulla finestra per farci lavorare l'assistente.")
        if self.key_status:
            ok, msg = self.key_status
            ttk.Label(self.body, text=f"API key: {msg}", wraplength=600,
                      style={True: "Ok.TLabel", False: "Bad.TLabel"}.get(ok, "Hint.TLabel")).pack(anchor="w", pady=(14, 0))
            if ok is False:
                self.hint(self.body, "Correggila dal menu dell'avatar → Impostazioni, oppure rilanciando l'installer.")
        for n in self.notes:
            self.hint(self.body, "• " + n)
        if not self.settings_only:
            self.v_launch = tk.BooleanVar(value=True)
            ttk.Checkbutton(self.body, text=f"Avvia {name} adesso", variable=self.v_launch).pack(anchor="w", pady=(18, 0))
        self.result_ok = True

    def finish(self):
        if not self.settings_only and getattr(self, "v_launch", None) and self.v_launch.get():
            try:
                launch_app()
            except OSError as e:
                messagebox.showerror(APP, f"Non riesco ad avviare l'app: {e}")
        self.destroy()

    # ---------------------------------------------------------- lavoro in background

    def log(self, msg: str):
        self.q.put(("log", msg))

    def run(self, cmd: list[str], cwd: Path = ROOT):
        self.log("$ " + " ".join(Path(c).name if i == 0 else c for i, c in enumerate(cmd)))
        p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                             encoding="utf-8", errors="replace", creationflags=NO_WINDOW,
                             env={**os.environ, "PYTHONUNBUFFERED": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1"})
        for line in p.stdout:
            line = line.rstrip()
            if line:
                self.log("  " + line[-300:])
        if p.wait() != 0:
            raise RuntimeError(f"il comando è terminato con errore (codice {p.returncode})")

    def run_steps(self):
        py = venv_python()
        need_backend = not self.settings_only or not py.exists()
        need_frontend = not self.settings_only or not electron_exe().exists()
        name, avatar, voice = self.v_name.get(), self.v_avatar.get(), self.voice()
        steps = []
        if need_backend:
            steps += [
                ("Creo l'ambiente Python", lambda: self.run([sys.executable, "-m", "venv", str(BACKEND / ".venv")])),
                ("Aggiorno pip", lambda: self.run([str(venv_python()), "-m", "pip", "install", "--upgrade", "pip"])),
                ("Installo le librerie del backend (qualche minuto)",
                 lambda: self.run([str(venv_python()), "-m", "pip", "install", "-r", str(BACKEND / "requirements.txt")])),
            ]
        steps.append(("Scarico la voce", lambda: self.run(
            [sys.executable, str(BACKEND / "scripts" / "download_models.py"), "--voice", VOICES[voice]["piper"]])))
        if need_frontend:
            npm = shutil.which("npm")
            steps.append(("Installo l'avatar (Electron)", lambda: self.run([npm, "install"], cwd=FRONTEND)))
        steps.append(("Preparo l'avatar", lambda: install_model(
            Path(self.v_custom.get()) if avatar == "custom" else fetch_stock_avatar(avatar, self.log), self.log)))
        steps.append(("Salvo le impostazioni", lambda: (write_env_key(self.v_key.get()),
                                                       self.notes.extend(apply_profile(name, avatar, voice)))))
        steps.append(("Avvio automatico e collegamenti", lambda: self.shortcuts(name)))
        if self.v_key.get():
            steps.append(("Verifico la API key", self.check_key))
        try:
            for i, (title, fn) in enumerate(steps):
                self.q.put(("step", (i, len(steps), title)))
                fn()
            self.q.put(("done", None))
        except Exception as e:  # noqa: BLE001
            self.q.put(("error", f"{title}: {e}"))

    def shortcuts(self, name):
        set_autostart(self.v_autostart.get(), name)
        self.log("  avvio automatico: " + ("attivo" if self.v_autostart.get() else "disattivato"))
        if self.v_shortcut.get():
            create_shortcuts(name)
            self.log("  collegamento creato")

    def check_key(self):
        self.key_status = verify_key(self.v_key.get())
        self.log("  " + self.key_status[1])

    def poll(self):
        try:
            while True:
                kind, data = self.q.get_nowait()
                if kind == "log":
                    self.log_txt.config(state="normal")
                    self.log_txt.insert("end", data + "\n")
                    self.log_txt.see("end")
                    self.log_txt.config(state="disabled")
                elif kind == "step":
                    i, n, title = data
                    self.step_lbl.config(text=f"{i + 1}/{n}  {title}")
                    self.bar.config(maximum=n, value=i)
                elif kind == "done":
                    self._busy = False
                    self.index += 1
                    self.show()
                    return
                elif kind == "error":
                    self._busy = False
                    self.step_lbl.config(text="Installazione non riuscita", style="Bad.TLabel")
                    self.log(f"ERRORE: {data}")
                    self.after(50, lambda: messagebox.showerror(APP, f"{data}\n\nControlla il registro qui sotto, "
                                                                     "correggi il problema e riprova."))
                    self.b_back.state(["!disabled"])
                    self.b_next.config(text="Riprova", command=self.retry)
                    self.b_next.state(["!disabled"])
        except queue.Empty:
            pass
        self.after(100, self.poll)

    def retry(self):
        self.show()


def main():
    settings_only = "--impostazioni" in sys.argv
    if settings_only and not CONFIG.exists():
        settings_only = False
    app = Wizard(settings_only)
    app.mainloop()
    sys.exit(0 if app.result_ok else 1)


if __name__ == "__main__":
    main()
