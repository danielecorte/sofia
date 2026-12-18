"""Punto d'ingresso dell'eseguibile congelato (PyInstaller): equivale a `python -m sofia`."""
import os
import sys

# Su Linux PyInstaller mette in LD_LIBRARY_PATH la cartella _internal con le sue librerie (es. libcrypto). I programmi
# di sistema avviati dal backend (systemctl, pactl, mpv...) la ereditano e caricano le librerie sbagliate:
# systemctl poweroff fallisce con «OPENSSL_3.4.0 not found». Al backend non serve più (il linker la legge solo
# all'avvio del processo), quindi si rimette il valore che c'era prima.
# Dentro una funzione: i runtime hook di PyInstaller (pyi_rth_portaudio.py) girano negli stessi globali di questo
# file, e un nome come _orig sovrascriverebbe il loro.
def _restore_library_path() -> None:
    if getattr(sys, "frozen", False) and sys.platform.startswith("linux"):
        before = os.environ.pop("LD_LIBRARY_PATH_ORIG", None)
        if before:
            os.environ["LD_LIBRARY_PATH"] = before
        else:
            os.environ.pop("LD_LIBRARY_PATH", None)


_restore_library_path()

from sofia.__main__ import main  # noqa: E402

if __name__ == "__main__":
    main()
