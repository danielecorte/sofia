# Runtime hook di PyInstaller: su Linux sounddevice cerca PortAudio solo tra le librerie di
# sistema (ctypes.util.find_library). Se il sistema non ce l'ha, usa quella inclusa nel pacchetto.
import ctypes.util
import os
import sys

if sys.platform.startswith("linux"):
    import glob

    # Lo spec copia il file vero (es. libportaudio.so.2.0.0), non il collegamento libportaudio.so.2: cerca entrambi.
    _base = getattr(sys, "_MEIPASS", "")
    _candidates = sorted(glob.glob(os.path.join(_base, "portaudio", "libportaudio.so*")))
    _candidates += [os.path.join(_base, "libportaudio.so.2")]
    _bundled = next((c for c in _candidates if os.path.exists(c)), None)
    _sofia_find_library_orig = ctypes.util.find_library

    def _find_library(name):
        found = _sofia_find_library_orig(name)
        if found is None and name == "portaudio" and _bundled:
            return _bundled
        return found

    ctypes.util.find_library = _find_library
