"""Karaoke: il testo della canzone in corso, riga per riga a tempo.

I testi vengono da LRCLIB (lrclib.net), archivio libero e senza chiave: Spotify non li dà alle app. A LRCLIB si
mandano solo titolo, artista e durata del brano. I testi restano in memoria finché sofIA è accesa, mai su disco.
"""
from __future__ import annotations

import json
import random
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

API = "https://lrclib.net/api"
STAMP = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")
# Roba dei titoli di YouTube e delle ristampe che non fa parte del nome della canzone.
EXTRA = re.compile(r"\s*[(\[][^)\]]*(official|video|audio|lyric|testo|remaster|live|hd|4k|visual|karaoke)[^)\]]*[)\]]"
                   r"|\s+-\s+[^-]*(remaster|version|edit)[^-]*$", re.I)


def clean_title(title: str) -> str:
    return EXTRA.sub("", title).strip() or title.strip()


def split_title(title: str) -> tuple[str, str]:
    """«Artista - Canzone (Official Video)» → (canzone, artista); senza trattino l'artista è vuoto."""
    title = clean_title(title)
    artist, sep, song = title.partition(" - ")
    return (song.strip(), artist.strip()) if sep and song.strip() else (title, "")


def parse_lrc(text: str) -> list[dict]:
    """[{"t": millisecondi, "text": riga}] in ordine di tempo (una riga può avere più tempi: i ritornelli)."""
    lines = []
    for raw in text.splitlines():
        stamps = STAMP.findall(raw)
        words = STAMP.sub("", raw).strip()
        lines += [{"t": int((int(m) * 60 + float(s)) * 1000), "text": words} for m, s in stamps]
    return sorted(lines, key=lambda x: x["t"])


def _get(path: str, params: dict):
    req = urllib.request.Request(f"{API}/{path}?{urllib.parse.urlencode(params)}", headers={"User-Agent": "sofIA"})
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


class Lyrics:
    def __init__(self):
        self._cache: dict[tuple, dict] = {}
        self._lock = threading.Lock()

    def find(self, song: str, artist: str, seconds: float) -> dict:
        """{"lines": [...]} a tempo, {"plain": testo} senza tempi, {"instrumental": True} oppure {} se non c'è.

        Solleva OSError o ValueError se LRCLIB non risponde (e allora non si ricorda niente: si può riprovare)."""
        key = (song.lower(), artist.lower(), round(seconds))
        with self._lock:
            if key in self._cache:
                return self._cache[key]
        found = self._search(song, artist, seconds)
        with self._lock:
            if len(self._cache) > 50:
                self._cache.clear()
            self._cache[key] = found
        return found

    def _search(self, song: str, artist: str, seconds: float) -> dict:
        hits = []
        if artist and seconds:
            exact = _get("get", {"track_name": song, "artist_name": artist, "duration": round(seconds)})
            if exact and (exact.get("syncedLyrics") or exact.get("instrumental")) \
                    and abs((exact.get("duration") or 0) - seconds) <= 3:
                return self._pack(exact)
            hits += [exact] if exact else []
        params = {"track_name": clean_title(song)} | ({"artist_name": artist} if artist else {})
        hits += _get("search", params if artist else {"q": clean_title(song)}) or []
        # Una versione di durata diversa andrebbe fuori tempo: a tempo solo entro 3 secondi, altrimenti testo fermo.
        near = [h for h in hits if h.get("syncedLyrics") and seconds and abs((h.get("duration") or 0) - seconds) <= 3]
        if near:
            return self._pack(min(near, key=lambda h: abs(h["duration"] - seconds)))
        plain = next((h["plainLyrics"] for h in hits if h.get("plainLyrics")), "") if artist else ""
        return {"plain": plain} if plain else {}

    @staticmethod
    def _pack(hit: dict) -> dict:
        lines = parse_lrc(hit.get("syncedLyrics") or "")
        return {"lines": lines} if lines else {"instrumental": True} if hit.get("instrumental") else {}


# Reazioni mentre si canta (scritta sullo schermo) e a fine canzone (a voce), dal voto più alto al più basso.
LIVE = [(75, "bene", ["Che voce!", "Intonazione perfetta!", "Wow!", "Da brividi!"]),
        (45, "cosi", ["Dai che ci siamo!", "Così, avanti!", "Si sente la passione!"]),
        (0, "male", ["Ahi ahi…", "Le mie orecchie!", "Questa nota da dove viene?"])]
FINAL = [(85, "{v} su dieci! Intonazione da applausi, voglio l'autografo!"),
         (65, "{v} su dieci! Gran bella voce, sul palco ci stai benissimo."),
         (45, "{v} su dieci! Qualche nota è scappata, ma il cuore c'era."),
         (25, "{v} su dieci. Originale, diciamo: una versione che non avevo mai sentito!"),
         (0, "{v} su dieci. Ti voglio bene lo stesso, ma i vetri di casa un po' meno!")]


class Karaoke:
    """Acceso: segue il brano in corso e manda allo schermo il testo (quando cambia canzone) e il punto in cui è."""

    def __init__(self, player: Callable[[], Any], send: Callable[[dict], None]):
        self.player, self.send = player, send
        self.say: Callable[[str], None] = lambda text: None     # li imposta assistant.py
        self.idle: Callable[[], bool] = lambda: True
        self.judge = None        # intonazione.Listener, se si può ascoltare
        try:
            from .intonazione import Listener
            if Listener.available():
                self.judge = Listener(lambda: self.idle())
        except ImportError as e:
            print(f"[karaoke] niente voti: {e}")
        self._react_at = 0.0
        self.lyrics = Lyrics()
        self.on = False
        self._run = 0  # ogni accensione ha il suo numero: il giro di prima, se c'è ancora, smette
        self._lock = threading.Lock()

    def start(self) -> str:
        now = self._now(fresh=True)
        if not now:
            return "Non sta suonando niente: prima serve una canzone (play_music), poi il karaoke."
        with self._lock:
            self.on = True
            self._run += 1
            run = self._run
        found = self._show(now)
        if self.judge:
            self.judge.start()
        self._react_at = time.monotonic() + 12
        threading.Thread(target=self._follow, args=(run, self._key(now)), daemon=True, name="sofia-karaoke").start()
        name = f"«{now['song']}»" + (f" di {now['artist']}" if now["artist"] else "")
        if found.get("lines"):
            return f"Karaoke acceso: il testo di {name} scorre a tempo sullo schermo."
        if found.get("plain"):
            return f"Karaoke acceso: di {name} c'è il testo, ma senza i tempi, quindi non scorre da solo."
        if found.get("instrumental"):
            return f"{name} è un brano strumentale: non c'è niente da cantare."
        if found.get("error"):
            return "Karaoke acceso, ma l'archivio dei testi non risponde: riprova tra poco."
        return f"Karaoke acceso, ma per {name} non ho trovato il testo. Con la prossima canzone riprovo da sola."

    def stop(self) -> str:
        with self._lock:
            was, self.on = self.on, False
            self._run += 1
        if was:
            self._vote()
            if self.judge:
                self.judge.stop()
        self.send({"type": "karaoke", "on": False})
        return "Karaoke chiuso, la musica continua." if was else "Il karaoke era già chiuso."

    def toggle(self):
        if self.on:
            self.stop()
        else:
            self.start()

    def _react(self):
        """Ogni 12 secondi circa, se qualcuno sta cantando."""
        if not self.judge or time.monotonic() < self._react_at or not self.idle():
            return
        score = self.judge.recent()
        if score is None:
            return
        self._react_at = time.monotonic() + 12
        mood, texts = next((m, t) for low, m, t in LIVE if score >= low)
        print(f"[karaoke] intonazione degli ultimi secondi: {score}")
        self.send({"type": "karaoke_reazione", "mood": mood, "text": random.choice(texts)})

    def _vote(self):
        """A fine canzone (o chiudendo) il voto a voce, se si è cantato per almeno 12 secondi."""
        if not self.judge:
            return
        seconds, score, shift = self.judge.take()
        if seconds < 12:
            return
        print(f"[karaoke] voto {score}, cantato per {seconds:.0f} secondi, scarto {shift / 4:+g} semitoni")
        text = next(t for low, t in FINAL if score >= low).format(v=max(1, round(score / 10)))
        self.say(text)

    def _now(self, fresh: bool = False) -> dict | None:
        player = self.player()
        return player.karaoke(fresh) if player else None

    @staticmethod
    def _key(now: dict) -> tuple:
        return now["song"], now["artist"], round(now["seconds"])

    def _show(self, now: dict) -> dict:
        song = {"song": now["song"], "artist": now["artist"]}
        self.send({"type": "karaoke", "on": True, "loading": True, **song})
        try:
            found = self.lyrics.find(now["song"], now["artist"], now["seconds"])
        except (OSError, ValueError) as e:
            print(f"[karaoke] LRCLIB non risponde: {e}")
            found = {"error": True}
        now = self._now() or now  # la ricerca ha preso tempo
        if self.on:
            self.send({"type": "karaoke", "on": True, **song, **found, **self._clock(now)})
        return found

    @staticmethod
    def _clock(now: dict) -> dict:
        return {"position": round(now["position"] * 1000), "playing": now["playing"]}

    def _follow(self, run: int, shown: tuple):
        idle = 0
        while True:
            time.sleep(1)
            if run != self._run:
                return
            try:
                now = self._now()
                if not now:
                    idle += 1
                    if idle >= 8:  # musica finita o fermata (tra due brani passa qualche secondo)
                        self.stop()
                        return
                    continue
                idle = 0
                if now["seconds"] and self._key(now) != shown:
                    shown = self._key(now)
                    self._vote()
                    self._show(now)
                elif run == self._run:
                    self.send({"type": "karaoke_time", **self._clock(now)})
                    if now["playing"]:
                        self._react()
            except Exception as e:  # noqa: BLE001  (il thread non deve morire)
                print(f"[karaoke] {e}")
