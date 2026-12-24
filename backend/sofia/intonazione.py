"""Karaoke: chi canta è intonato? Confronta le note della voce (microfono) con quelle della canzone (casse).

Il microfono del chiosco è già ripulito dalla musica (cancellazione dell'eco di PipeWire), quindi la voce si sente da
sola. La melodia esatta non si conosce: si guarda se le note cantate ci sono anche nella musica in quel momento, e
quanto ci stanno meglio lì che spostate più su o più giù (chi stona sta bene, o male, dappertutto). È un gioco, non una
gara. L'audio si analizza al volo e non si salva da nessuna parte.
"""
from __future__ import annotations

import shutil
import subprocess
import threading
from collections import deque
from typing import Callable

import numpy as np

RATE, N, HOP = 16000, 2048, 256
FRAMES = RATE / HOP                       # fotogrammi al secondo
STEP = RATE / N
CANDIDATES = 100 * 2 ** (np.arange(0, 36, 0.25) / 12)   # note possibili: 100-800 Hz, a quarti di semitono
CLASSES = 48                              # quarti di semitono in un'ottava
WINDOW = np.hanning(N)
SINGING = 26                              # dB: misurati sul NUC 42-48 cantando, 8-16 con la sola musica nella stanza
BLOCK = 32                                # fotogrammi per volta (mezzo secondo)


def _spectra(x: np.ndarray) -> np.ndarray:
    return np.abs(np.fft.rfft(np.lib.stride_tricks.sliding_window_view(x, N)[::HOP] * WINDOW, axis=1))


def _pitch(a: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Nota (indice in CANDIDATES) e quanto è chiara, per ogni fotogramma: somma delle prime 5 armoniche."""
    a = a / (a.mean(1, keepdims=True) + 1e-9)
    total = np.zeros((len(a), len(CANDIDATES)))
    for h in range(1, 6):
        pos = CANDIDATES * h / STEP
        i = pos.astype(int)
        frac = pos - i
        total += (a[:, i] * (1 - frac) + a[:, i + 1] * frac) * 0.8 ** (h - 1)
    return total.argmax(1), total.max(1) / (np.median(total, 1) + 1e-9)


_BINS = np.arange(25, 260)                 # 200-2000 Hz: sotto le note sono troppo vicine per distinguerle
_BIN_CLASS = np.round(CLASSES * np.log2(_BINS * STEP / 100)).astype(int) % CLASSES


def _chroma(a: np.ndarray) -> np.ndarray:
    out = np.zeros((len(a), CLASSES))
    for b, c in zip(_BINS, _BIN_CLASS):
        out[:, c] += a[:, b]
    return out


class Scorer:
    """Riceve voce e musica a pezzi uguali e tiene, per ogni fotogramma cantato, l'accordo con la musica della nota spostata di
    0-47 quarti di semitono."""

    def __init__(self):
        self.voice = np.zeros(0)
        self.music = np.zeros(0)
        self.recent: deque = deque(maxlen=int(8 * FRAMES))   # solo fotogrammi cantati
        self.reset()

    def reset(self):
        self.total = np.zeros(CLASSES)
        self.sung = 0
        self.frames = 0
        self.recent.clear()

    def feed(self, voice: np.ndarray, music: np.ndarray, count: bool = True):
        self.voice = np.concatenate([self.voice, voice])
        self.music = np.concatenate([self.music, music])
        need = N + (BLOCK - 1) * HOP
        while min(len(self.voice), len(self.music)) >= need:
            v, m = _spectra(self.voice[:need]), _spectra(self.music[:need])
            self.voice, self.music = self.voice[BLOCK * HOP:], self.music[BLOCK * HOP:]
            if count:
                self._block(v, m)

    def _block(self, v: np.ndarray, m: np.ndarray):
        level = 10 * np.log10(np.sum(v[:, 16:440] ** 2, 1) + 1e-9)
        note, clear = _pitch(v)
        self.frames += len(v)
        # Mezzo secondo di musica insieme: voce e casse non sono allineate al centesimo.
        chroma = _chroma(m).mean(0)
        if chroma.max() < 1e-3:
            return   # non suona niente
        chroma = chroma / chroma.max()
        for n in note[(level > SINGING) & (clear > 2.2)]:
            fit = chroma[(n + np.arange(CLASSES)) % CLASSES]
            self.total += fit
            self.recent.append(fit)
            self.sung += 1

    @staticmethod
    def _score(fit: np.ndarray) -> tuple[int, int]:
        """(voto 0-100, scarto in quarti di semitono: negativo = canta un po' sotto).

        Rapporto tra l'accordo vero e quello medio di tutti gli spostamenti: 1 = a caso, 1,7 = intonato. Mezzo semitono
        sopra o sotto per tutta la canzone si perdona quasi del tutto: a orecchio capita a chiunque."""
        base = fit.mean() + 1e-9
        ratio, shift = max((fit[d] / base - 0.04 * abs(d), d) for d in range(-2, 3))
        return int(round(100 * min(1.0, max(0.0, (ratio - 1.0) / 0.7)))), -shift

    @property
    def seconds(self) -> float:
        return self.sung / FRAMES

    def score(self) -> tuple[int, int]:
        return self._score(self.total)

    def recent_score(self) -> int | None:
        """Gli ultimi secondi cantati, None se sono troppo pochi."""
        return self._score(np.sum(self.recent, 0))[0] if len(self.recent) >= 4 * FRAMES else None


class Listener:
    """Ascolta microfono e casse (parec) mentre il karaoke è aperto."""

    def __init__(self, idle: Callable[[], bool]):
        self.idle = idle          # False mentre sofIA parla o ascolta: quei momenti non contano
        self.scorer = Scorer()
        self.lock = threading.Lock()
        self.procs: list[subprocess.Popen] = []

    @staticmethod
    def available() -> bool:
        return bool(shutil.which("parec"))

    def start(self):
        self.stop()
        self.scorer = Scorer()
        cmd = ["parec", "--raw", f"--rate={RATE}", "--channels=1", "--format=s16le", "--latency-msec=100", "-d"]
        try:
            procs = [subprocess.Popen(cmd + [d], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL) for d in ("@DEFAULT_SOURCE@", "@DEFAULT_MONITOR@")]
        except OSError as e:
            print(f"[karaoke] non riesco ad ascoltare: {e}")
            return
        self.procs = procs
        threading.Thread(target=self._read, args=(procs,), daemon=True, name="sofia-intonazione").start()

    def stop(self):
        procs, self.procs = self.procs, []
        for p in procs:
            p.terminate()
            try:
                p.wait(timeout=2)
            except subprocess.TimeoutExpired:
                p.kill()

    def _read(self, procs: list[subprocess.Popen]):
        size = RATE // 4 * 2
        while procs is self.procs:
            chunks = [p.stdout.read(size) for p in procs]
            if any(len(c) < size for c in chunks):
                return
            voice, music = (np.frombuffer(c, "<i2") / 32768 for c in chunks)
            try:
                with self.lock:
                    self.scorer.feed(voice, music, self.idle())
            except Exception as e:  # noqa: BLE001  (il thread non deve morire)
                print(f"[karaoke] intonazione: {e}")

    def take(self) -> tuple[float, int, int]:
        """(secondi cantati, voto, scarto) della canzone finita, e si riparte da zero."""
        with self.lock:
            result = (self.scorer.seconds, *(self.scorer.score() if self.scorer.sung else (0, 0)))
            self.scorer.reset()
        return result

    def recent(self) -> int | None:
        with self.lock:
            score = self.scorer.recent_score()
            if score is not None:
                self.scorer.recent.clear()   # la prossima reazione riguarda quello che si canta da adesso
        return score
