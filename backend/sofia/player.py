"""Lettore musicale di sofIA, per i dispositivi senza altre app (il chiosco sul mini PC).

«Metti Vasco Rossi» → cerca su YouTube con yt-dlp e suona solo l'audio con mpv, senza finestre. Una ricerca
diventa una scaletta di brani (successivo e precedente funzionano). sofIA comanda mpv dal suo socket JSON:
pausa, avanti, volume, e abbassa la musica mentre ascolta o parla.

Servono mpv e yt-dlp (con un runtime JavaScript come deno, che yt-dlp usa per YouTube): li installa lo script del
chiosco. Senza, lo strumento non c'è.
"""
from __future__ import annotations

import atexit
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from typing import Callable

DUCK_VOLUME = 25  # % del volume della musica mentre sofIA ascolta o parla


def kill_orphans():
    """mpv rimasti da un backend precedente (aggiornamento, chiusura di colpo): nessuno li comanda più e suonerebbero
    finché il brano non finisce. Si riconoscono dal socket, che porta il pid del backend che li ha avviati."""
    try:
        import psutil
    except ImportError:
        return
    prefix = "--input-ipc-server=" + os.path.join(tempfile.gettempdir(), "sofia-mpv-")
    for proc in psutil.process_iter(["pid", "cmdline"]):
        try:
            arg = next((a for a in proc.info["cmdline"] or [] if a.startswith(prefix)), None)
            if not arg:
                continue
            owner = int(arg[len(prefix):].removesuffix(".sock"))
            if owner != os.getpid():
                print(f"[musica] fermo un lettore rimasto da prima (pid {proc.pid})")
                proc.terminate()
        except (psutil.Error, ValueError):
            continue


def available() -> bool:
    return bool(shutil.which("mpv") and shutil.which("yt-dlp"))


class Player:
    def __init__(self, on_change: Callable[[dict], None] = lambda msg: None, results: int = 15):
        self.on_change = on_change   # {"type": "now_playing", "title": ..., "playing": bool} per l'avatar
        self.results = results
        self.proc: subprocess.Popen | None = None
        self.sock_path = os.path.join(tempfile.gettempdir(), f"sofia-mpv-{os.getpid()}.sock")
        self.volume = 70             # volume scelto (quello vero scende mentre sofIA parla)
        self.ducked = False
        self.query = ""
        self._lock = threading.Lock()
        self._last: dict = {}
        threading.Thread(target=self._watch, daemon=True, name="sofia-musica").start()
        kill_orphans()
        atexit.register(self.stop, quiet=True)  # alla chiusura del backend la musica si ferma con lui

    # -------------------------------------------------------------- comandi

    def play(self, query: str) -> str:
        query = " ".join(query.split())[:200]
        if not query:
            return "Dimmi cosa vuoi ascoltare."
        self.stop(quiet=True)
        try:
            os.unlink(self.sock_path)
        except OSError:
            pass
        cmd = [
            "mpv", "--no-video", "--no-terminal", "--idle=no", "--force-window=no",
            f"--input-ipc-server={self.sock_path}",
            f"--volume={DUCK_VOLUME if self.ducked else self.volume}",
            "--ytdl-format=bestaudio/best",
            f"ytdl://ytsearch{self.results}:{query}",
        ]
        # Gli errori di mpv (e di yt-dlp, che mpv avvia) in un file: se non parte niente, il motivo va nel log.
        err = tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace")
        try:
            self.proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                         stderr=err, start_new_session=True)
        except OSError as e:
            err.close()
            return f"Non riesco ad avviare il lettore: {e}"
        self.query = query
        # La ricerca su YouTube richiede qualche secondo: aspetta che parta davvero (o che fallisca).
        deadline = time.time() + 25
        while time.time() < deadline:
            if self.proc.poll() is not None:
                err.seek(0)
                lines = [ln.strip() for ln in err.read().splitlines() if ln.strip()]
                err.close()
                print(f"[musica] mpv è uscito (codice {self.proc.returncode}) cercando «{query}»")
                for ln in lines[-6:]:
                    print(f"[musica]   {ln[:300]}")
                if any("not a bot" in ln for ln in lines):
                    return (f"YouTube non mi lascia suonare «{query}»: mi chiede di dimostrare che non sono un "
                            "programma. Di solito passa da solo: riprova fra qualche minuto.")
                return f"Il lettore si è chiuso senza suonare niente per «{query}» (il motivo è nel registro)."
            title = self._get("media-title")
            if title and not str(title).startswith("ytsearch"):
                err.close()
                return f"Sto suonando: {title} (ricerca «{query}», {self.results} brani)."
            time.sleep(0.5)
        err.close()
        return f"Sto cercando «{query}»: partirà tra poco."

    def control(self, action: str, level: int | None = None) -> str:
        result = self._control(action, level)
        self._notify()  # la barra del brano si aggiorna subito, non al prossimo giro di _watch
        return result

    def _control(self, action: str, level: int | None = None) -> str:
        if not self.active:
            return "Non sto suonando niente."
        if action == "play_pausa":
            self._command(["cycle", "pause"])
            return "In pausa." if self._get("pause") else "Riprendo."
        if action == "pausa":
            self._set("pause", True)
            return "In pausa."
        if action == "riprendi":
            self._set("pause", False)
            return "Riprendo."
        if action == "successivo":
            self._command(["playlist-next", "force"])
            return "Brano successivo."
        if action == "precedente":
            self._command(["playlist-prev", "force"])
            return "Brano precedente."
        if action == "stop":
            self.stop()
            return "Musica fermata."
        if action == "volume" and level is not None:
            self.volume = max(0, min(100, int(level)))
            if not self.ducked:
                self._set("volume", self.volume)
            return f"Musica al {self.volume}%."
        return "Comando non valido."

    def stop(self, quiet: bool = False):
        with self._lock:
            proc, self.proc = self.proc, None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        if not quiet:
            self._notify(force=True)

    def current_volume(self) -> int:
        """Volume scelto per la musica (non quello abbassato mentre sofIA parla)."""
        return self.volume

    def duck(self, on: bool):
        """Musica più bassa mentre sofIA ascolta o parla, poi torna com'era."""
        if on == self.ducked:
            return
        self.ducked = on
        if self.active:
            self._set("volume", min(DUCK_VOLUME, self.volume) if on else self.volume)

    # -------------------------------------------------------------- stato

    @property
    def active(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    @property
    def playing(self) -> bool:
        return self.active and self._get("pause") is False and self._get("idle-active") is not True

    def now(self) -> dict:
        if not self.active:
            return {"type": "now_playing", "playing": False, "title": ""}
        title = self._get("media-title") or ""
        if str(title).startswith("ytsearch"):
            title = ""
        return {"type": "now_playing", "playing": bool(self.playing), "title": str(title), "query": self.query,
                "volume": self.volume}

    def karaoke(self, fresh: bool = False) -> dict | None:
        """Per il karaoke: canzone, artista (dal titolo del video), durata e punto in cui è (secondi)."""
        title = str(self.now().get("title") or "")
        if not title:
            return None
        from .karaoke import split_title
        song, artist = split_title(title)
        return {"song": song, "artist": artist, "playing": self.playing,
                "seconds": float(self._get("duration") or 0), "position": float(self._get("time-pos") or 0)}

    def _notify(self, force: bool = False):
        msg = self.now()
        if force or msg != self._last:
            self._last = msg
            self.on_change(msg)

    def _watch(self):
        while True:
            time.sleep(2)
            if self.proc is not None or self._last.get("title"):
                if self.proc is not None and self.proc.poll() is not None:
                    self.proc = None  # la scaletta è finita
                self._notify()

    # -------------------------------------------------------------- socket di mpv

    def _request(self, command: list) -> dict | None:
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                s.settimeout(2)
                s.connect(self.sock_path)
                s.sendall((json.dumps({"command": command}) + "\n").encode())
                buf = b""
                while True:
                    chunk = s.recv(65536)
                    if not chunk:
                        return None
                    buf += chunk
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        msg = json.loads(line)
                        if "event" not in msg:  # mpv manda anche eventi: serve la risposta
                            return msg
        except (OSError, ValueError):
            return None

    def _command(self, command: list) -> bool:
        r = self._request(command)
        return bool(r and r.get("error") == "success")

    def _get(self, prop: str):
        r = self._request(["get_property", prop])
        return r.get("data") if r and r.get("error") == "success" else None

    def _set(self, prop: str, value) -> bool:
        return self._command(["set_property", prop, value])
