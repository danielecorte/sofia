# -*- mode: python ; coding: utf-8 -*-
# Backend di sofIA congelato con PyInstaller (cartella, non file unico: si avvia più in fretta).
# Uso (dalla cartella backend, con le dipendenze installate):  pyinstaller --noconfirm sofia-backend.spec
import ctypes.util
import os
import sys

from PyInstaller.utils.hooks import collect_all, collect_submodules

datas = [("../config.example.yaml", ".")]
binaries = []
hiddenimports = collect_submodules("sofia")

# Pacchetti con librerie native o file di dati (modelli VAD, dati di espeak, modelli di documenti).
for pkg in (
    "faster_whisper", "ctranslate2", "onnxruntime", "kokoro_onnx", "espeakng_loader", "phonemizer",
    "piper", "piper_tts", "tokenizers", "av", "pptx", "docx", "language_tags", "segments", "csvw",
    "_sounddevice_data", "icalendar", "recurring_ical_events", "x_wr_timezone", "tzdata",
    "cv2",
):
    try:
        d, b, h = collect_all(pkg)
    except Exception:  # pacchetto assente su questa piattaforma
        continue
    datas += d
    binaries += b
    hiddenimports += h

# Dati di Piper per lingue che non usiamo (ebraico, lituano, arabo): ~28 MB in meno.
_skip = ("piper_tts/hebrew", "piper_tts/lithuanian", "piper_tts/tashkeel", "piper_tts/train")
datas = [d for d in datas if not any(k in d[1].replace(os.sep, "/") for k in _skip)]
binaries = [b for b in binaries if not any(k in b[1].replace(os.sep, "/") for k in _skip)]

# Linux: PortAudio (microfono) incluso, per i sistemi che non ce l'hanno (vedi pyi_rth_portaudio.py).
if sys.platform.startswith("linux"):
    for d in ("/usr/lib/x86_64-linux-gnu", "/usr/lib64", "/usr/lib"):
        lib = os.path.join(d, "libportaudio.so.2")
        if os.path.exists(lib):
            binaries.append((os.path.realpath(lib), "portaudio"))
            break
    else:
        raise SystemExit("libportaudio.so.2 non trovata: installa libportaudio2 prima di compilare")

a = Analysis(
    ["run_backend.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    runtime_hooks=["pyi_rth_portaudio.py"],
    excludes=["piper_tts.train", "tkinter", "matplotlib", "torch", "tensorflow", "IPython", "pytest"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [("u", None, "OPTION")],  # output senza buffer: i log arrivano subito a Electron
    exclude_binaries=True,
    name="sofia-backend",
    console=True,  # serve stdout per comunicare con Electron; la finestra è nascosta da windowsHide
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="sofia-backend")
