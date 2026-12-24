"""Microfono e rilevamento della fine della frase (VAD)."""
from __future__ import annotations

import collections
import queue
import subprocess
import sys
import time
from typing import Callable, Optional

import numpy as np

SAMPLE_RATE = 16000
FRAME_MS = 30
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000  # 480 campioni = 960 byte


class SileroVad:
    """Rilevatore di voce Silero (modello ONNX incluso in faster-whisper), in streaming.

    Stessa interfaccia di webrtcvad: is_speech(frame) su blocchi int16 a 16 kHz. Distingue
    la voce dai rumori costanti (ventole, fruscio del microfono) molto meglio di WebRTC.
    threshold: probabilità minima di voce 0-1 (più alta = più severo).
    """

    WINDOW = 512   # campioni per inferenza (32 ms)
    CONTEXT = 64   # campioni del blocco precedente richiesti dal modello

    def __init__(self, threshold: float = 0.5):
        from faster_whisper.vad import get_vad_model

        self.session = get_vad_model().session
        self.threshold = float(threshold)
        self.reset()

    def reset(self):
        self.h = np.zeros((1, 1, 128), dtype=np.float32)
        self.c = np.zeros((1, 1, 128), dtype=np.float32)
        self.context = np.zeros(self.CONTEXT, dtype=np.float32)
        self.buffer = np.zeros(0, dtype=np.float32)
        self.prob = 0.0
        self.active = False

    def is_speech(self, frame: bytes, sample_rate: int = SAMPLE_RATE) -> bool:
        x = np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0
        self.buffer = np.concatenate([self.buffer, x])
        while len(self.buffer) >= self.WINDOW:
            chunk, self.buffer = self.buffer[: self.WINDOW], self.buffer[self.WINDOW :]
            inp = np.concatenate([self.context, chunk])[None, :]
            out, self.h, self.c = self.session.run(None, {"input": inp, "h": self.h, "c": self.c})
            self.context = chunk[-self.CONTEXT :]
            self.prob = float(np.asarray(out).reshape(-1)[0])
        # Isteresi: per restare "in voce" basta una probabilità un po' più bassa.
        limit = self.threshold - 0.15 if self.active else self.threshold
        self.active = self.prob >= limit
        return self.active


class Microphone:
    """Legge il microfono in blocchi da 30 ms (int16 mono a 16 kHz)."""

    def __init__(self, device=None):
        try:
            import sounddevice as sd
        except OSError as e:  # PortAudio mancante (Linux: libportaudio2)
            raise RuntimeError(
                "Libreria PortAudio non trovata. Su Debian/Ubuntu: sudo apt install libportaudio2"
            ) from e
        self._q: queue.Queue[bytes] = queue.Queue(maxsize=500)
        self.enabled = True
        self.last_frame = time.monotonic()  # ultimo blocco arrivato dalla scheda audio (anche se in pausa)
        # Saturazione: campioni al massimo sul totale, a finestre di 5 secondi.
        self._clip = [0, 0]
        self._clip_start = time.monotonic()
        self.clip_ratio = 0.0  # ultima finestra completa
        self.clip_window = 0   # quante finestre finora: per non contare due volte la stessa
        self.taps: list[Callable[[np.ndarray], None]] = []  # altri ascoltatori (es. l'orecchio per la musica)
        self._stream = sd.RawInputStream(
            samplerate=SAMPLE_RATE,
            blocksize=FRAME_SAMPLES,
            channels=1,
            dtype="int16",
            device=device,
            callback=self._callback,
        )

    def _callback(self, indata, frames, time_info, status):  # thread audio
        now = time.monotonic()
        self.last_frame = now
        a = np.frombuffer(indata, dtype=np.int16)
        self._clip[0] += int(np.count_nonzero((a >= 32000) | (a <= -32000)))
        self._clip[1] += a.size
        if now - self._clip_start >= 5:
            self.clip_ratio = self._clip[0] / max(1, self._clip[1])
            self.clip_window += 1
            self._clip = [0, 0]
            self._clip_start = now
        if not self.enabled:
            return
        for tap in self.taps:
            tap(a)
        try:
            self._q.put_nowait(bytes(indata))
        except queue.Full:
            pass  # il consumatore è indietro: scarta

    def start(self):
        self.last_frame = time.monotonic()
        self._stream.start()

    def silent_for(self) -> float:
        """Secondi da quando la scheda audio non manda più nulla (0 se funziona)."""
        return time.monotonic() - self.last_frame

    def stop(self):
        self._stream.stop()
        self._stream.close()

    def read(self, timeout: float = 0.1) -> Optional[bytes]:
        try:
            return self._q.get(timeout=timeout)
        except queue.Empty:
            return None

    def clear(self):
        """Scarta l'audio accumulato (es. mentre l'assistente parlava)."""
        while True:
            try:
                self._q.get_nowait()
            except queue.Empty:
                return


NO_AUDIO_MESSAGE = (
    "Il microfono non manda audio, quindi non ti sento. "
    + ("Su Linux succede quando PulseAudio e PipeWire sono attivi insieme, ad esempio dopo un aggiornamento "
       "del sistema: rilancia l'installer di sofIA (lo sistema lui) oppure installa pipewire-pulse."
       if sys.platform.startswith("linux") else
       "Controlla che sia collegato e che le app possano usarlo (Impostazioni → Privacy → Microfono).")
)


TOO_LOUD_MESSAGE = (
    "Il microfono è troppo alto: la voce arriva distorta e ti capisco male. Abbassane il volume "
    + ("nel mixer audio (di solito tra il 30 e il 50% va bene)." if sys.platform.startswith("linux") else
       "in Impostazioni → Sistema → Audio → Input (di solito tra il 30 e il 60% va bene).")
)


MIC_STEP, MIC_FLOOR = 10, 60  # % del volume di PipeWire: 60% sono circa -13 dB, più giù da lontano non si sentirebbe


def lower_mic() -> int | None:
    """Chiosco: abbassa di un passo il microfono vero (non quello virtuale senza eco). Il volume nuovo, o None se
    è già al minimo o non ci riesce. WirePlumber se lo ricorda anche dopo un riavvio."""
    def pactl(*args: str) -> str:
        return subprocess.run(["pactl", *args], capture_output=True, text=True, timeout=5, check=True).stdout

    try:
        names = [line.split("\t")[1] for line in pactl("list", "short", "sources").splitlines() if "\t" in line]
        real = [n for n in names if n.startswith("alsa_input.")]
        default = pactl("get-default-source").strip()
        # Come il filtro dell'eco (installa_chiosco.sh): prima un microfono USB, poi quello interno.
        source = default if default in real else next((n for n in real if ".usb-" in n), real[0] if real else None)
        if not source:
            return None
        now = int(pactl("get-source-volume", source).split("%")[0].split()[-1])
        if now <= MIC_FLOOR:
            return None
        new = max(MIC_FLOOR, now - MIC_STEP)
        pactl("set-source-volume", source, f"{new}%")
        return new
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


class UtteranceRecorder:
    """Registra una frase: aspetta che l'utente inizi a parlare e si ferma al silenzio."""

    def __init__(self, mic: Microphone, vad_threshold=0.5, silence_ms=900, max_utterance_s=30):
        self.mic = mic
        self.vad = SileroVad(vad_threshold)
        self.silence_frames = max(1, silence_ms // FRAME_MS)
        self.max_frames = int(max_utterance_s * 1000 // FRAME_MS)

    def record(self, start_timeout_s: float, should_abort: Callable[[], bool] = lambda: False) -> Optional[np.ndarray]:
        """Restituisce l'audio (int16) o None se nessuno ha parlato / interrotto."""
        start_limit = int(start_timeout_s * 1000 // FRAME_MS)
        preroll = collections.deque(maxlen=25)  # 750 ms prima dell'inizio rilevato
        window = collections.deque(maxlen=10)
        frames: list[bytes] = []
        started = False
        waited = 0
        trailing_silence = 0

        while True:
            if should_abort():
                return None
            frame = self.mic.read(timeout=0.2)
            if frame is None:
                if not self.mic.enabled:
                    return None
                waited += 7  # ~200 ms senza audio
                if not started and waited > start_limit:
                    return None
                continue
            if len(frame) != FRAME_SAMPLES * 2:
                continue
            voiced = self.vad.is_speech(frame, SAMPLE_RATE)

            if not started:
                waited += 1
                preroll.append(frame)
                window.append(voiced)
                # Inizio: almeno 6 frame su 10 contengono voce.
                if sum(window) >= 6:
                    started = True
                    frames.extend(preroll)
                elif waited > start_limit:
                    return None
                continue

            frames.append(frame)
            trailing_silence = 0 if voiced else trailing_silence + 1
            if trailing_silence >= self.silence_frames or len(frames) >= self.max_frames:
                break

        audio = np.frombuffer(b"".join(frames), dtype=np.int16)
        # Scarta frasi troppo brevi (colpi di tosse, rumori).
        if len(audio) < SAMPLE_RATE * 0.4:
            return None
        return audio
