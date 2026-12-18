"""Avvio del backend: python -m sofia  (oppure: python -m sofia profile|setup|verify-key|verify-ha)"""
from __future__ import annotations

import asyncio
import sys
import threading


def _exit_with_parent():
    """Se Electron si chiude di colpo (crash, kill), il backend non deve restare in giro."""
    import os
    import time

    parent = os.getppid()
    try:
        import psutil
    except ImportError:
        return
    while True:
        time.sleep(2)
        if not psutil.pid_exists(parent) or os.getppid() != parent:
            print("[backend] il programma principale è terminato: esco")
            _cleanup_and_exit()


def _cleanup_and_exit(*_args):
    """Uscita con pulizia: musica (mpv) e dispositivi Spotify si registrano con atexit, che però non scatta né con
    os._exit né col SIGTERM che Electron manda per chiudere il backend (aggiornamenti, riavvii)."""
    import atexit
    import os

    try:
        atexit._run_exitfuncs()
    finally:
        os._exit(0)


def main():
    # Electron legge l'output in UTF-8; su Windows la console userebbe cp1252 (l'eseguibile
    # congelato ignora PYTHONIOENCODING).
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    if len(sys.argv) > 1:  # comandi della procedura guidata
        from .setup_cli import run

        sys.exit(run(sys.argv[1:]))

    from .config import load_config, load_env_file
    from .server import Bridge

    load_env_file()
    cfg = load_config()
    bridge = Bridge(cfg["server"]["host"], int(cfg["server"]["port"]))
    from .music import MusicEar, watch

    ear = MusicEar()  # musica sentita dal microfono (stereo, TV): l'avatar balla a ritmo

    def start_assistant():
        bridge.send({"type": "loading", "progress": 0.03, "text": "Mi preparo…"})
        from .assistant import Assistant

        try:
            assistant = Assistant(cfg, bridge.send)
        except Exception as e:  # noqa: BLE001
            print(f"[errore] impossibile avviare l'assistente: {e}", file=sys.stderr)
            bridge.send({"type": "error", "message": str(e)})
            return
        bridge.on_message = assistant.handle_message
        assistant.mic.taps.append(ear.feed)
        assistant.ear = ear  # con la musica le voci sentite non contano per la noia
        assistant.run()

    threading.Thread(target=start_assistant, daemon=True, name="assistente").start()
    threading.Thread(target=_exit_with_parent, daemon=True, name="padre").start()
    import signal

    signal.signal(signal.SIGTERM, _cleanup_and_exit)
    watch(bridge.send, lambda: bridge.state, ear)  # con la musica l'avatar balla
    try:
        asyncio.run(bridge.serve_forever())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
