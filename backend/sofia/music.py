"""C'è musica? Allora l'avatar balla.

Due fonti:
- un'altra app sul computer sta suonando (Spotify, un browser con un video, VLC...);
- il microfono sente musica nella stanza (stereo, TV): MusicEar, che ne misura anche il tempo,
  così l'avatar balla a ritmo (vale anche per la musica del computer, se esce dalle casse).

Ogni secondo manda all'avatar {"type": "music", "playing": bool, "bpm": float|None, "beat_ago": float|None}.
Conta solo con sofIA in attesa e dopo 2 secondi di fila, così la sua stessa voce non la fa ballare;
i suoni di sofIA (Electron e i suoi processi) sono esclusi.

- Linux: i lettori MPRIS (playerctl) che dicono «Playing»; senza playerctl, i flussi di
  PulseAudio/PipeWire non in pausa.
- Windows: le sessioni audio attive con un livello sopra lo zero (pycaw).
"""
from __future__ import annotations

import collections
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from typing import Callable

import numpy as np

IS_WIN = sys.platform == "win32"
_NO_WINDOW = 0x08000000 if IS_WIN else 0  # CREATE_NO_WINDOW


def _own_pids() -> set[int]:
    """Electron (che ha avviato il backend), tutti i suoi processi e il backend stesso."""
    pids = {os.getpid()}
    try:
        import psutil

        parent = psutil.Process(os.getppid())
        pids.add(parent.pid)
        pids.update(p.pid for p in parent.children(recursive=True))
    except Exception:  # noqa: BLE001
        pass
    return pids


def _run(cmd: list[str]) -> str:
    env = {**os.environ, "LC_ALL": "C"}  # l'output di pactl è tradotto: serve quello inglese
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=3, env=env).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _linux_mpris() -> bool | None:
    if not shutil.which("playerctl"):
        return None
    return any(line.strip() == "Playing" for line in _run(["playerctl", "-a", "status"]).splitlines())


def _linux_pulse(own: set[int]) -> bool | None:
    if not shutil.which("pactl"):
        return None
    out = _run(["pactl", "list", "sink-inputs"])
    for block in out.split("Sink Input #")[1:]:
        corked = "Corked: yes" in block
        pid = None
        for line in block.splitlines():
            line = line.strip()
            if line.startswith("application.process.id = "):
                try:
                    pid = int(line.split("=", 1)[1].strip().strip('"'))
                except ValueError:
                    pass
        if not corked and pid not in own:
            return True
    return False


_win_ready: bool | None = None


def _windows(own: set[int]) -> bool | None:
    global _win_ready
    if _win_ready is False:
        return None
    try:
        from pycaw.pycaw import AudioUtilities, IAudioMeterInformation  # type: ignore

        if not _win_ready:
            import comtypes  # type: ignore

            comtypes.CoInitialize()  # una volta, nel thread che controlla
            _win_ready = True
        for s in AudioUtilities.GetAllSessions():
            if s.State != 1 or not s.ProcessId or s.ProcessId in own:  # 1 = attiva
                continue
            meter = s._ctl.QueryInterface(IAudioMeterInformation)
            if meter.GetPeakValue() > 0.01:
                return True
        return False
    except Exception as e:  # noqa: BLE001
        print(f"[musica] controllo non disponibile su Windows: {e}")
        _win_ready = False
        return None


def music_playing(own: set[int]) -> bool | None:
    """True/False, o None se su questo sistema non si può sapere."""
    if IS_WIN:
        return _windows(own)
    if sys.platform.startswith("linux"):
        r = _linux_mpris()
        return r if r is not None else _linux_pulse(own)
    return None


# ------------------------------------------------------------------ musica dal microfono

class MusicEar:
    """Riconosce la musica dal microfono (16 kHz mono int16) e ne stima il tempo.

    La musica, a differenza del parlato e dei rumori, è continua (niente pause) e ha attacchi di note
    a intervalli regolari: si guarda l'autocorrelazione dell'«onset» (aumento di energia per bande)
    negli ultimi secondi. Nulla viene registrato o salvato: si tengono solo pochi numeri per blocco.
    """

    SR = 16000
    HOP = 240                      # 15 ms
    WIN = 512
    SECONDS = 8                    # finestra di analisi
    MIN_BPM, MAX_BPM = 70, 200     # fino al ska e al punk veloci

    def __init__(self):
        self._q: queue.Queue[tuple[np.ndarray, float]] = queue.Queue(maxsize=400)
        self._buf = np.zeros(0, dtype=np.float32)
        self._prev: np.ndarray | None = None
        self._window = np.hanning(self.WIN).astype(np.float32)
        n = int(self.SECONDS * self.SR / self.HOP)
        self._onset: collections.deque[float] = collections.deque(maxlen=n)
        self._db: collections.deque[float] = collections.deque(maxlen=n)
        self._low: collections.deque[float] = collections.deque(maxlen=n)   # onset dei bassi (cassa)
        self._t_last = 0.0         # istante dell'ultimo hop analizzato
        self._hops = 0
        self._votes: collections.deque[bool] = collections.deque(maxlen=4)
        self.playing = False
        self.bpm: float | None = None
        self.beat_time: float | None = None   # time.monotonic() di un battito
        self.strength = 0.0
        self._phase_doubts = 0
        # Bande da ~100 Hz a ~5 kHz, più strette in basso (come l'orecchio).
        edges = np.unique(np.geomspace(3, 160, 25).astype(int))
        self._bands = list(zip(edges[:-1], edges[1:]))
        self._n_low = sum(1 for _, b in self._bands if b <= 9)  # fino a ~280 Hz
        # Ogni banda rispetto a sé stessa: il livello recente (picco che cala in ~5 s) e la media dei suoi attacchi.
        # Così contano allo stesso modo bande forti e deboli: un microfono da conferenza o le casse di un PC
        # tagliano i bassi, e senza la grancassa il battito si legge dalle bande che restano.
        self._peak = np.full(len(self._bands), 1e-6)
        self._rise_avg = np.full(len(self._bands), 1e-3)
        threading.Thread(target=self._loop, daemon=True, name="orecchio-musica").start()

    def feed(self, samples: np.ndarray):
        """Dal thread audio: solo una copia in coda, il calcolo è altrove."""
        try:
            self._q.put_nowait((samples.astype(np.float32) / 32768.0, time.monotonic()))
        except queue.Full:
            pass

    def _loop(self):
        while True:
            block, t_end = self._q.get()
            self._buf = np.concatenate([self._buf, block])
            while len(self._buf) >= self.WIN:
                frame = self._buf[: self.WIN]
                self._buf = self._buf[self.HOP:]
                self._t_last = t_end - len(self._buf) / self.SR
                self._analyze_frame(frame)
                self._hops += 1
                if self._hops % 67 == 0:  # circa ogni secondo
                    self._evaluate()

    def _analyze_frame(self, frame: np.ndarray):
        rms = float(np.sqrt(np.mean(frame * frame)) + 1e-9)
        spec = np.abs(np.fft.rfft(frame * self._window))
        energy = np.array([spec[a:b].sum() for a, b in self._bands])
        self._peak = np.maximum(energy, self._peak * 0.997)
        bands = np.log1p(20 * energy / (self._peak + 1e-9))
        rise = np.zeros_like(bands) if self._prev is None else np.maximum(0.0, bands - self._prev)
        self._prev = bands
        self._rise_avg += 0.003 * (rise - self._rise_avg)  # media su ~5 s
        rise = rise / (self._rise_avg + 1e-3)
        self._onset.append(float(rise.sum()))
        self._low.append(float(rise[: self._n_low].sum()))
        self._db.append(20 * np.log10(rms))

    def _evaluate(self):
        hop_s = self.HOP / self.SR
        if len(self._onset) < 5 / hop_s:
            return
        db = np.array(self._db)
        o = np.array(self._onset)
        # Continuità: la musica non ha pause (il parlato sì); e dev'essere sopra il rumore di fondo.
        continuous = np.percentile(db, 10) > -55 and np.median(db) > -48 and \
            np.percentile(db, 10) > np.median(db) - 18
        # Ritmo: onset meno la sua media locale (~0,5 s), poi autocorrelazione.
        k = int(0.5 / hop_s)
        local = np.convolve(o, np.ones(k) / k, mode="same")
        x = np.maximum(0.0, o - local)
        x -= x.mean()
        ac = np.correlate(x, x, mode="full")[len(x) - 1:]
        if ac[0] <= 0:
            return self._vote(False)
        ac /= ac[0]
        lo = int(60 / (self.MAX_BPM * hop_s))
        hi = int(60 / (self.MIN_BPM * hop_s)) + 1
        lags = np.arange(lo, hi)
        bpms = 60 / (lags * hop_s)
        weight = np.exp(-0.5 * (np.log2(bpms / 120) / 0.9) ** 2)   # preferisce tempi intorno a 120
        # Conta anche il battito dopo: un tempo falso (2/3 o 3/2 di quello vero) torna una volta sola, quello vero sempre.
        twice_ac = np.array([ac[2 * L] if 2 * L < len(ac) else 0.0 for L in lags])
        i = int(np.argmax((ac[lo:hi] + 0.5 * np.maximum(0.0, twice_ac)) * weight))
        lag = float(lags[i])
        if 0 < i < len(lags) - 1:  # interpolazione parabolica: tempo più preciso
            a, b, c = ac[lo + i - 1], ac[lo + i], ac[lo + i + 1]
            den = a - 2 * b + c
            if den < 0:
                lag += 0.5 * (a - c) / den
        self.strength = float(ac[lo + i])
        # Battito vero: picco forte e ripetuto al doppio del periodo.
        twice = int(round(2 * lag))
        # (un picco molto netto basta da solo: in certi passaggi il battito doppio si perde tra gli strumenti)
        rhythmic = self.strength > 0.25 or (self.strength > 0.19 and twice < len(ac) and ac[twice] > 0.1)
        music = bool(continuous and rhythmic)
        if music:
            bpm = 60 / (lag * hop_s)
            self.bpm = bpm if not self.bpm or abs(bpm - self.bpm) > 4 else self.bpm + 0.3 * (bpm - self.bpm)
            # Fase: lo spostamento che allinea meglio un pettine di battiti agli onset recenti.
            period = lag
            low = np.array(self._low)
            low = np.maximum(0.0, low - np.convolve(low, np.ones(k) / k, mode="same"))
            # La cassa segna il battito; i piatti (spesso in levare) ingannerebbero la fase.
            mix = low / (low.max() + 1e-9) + 0.3 * np.maximum(0.0, x) / (x.max() + 1e-9)
            recent = mix[-int(4 / hop_s):]
            best, best_off = -1e9, 0.0
            for off in np.arange(0, period, 0.5):
                idx = (len(recent) - 1 - off - np.arange(0, len(recent), period)).astype(int)
                idx = idx[idx >= 0]
                score = recent[idx].sum()
                if score > best:
                    best, best_off = score, off
            self._update_phase(self._t_last - best_off * hop_s, 60 / self.bpm)
        self._vote(music)

    def _update_phase(self, beat_time: float, period: float):
        """Fase con memoria: piccoli aggiustamenti morbidi; un salto (es. mezza battuta, quando i piatti
        in levare ingannano la stima) si accetta solo se si ripete 3 volte di fila."""
        if self.beat_time is None:
            self.beat_time = beat_time
            return
        err = (beat_time - self.beat_time) / period
        err -= round(err)
        if abs(err) < 0.2:
            self.beat_time += 0.3 * err * period
            self._phase_doubts = 0
        else:
            self._phase_doubts += 1
            if self._phase_doubts >= 3:
                self.beat_time = beat_time
                self._phase_doubts = 0

    def _vote(self, music: bool):
        # Parte dopo 3 secondi su 4 di musica, si ferma dopo 4 secondi senza.
        self._votes.append(music)
        if not self.playing and sum(self._votes) >= 3:
            self.playing = True
        elif self.playing and not any(self._votes):
            self.playing = False
            self.bpm = self.beat_time = None  # il prossimo brano riparte da capo


# Altre fonti di musica che non si vedono dai processi: il lettore di sofIA (player.py) è un suo processo e
# verrebbe escluso come la sua voce.
EXTRA_SOURCES: list[Callable[[], bool]] = []


def _extra_playing() -> bool:
    for source in list(EXTRA_SOURCES):
        try:
            if source():
                return True
        except Exception:  # noqa: BLE001
            pass
    return False


def watch(send: Callable[[dict], None], state: Callable[[], str], ear: MusicEar | None = None):
    """Thread: manda all'avatar quando c'è (e quando finisce) la musica, con il tempo se lo conosce."""
    def loop():
        own = _own_pids()
        seconds = 0
        reported = None
        tick = 0
        apps_ok = True
        while True:
            time.sleep(1)
            tick += 1
            if tick % 30 == 0:
                own = _own_pids()  # Electron apre e chiude processi
            from_apps = music_playing(own) if apps_ok else None
            if from_apps is None:
                apps_ok = False  # su questo sistema non si può sapere: resta il microfono
            from_mic = bool(ear and ear.playing)
            if not apps_ok and ear is None and not EXTRA_SOURCES:
                return
            playing = bool(from_apps) or from_mic or _extra_playing()
            seconds = seconds + 1 if playing and state() == "idle" else 0
            now = seconds >= 2
            msg = {"type": "music", "playing": now, "bpm": None, "beat_ago": None}
            if now and from_mic and ear.bpm and ear.beat_time:
                msg["bpm"] = round(float(ear.bpm), 2)
                msg["beat_ago"] = round(float(time.monotonic() - ear.beat_time), 3)
            # Mentre balla manda sempre: il tempo e la fase si aggiornano.
            if now or reported is not False:
                send(msg)
            reported = now

    threading.Thread(target=loop, daemon=True, name="musica").start()
