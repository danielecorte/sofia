"""Impronta della voce: chi sta parlando (modello WeSpeaker ResNet34, ONNX, solo in locale).

Il modello vuole le "fbank" di Kaldi (80 bande mel, finestre da 25 ms ogni 10 ms): le calcoliamo qui
con numpy, uguali a quelle di kaldi-native-fbank (differenze ~1e-4), così non serve un'altra libreria.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

RATE = 16000
FRAME = 400     # 25 ms
SHIFT = 160     # 10 ms
N_FFT = 512
N_MELS = 80
MIN_SECONDS = 1.0  # sotto questa durata l'impronta non è affidabile


def _mel_banks() -> np.ndarray:
    mel = lambda f: 1127.0 * np.log(1.0 + f / 700.0)  # noqa: E731
    lo, hi = mel(20.0), mel(RATE / 2)
    delta = (hi - lo) / (N_MELS + 1)
    m = mel(np.arange(N_FFT // 2) * RATE / N_FFT)
    banks = np.zeros((N_MELS, N_FFT // 2 + 1))
    for b in range(N_MELS):
        left, center, right = lo + b * delta, lo + (b + 1) * delta, lo + (b + 2) * delta
        up = (m - left) / (center - left)
        down = (right - m) / (right - center)
        banks[b, : N_FFT // 2] = np.maximum(0, np.minimum(up, down))
    return banks.T


BANKS = _mel_banks()
WINDOW = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(FRAME) / (FRAME - 1))) ** 0.85  # finestra "povey"


def fbank(samples: np.ndarray) -> np.ndarray:
    """Fbank di Kaldi (senza dither, snip_edges) da campioni int16 (anche come float)."""
    x = samples.astype(np.float64)
    n = 1 + (len(x) - FRAME) // SHIFT
    if n <= 0:
        return np.zeros((0, N_MELS), np.float32)
    frames = x[np.arange(FRAME)[None, :] + SHIFT * np.arange(n)[:, None]]
    frames -= frames.mean(axis=1, keepdims=True)
    frames = np.concatenate([frames[:, :1] * 0.03, frames[:, 1:] - 0.97 * frames[:, :-1]], axis=1)
    power = np.abs(np.fft.rfft(frames * WINDOW, N_FFT)) ** 2
    return np.log(np.maximum(power @ BANKS, np.finfo(np.float32).eps)).astype(np.float32)


class VoiceId:
    def __init__(self, model: Path):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        self.session = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name

    def embed(self, audio: np.ndarray) -> np.ndarray | None:
        """Impronta normalizzata (256 numeri) di una frase int16 a 16 kHz, o None se troppo corta."""
        if audio is None or len(audio) < RATE * MIN_SECONDS:
            return None
        feats = fbank(audio[: RATE * 20])
        feats -= feats.mean(axis=0)
        emb = self.session.run(None, {self.input: feats[None]})[0][0]
        norm = float(np.linalg.norm(emb))
        return (emb / norm).astype(np.float32) if norm > 0 else None
