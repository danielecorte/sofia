# Runtime hook di PyInstaller: su Linux sounddevice cerca PortAudio solo tra le librerie di
# sistema (ctypes.util.find_library). Se il sistema non ce l'ha, usa quella inclusa nel pacchetto.
import ctypes.util
import os
import sys

if sys.platform.startswith("linux"):
    _bundled = os.path.join(getattr(sys, "_MEIPASS", ""), "portaudio", "libportaudio.so.2")
    _orig = ctypes.util.find_library

    def _find_library(name):
        found = _orig(name)
        if found is None and name == "portaudio" and os.path.exists(_bundled):
            return _bundled
        return found

    ctypes.util.find_library = _find_library
