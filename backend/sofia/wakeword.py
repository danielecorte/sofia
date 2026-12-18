"""Rilevamento della wake word.

Due motori:
- whisper (predefinito): in attesa un VAD isola i momenti in cui qualcuno parla e un
  modello Whisper piccolo controlla se la frase contiene il nome. Funziona con
  qualsiasi nome, senza addestramento, e permette di dire tutto d'un fiato
  "Sofia, che ore sono?".
- openwakeword: modello dedicato addestrato sul tuo nome (più leggero sulla CPU,
  meno falsi positivi). Vedi README per come addestrarlo.

`process(frame)` restituisce None se niente, altrimenti un WakeEvent.
"""
from __future__ import annotations

import collections
import difflib
import os
import re
import time
import unicodedata
from dataclasses import dataclass
from typing import Optional

import numpy as np

from .audio import FRAME_MS, SAMPLE_RATE, SileroVad
from .config import MODELS_DIR, resolve_path


# «Sofia, stop»: mentre parla la si interrompe col nome e una di queste parole.
STOP_WORDS = {"stop", "stoppa", "basta", "zitta", "zitto", "ferma", "fermati", "silenzio", "smettila", "taci", "alt"}


def is_stop_command(text: str, words: list[str], threshold: float) -> bool:
    """Una frase corta col nome e una parola per fermarla («Sofia, basta!», «stop Sofia»)."""
    tokens = _normalize(text).split()
    return 0 < len(tokens) <= 6 and any(t in STOP_WORDS for t in tokens) and contains_wake_word(text, words, threshold)


@dataclass
class WakeEvent:
    audio: Optional[np.ndarray] = None  # la frase intera (può contenere già il comando)
    text: Optional[str] = None          # la sua trascrizione (fatta col modello della wake word)


def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(c for c in text if not unicodedata.combining(c))
    return "".join(c if c.isalnum() or c == " " else " " for c in text)


def _phonetic(word: str) -> str:
    """Riduce le varianti di scrittura: Aiko/Aico/Haiko, Yuki/Iuchi, Kira/Chira..."""
    w = word.replace("ch", "c").replace("k", "c").replace("q", "c").replace("y", "i")
    w = w.replace("j", "i").replace("w", "v").replace("x", "s").replace("h", "")
    return re.sub(r"(.)\1+", r"\1", w)


def name_matches(chunk: str, name: str, threshold: float = 0.75) -> bool:
    """True se `chunk` (una o due parole) suona come `name`."""
    a = "".join(_phonetic(t) for t in _normalize(chunk).split())
    b = "".join(_phonetic(t) for t in _normalize(name).split())
    return bool(a) and difflib.SequenceMatcher(None, a, b).ratio() >= threshold


# Parole che possono precedere il nome quando la si chiama (già in forma _phonetic).
CALL_WORDS = {_phonetic(w) for w in (
    "ehi", "ei", "hey", "ehy", "hei", "e", "ciao", "ok", "okay", "senti", "allora", "oh", "o", "dai", "ah",
)}


def contains_wake_word(text: str, words: list[str], threshold: float) -> bool:
    tokens = [_phonetic(t) for t in _normalize(text).split()]
    if not tokens:
        return False
    # Il nome va detto all'inizio o alla fine della frase ("Sofia, ..." / "..., Sofia?"):
    # così una TV che nomina "Sofia" a metà discorso non la attiva.
    for wake in words:
        wake_tokens = [_phonetic(t) for t in _normalize(wake).split()]
        target = "".join(wake_tokens)
        n = len(wake_tokens)
        for size in {n, n + 1}:  # il nome può essere spezzato: "ai co"
            starts = set(range(0, min(3, len(tokens) - size + 1))) | {len(tokens) - size}
            for i in starts:
                if i < 0:
                    continue
                # Dopo la prima parola vale solo se prima ci sono richiami ("ehi Sofia",
                # "ok ehi Sofia"): "ho visto Sofia ieri" non la deve attivare.
                if 0 < i < len(tokens) - size and not all(t in CALL_WORDS for t in tokens[:i]):
                    continue
                candidate = "".join(tokens[i : i + size])
                if difflib.SequenceMatcher(None, candidate, target).ratio() >= threshold:
                    return True
    return False


class Segmenter:
    """Taglia il flusso del microfono in frasi, senza bloccare (frame per frame)."""

    def __init__(self, vad_threshold=0.5, silence_ms=500, max_s=10):
        self.vad = SileroVad(vad_threshold)
        self.silence = max(1, silence_ms // FRAME_MS)
        self.max_frames = int(max_s * 1000 // FRAME_MS)
        self.reset()

    def reset(self):
        self.preroll = collections.deque(maxlen=25)  # 750 ms prima dell'inizio rilevato
        self.window = collections.deque(maxlen=10)
        self.frames: list[bytes] = []
        self.started = False
        self.trailing = 0

    def feed(self, frame: bytes) -> Optional[np.ndarray]:
        voiced = self.vad.is_speech(frame, SAMPLE_RATE)
        if not self.started:
            self.preroll.append(frame)
            self.window.append(voiced)
            if sum(self.window) >= 6:
                self.started = True
                self.frames = list(self.preroll)
            return None
        self.frames.append(frame)
        self.trailing = 0 if voiced else self.trailing + 1
        if self.trailing >= self.silence or len(self.frames) >= self.max_frames:
            audio = np.frombuffer(b"".join(self.frames), dtype=np.int16)
            self.reset()
            return audio if len(audio) >= SAMPLE_RATE * 0.3 else None
        return None


class WhisperWakeWord:
    def __init__(self, cfg: dict, shared_model=None):
        from faster_whisper import WhisperModel

        ww = cfg["wake_word"]
        self.words = ww.get("words") or [cfg["assistant"]["name"]]
        self.threshold = float(ww["threshold"])
        self.language = cfg["stt"]["language"]
        self.hotwords = " ".join(self.words)
        self.debug = "1" in (os.environ.get("SOFIA_DEBUG"), os.environ.get("WAIFU_DEBUG"))  # WAIFU_: nome storico
        self.segmenter = Segmenter(cfg["audio"]["vad_threshold"])
        self.heard_at = float("-inf")  # l'ultima volta che ha sentito parlare qualcuno (non con lei)
        if shared_model is not None:
            self.model = shared_model  # stesso modello della trascrizione: meno RAM
        else:
            print(f"[wake] carico Whisper '{ww['whisper_model']}' per la wake word...")
            self.model = WhisperModel(
                ww["whisper_model"], device="cpu", compute_type="int8",
                download_root=str(MODELS_DIR / "whisper"),
            )

    def transcribe(self, audio: np.ndarray) -> str:
        segments, _ = self.model.transcribe(
            audio.astype(np.float32) / 32768.0,
            language=self.language,
            beam_size=1,
            condition_on_previous_text=False,
            hotwords=self.hotwords,  # suggerisce il nome senza rischiare che venga "ripetuto"
        )
        return " ".join(s.text for s in segments)

    def process(self, frame: bytes) -> Optional[WakeEvent]:
        audio = self.segmenter.feed(frame)
        if audio is None:
            return None
        text = self.transcribe(audio)
        if self.debug:
            print(f"[wake:debug] {len(audio) / SAMPLE_RATE:.1f}s «{text.strip()}»")
        if contains_wake_word(text, self.words, self.threshold):
            print(f"[wake] «{text.strip()}»")
            return WakeEvent(audio=audio, text=text)
        if len(_normalize(text).split()) >= 3:  # una frase vera, non un colpo di tosse o un «mh»
            self.heard_at = time.monotonic()
        return None

    def reset(self):
        self.segmenter.reset()


class OpenWakeWord:
    CHUNK = 1280  # 80 ms

    def __init__(self, cfg: dict):
        from openwakeword.model import Model

        ww = cfg["wake_word"]
        path = resolve_path(ww["openwakeword_model"])
        if not path.exists():
            raise RuntimeError(f"Modello openWakeWord non trovato: {path}")
        framework = "tflite" if path.suffix == ".tflite" else "onnx"
        self.model = Model(wakeword_models=[str(path)], inference_framework=framework)
        self.threshold = float(ww.get("openwakeword_threshold", 0.5))
        self.buf = np.zeros(0, dtype=np.int16)

    def process(self, frame: bytes) -> Optional[WakeEvent]:
        self.buf = np.concatenate([self.buf, np.frombuffer(frame, dtype=np.int16)])
        triggered = False
        while len(self.buf) >= self.CHUNK:
            chunk, self.buf = self.buf[: self.CHUNK], self.buf[self.CHUNK :]
            scores = self.model.predict(chunk)
            if any(score >= self.threshold for score in scores.values()):
                triggered = True
        if triggered:
            self.reset()
            return WakeEvent()
        return None

    def reset(self):
        self.model.reset()
        self.buf = np.zeros(0, dtype=np.int16)


def create_wake_word(cfg: dict, shared_model=None):
    if cfg["wake_word"]["engine"] == "openwakeword":
        return OpenWakeWord(cfg)
    return WhisperWakeWord(cfg, shared_model)
