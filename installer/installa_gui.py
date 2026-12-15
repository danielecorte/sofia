"""Installer grafico di sofIA dai sorgenti, per Linux e Windows (solo libreria standard: tkinter).

Per chi non vuole compilare nulla ci sono i pacchetti pronti (setup .exe, AppImage, .deb) nelle
Release di GitHub. Questo installer serve a chi lavora sui sorgenti: controlla i requisiti, installa
le dipendenze (Python e Electron) e avvia l'app, che al primo avvio apre la procedura guidata
(cervello: Claude, OpenAI o modello locale; avatar, voce, nome, avvio automatico).

Uso:  python installer/installa_gui.py
"""
from __future__ import annotations

import ctypes.util
import os
import queue
import shutil
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path

import tkinter as tk
from tkinter import messagebox, ttk

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
IS_WIN = sys.platform == "win32"
APP = "sofIA"
NODE_URL = "https://nodejs.org/it/download"
RELEASES_URL = "https://github.com/danielecorte/sofia/releases"
NO_WINDOW = 0x08000000 if IS_WIN else 0  # CREATE_NO_WINDOW: niente finestre di console su Windows
ACCENT = "#e0457b"
BG = "#fbf7fa"


def venv_python() -> Path:
    v = BACKEND / ".venv"
    return v / "Scripts" / "python.exe" if IS_WIN else v / "bin" / "python"


def electron_exe() -> Path:
    dist = FRONTEND / "node_modules" / "electron" / "dist"
    return dist / "electron.exe" if IS_WIN else dist / "electron"


def check_requirements() -> list[tuple[str, bool, str]]:
    """(descrizione, ok, cosa fare se manca)"""
    out = [(f"Python {sys.version.split()[0]}", sys.version_info >= (3, 10),
            "Serve Python 3.10 o più recente: https://www.python.org/downloads/")]
    node, ver, node_ok = shutil.which("node"), "", False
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
        import importlib.util

        ver_py = f"{sys.version_info.major}.{sys.version_info.minor}"
        out.append(("Ambienti Python (venv)", importlib.util.find_spec("ensurepip") is not None,
                    f"Installa il modulo venv:  sudo apt install python{ver_py}-venv   (Fedora e Arch lo hanno già)"))
        out.append(("PortAudio (microfono)", bool(ctypes.util.find_library("portaudio")),
                    "Installa PortAudio:  sudo apt install libportaudio2   (Fedora: portaudio, Arch: portaudio)"))
    return out


# =========================================================== collegamenti

def _win_desktop() -> Path:
    buf = ctypes.create_unicode_buffer(260)
    if ctypes.windll.shell32.SHGetFolderPathW(None, 0x10, None, 0, buf) == 0:  # CSIDL_DESKTOPDIRECTORY
        return Path(buf.value)
    return Path.home() / "Desktop"


def _win_shortcut(lnk: Path) -> None:
    lnk.parent.mkdir(parents=True, exist_ok=True)
    ps = (
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:W_LNK);"
        "$s.TargetPath=$env:W_TARGET;$s.Arguments=$env:W_ARGS;$s.WorkingDirectory=$env:W_CWD;"
        "$s.Description='Assistente vocale con avatar 3D';$s.IconLocation=$env:W_TARGET+',0';$s.Save()"
    )
    env = {**os.environ, "W_LNK": str(lnk), "W_TARGET": str(electron_exe()), "W_ARGS": f'"{FRONTEND}"',
           "W_CWD": str(FRONTEND)}
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                   env=env, check=True, creationflags=NO_WINDOW, capture_output=True)


# Nome diverso da quello dei pacchetti (sofia.desktop, "sofIA.lnk"): un collegamento dai sorgenti con lo
# stesso nome nasconderebbe quello dell'app installata.
SHORTCUT_NAME = f"{APP} (sorgenti)"


def _points_to_sources(desktop: Path) -> bool:
    try:
        return "avvia.sh" in desktop.read_text(encoding="utf-8")
    except OSError:
        return False


def _win_remove_old(lnk: Path) -> None:
    """Toglie un vecchio "sofIA.lnk" solo se apre l'Electron dei sorgenti (non quello del setup)."""
    if not lnk.exists():
        return
    ps = "(New-Object -ComObject WScript.Shell).CreateShortcut($env:W_LNK).TargetPath"
    try:
        target = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                                env={**os.environ, "W_LNK": str(lnk)}, capture_output=True, text=True,
                                creationflags=NO_WINDOW, timeout=20).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return
    if target and Path(target).resolve() == electron_exe().resolve():
        lnk.unlink(missing_ok=True)


def create_shortcuts() -> None:
    if IS_WIN:
        start_dir = Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs"
        for folder in (start_dir, _win_desktop()):
            _win_remove_old(folder / f"{APP}.lnk")
            _win_shortcut(folder / f"{SHORTCUT_NAME}.lnk")
        return
    apps = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "applications"
    apps.mkdir(parents=True, exist_ok=True)
    (apps / "waifu.desktop").unlink(missing_ok=True)  # nome precedente
    if _points_to_sources(apps / "sofia.desktop"):  # vecchio collegamento dai sorgenti
        (apps / "sofia.desktop").unlink()
    launcher = '"' + str(ROOT / "avvia.sh").replace("\\", "\\\\").replace('"', '\\"') + '"'
    f = apps / "sofia-sorgenti.desktop"
    f.write_text("\n".join([
        "[Desktop Entry]", "Type=Application", f"Name={SHORTCUT_NAME}", "Comment=Assistente vocale con avatar 3D",
        f"Exec={launcher}", f"Icon={FRONTEND / 'assets' / 'icon-512.png'}", "Terminal=false",
        "Categories=Utility;", "StartupWMClass=sofIA", "",
    ]), encoding="utf-8")
    f.chmod(0o755)


def launch_app() -> None:
    if IS_WIN:
        subprocess.Popen([str(electron_exe()), str(FRONTEND)], cwd=FRONTEND,
                         creationflags=0x00000008 | NO_WINDOW)  # DETACHED_PROCESS
    else:
        subprocess.Popen([str(ROOT / "avvia.sh")], cwd=ROOT, start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# =========================================================== interfaccia

class Installer(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title(f"Installazione di {APP} (sorgenti)")
        self.geometry("700x600")
        self.minsize(640, 540)
        self.configure(bg=BG)
        self._busy = False
        self.q: queue.Queue = queue.Queue()
        self.v_shortcut = tk.BooleanVar(value=True)
        self.v_fix_audio = tk.BooleanVar(value=True)
        self.audio = None  # stato dell'audio (solo Linux), calcolato nella pagina iniziale
        self._style()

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
        self.b_next = ttk.Button(nav, text="Installa", style="Accent.TButton", command=self.install)
        self.b_next.pack(side="right")
        self.protocol("WM_DELETE_WINDOW", self.on_cancel)
        self.page_welcome()

    def _style(self):
        if IS_WIN:
            try:
                ctypes.windll.shcore.SetProcessDpiAwareness(1)
            except Exception:  # noqa: BLE001
                pass
        s = ttk.Style(self)
        s.theme_use("clam")  # stesso aspetto ovunque; i temi nativi di Windows ignorano i colori dei pulsanti
        for w in ("TFrame", "TLabel", "TCheckbutton"):
            s.configure(w, background=BG)
        s.configure("Title.TLabel", font=("TkDefaultFont", 11, "bold"))
        s.configure("Hint.TLabel", foreground="#6b5d66")
        s.configure("Ok.TLabel", foreground="#1f8a4c")
        s.configure("Bad.TLabel", foreground="#c0392b")
        s.configure("Accent.TButton", foreground="white", background=ACCENT)
        s.map("Accent.TButton", background=[("active", "#c73468"), ("disabled", "#d9b3c3")])

    def header(self, title, sub):
        self.h_title.config(text=title)
        self.h_sub.config(text=sub)

    def clear(self):
        for w in self.body.winfo_children():
            w.destroy()

    def hint(self, text):
        ttk.Label(self.body, text=text, style="Hint.TLabel", wraplength=620, justify="left").pack(anchor="w", pady=(2, 0))

    def on_cancel(self):
        if self._busy and not messagebox.askyesno(APP, "L'installazione è in corso. Vuoi interromperla?"):
            return
        self.destroy()

    # ---------------------------------------------------------- pagine

    def page_welcome(self):
        self.clear()
        self.header(f"Installazione di {APP}", "Dai sorgenti: per chi sviluppa o vuole l'ultima versione")
        ttk.Label(self.body, text="Cosa farò", style="Title.TLabel").pack(anchor="w")
        self.hint("• installo le librerie Python del backend (riconoscimento vocale, voce, Claude e OpenAI), ~1 GB\n"
                  "• installo l'avatar 3D (Electron)\n"
                  "• avvio l'app: al primo avvio ti fa scegliere il cervello (Claude, OpenAI o un modello locale), avatar, voce, "
                  "nome e avvio automatico")
        r = ttk.Frame(self.body)
        r.pack(anchor="w", pady=(10, 0))
        ttk.Label(r, text="Vuoi solo usarla? Scarica il pacchetto pronto:", style="Hint.TLabel").pack(side="left")
        ttk.Button(r, text="Release su GitHub", command=lambda: webbrowser.open(RELEASES_URL)).pack(side="left", padx=8)

        ttk.Label(self.body, text="Requisiti", style="Title.TLabel").pack(anchor="w", pady=(18, 4))
        ok_all = True
        for desc, ok, fix in check_requirements():
            row = ttk.Frame(self.body)
            row.pack(anchor="w", fill="x", pady=2)
            ttk.Label(row, text="✔" if ok else "✘", style="Ok.TLabel" if ok else "Bad.TLabel",
                      font=("TkDefaultFont", 12, "bold")).pack(side="left")
            ttk.Label(row, text=desc).pack(side="left", padx=6)
            if not ok:
                ok_all = False
                self.hint("   " + fix)
                if desc.startswith("Node"):
                    ttk.Button(self.body, text="Scarica Node.js", command=lambda: webbrowser.open(NODE_URL)).pack(anchor="w", padx=18, pady=2)
        if not IS_WIN:
            self.audio_row()
        ttk.Checkbutton(self.body, text="Crea un collegamento sul desktop e nel menu" if IS_WIN else "Aggiungi al menu delle applicazioni",
                        variable=self.v_shortcut).pack(anchor="w", pady=(18, 0))
        if not IS_WIN:
            self.hint("Nota: la finestra trasparente dell'avatar richiede un compositor (GNOME, KDE, Picom…).")
        self.b_next.config(text="Installa", command=self.install)
        self.b_next.state(["!disabled"] if ok_all else ["disabled"])
        if not ok_all:
            ttk.Button(self.body, text="Ricontrolla", command=self.page_welcome).pack(anchor="w", pady=(14, 0))

    def audio_row(self):
        try:
            from audio_linux import diagnose

            self.audio = diagnose()
        except Exception as e:  # noqa: BLE001 (il controllo non deve mai bloccare l'installazione)
            self.audio = None
            print(f"controllo audio non riuscito: {e}")
            return
        row = ttk.Frame(self.body)
        row.pack(anchor="w", fill="x", pady=2)
        ok = self.audio.ok
        ttk.Label(row, text="✔" if ok else "!", style="Ok.TLabel" if ok else "Bad.TLabel",
                  font=("TkDefaultFont", 12, "bold")).pack(side="left")
        ttk.Label(row, text=f"Audio: {self.audio.message}").pack(side="left", padx=6)
        if self.audio.conflict:
            self.hint("   Succede spesso dopo un aggiornamento del sistema (es. Debian 12 → 13). Posso sistemarlo io: "
                      "installo pipewire-pulse (ti chiedo la password) e spengo PulseAudio. Se non inserisci la "
                      "password tengo PulseAudio e spengo WirePlumber.")
            ttk.Checkbutton(self.body, text="Sistema l'audio durante l'installazione",
                            variable=self.v_fix_audio).pack(anchor="w", padx=18, pady=2)

    def fix_audio(self):
        from audio_linux import fix

        status = fix(self.log)
        self.log(status.message)
        if not status.ok:
            self.log("ATTENZIONE: l'audio non è ancora a posto. Prova a uscire dalla sessione e rientrare.")

    def install(self):
        self.clear()
        self.header("Installazione in corso…", "Può richiedere alcuni minuti")
        self.b_next.state(["disabled"])
        self.step_lbl = ttk.Label(self.body, text="", style="Title.TLabel")
        self.step_lbl.pack(anchor="w")
        self.bar = ttk.Progressbar(self.body, mode="determinate")
        self.bar.pack(fill="x", pady=8)
        frame = ttk.Frame(self.body)
        frame.pack(fill="both", expand=True)
        self.log_txt = tk.Text(frame, height=14, wrap="word", font=("TkFixedFont", 9), bg="#2b2330", fg="#f3e9f0",
                               relief="flat", padx=8, pady=6, state="disabled")
        sb = ttk.Scrollbar(frame, command=self.log_txt.yview)
        self.log_txt.config(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.log_txt.pack(side="left", fill="both", expand=True)
        self._busy = True
        threading.Thread(target=self.run_steps, daemon=True).start()
        self.after(100, self.poll)

    def page_done(self):
        self.clear()
        self.header("Fatto!", "Le dipendenze sono installate")
        ttk.Label(self.body, text=f"Avvia {APP}: al primo avvio ti chiede chiave, avatar, voce e nome.",
                  style="Title.TLabel", wraplength=620).pack(anchor="w")
        self.hint("Per cambiarli in seguito: tasto destro sull'avatar → Impostazioni…\n"
                  "Per avviarla dal terminale:  ./avvia.sh" + ("  (Windows: avvia.bat)" if IS_WIN else ""))
        self.b_cancel.pack_forget()
        self.b_next.config(text=f"Avvia {APP}", command=self.finish)
        self.b_next.state(["!disabled"])

    def finish(self):
        try:
            launch_app()
        except OSError as e:
            messagebox.showerror(APP, f"Non riesco ad avviare l'app: {e}")
            return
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
            if line.strip():
                self.log("  " + line.rstrip()[-300:])
        if p.wait() != 0:
            raise RuntimeError(f"il comando è terminato con errore (codice {p.returncode})")

    def run_steps(self):
        npm = shutil.which("npm")
        steps = [
            ("Creo l'ambiente Python", lambda: self.run([sys.executable, "-m", "venv", str(BACKEND / ".venv")])),
            ("Aggiorno pip", lambda: self.run([str(venv_python()), "-m", "pip", "install", "--upgrade", "pip"])),
            ("Installo le librerie del backend (qualche minuto)",
             lambda: self.run([str(venv_python()), "-m", "pip", "install", "-r", str(BACKEND / "requirements.txt")])),
            ("Installo l'avatar (Electron)", lambda: self.run([npm, "install"], cwd=FRONTEND)),
            ("Controllo l'installazione", lambda: self.run([str(venv_python()), "-m", "waifu", "selftest"], cwd=BACKEND)),
        ]
        if self.v_shortcut.get():
            steps.append(("Creo il collegamento", create_shortcuts))
        if self.audio and self.audio.conflict and self.v_fix_audio.get():
            steps.append(("Sistemo l'audio (microfono)", self.fix_audio))
        title = ""
        try:
            for i, (title, fn) in enumerate(steps):
                self.q.put(("step", (i, len(steps), title)))
                fn()
            self.q.put(("done", None))
        except Exception as e:  # noqa: BLE001
            self.q.put(("error", f"{title}: {e}"))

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
                    self.page_done()
                    return
                elif kind == "error":
                    self._busy = False
                    self.step_lbl.config(text="Installazione non riuscita", style="Bad.TLabel")
                    self.log(f"ERRORE: {data}")
                    self.after(50, lambda: messagebox.showerror(APP, f"{data}\n\nControlla il registro, correggi e riprova."))
                    self.b_next.config(text="Riprova", command=self.install)
                    self.b_next.state(["!disabled"])
        except queue.Empty:
            pass
        self.after(100, self.poll)


if __name__ == "__main__":
    Installer().mainloop()
