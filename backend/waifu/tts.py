"""Sintesi vocale locale: Kokoro (più naturale ed espressiva) oppure Piper (molto più veloce)."""
from __future__ import annotations

import io
import wave

import numpy as np

from .config import resolve_path


def _wav_bytes(pcm: np.ndarray, rate: int) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


class PiperSpeaker:
    def __init__(self, tts: dict):
        from piper_tts import PiperVoice, SynthesisConfig

        path = resolve_path(tts["voice"])
        if not path.exists():
            raise RuntimeError(f"Voce Piper non trovata in {path}: esegui scripts/download_models.py")
        self.voice = PiperVoice.load(str(path))
        self.syn = SynthesisConfig(length_scale=float(tts.get("length_scale", 1.0)))

    def synthesize_wav(self, text: str) -> tuple[bytes, float]:
        chunks = list(self.voice.synthesize(text, syn_config=self.syn))
        if not chunks:
            return b"", 0.0
        rate = chunks[0].sample_rate
        pcm = np.concatenate([c.audio_int16_array for c in chunks])
        return _wav_bytes(pcm, rate), len(pcm) / rate


class KokoroSpeaker:
    split_clauses = True  # più lenta del tempo reale su CPU: meglio frasi corte

    def __init__(self, tts: dict):
        from kokoro_onnx import Kokoro

        model = resolve_path(tts["kokoro_model"])
        voices = resolve_path(tts["kokoro_voices"])
        missing = [str(p) for p in (model, voices) if not p.exists()]
        if missing:
            raise RuntimeError(f"File Kokoro mancanti ({', '.join(missing)}): esegui scripts/download_models.py")
        import onnxruntime as ort

        # 4 thread + ottimizzazioni complete: sul Ryzen 5 2500U passa da ~1.1x a ~0.85x il tempo
        # reale (più thread, cioè anche quelli logici, la rallentano).
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = int(tts.get("kokoro_threads", 4))
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        session = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
        self.kokoro = Kokoro.from_session(session, str(voices))
        self.voice = tts["kokoro_voice"]
        self.speed = float(tts.get("kokoro_speed", 1.0))
        self.lang = tts.get("kokoro_lang", "it")
        self.synthesize_wav("Ciao.")  # riscaldamento: la prima sintesi è molto più lenta

    def synthesize_wav(self, text: str) -> tuple[bytes, float]:
        audio, rate = self.kokoro.create(text, voice=self.voice, speed=self.speed, lang=self.lang)
        if audio is None or len(audio) == 0:
            return b"", 0.0
        pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)
        return _wav_bytes(pcm, rate), len(pcm) / rate


def Speaker(cfg: dict):
    """Crea il motore scelto in tts.engine; se Kokoro non è disponibile ripiega su Piper."""
    tts = cfg["tts"]
    if tts.get("engine", "piper") == "kokoro":
        try:
            return KokoroSpeaker(tts)
        except Exception as e:  # noqa: BLE001 (pacchetto o file mancanti)
            print(f"[tts] Kokoro non disponibile ({e}), uso Piper")
    return PiperSpeaker(tts)
