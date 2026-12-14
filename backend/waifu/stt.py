"""Trascrizione vocale locale con faster-whisper."""
from __future__ import annotations

import re

import numpy as np

from .config import BACKEND_DIR
from .wakeword import name_matches


class Transcriber:
    def __init__(self, cfg: dict):
        from faster_whisper import WhisperModel

        stt = cfg["stt"]
        self.language = stt["language"]
        self.name = cfg["assistant"]["name"]
        device = stt["device"]
        compute = stt["compute_type"]
        if device == "auto":
            try:
                import ctranslate2

                device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
            except Exception:
                device = "cpu"
        if device == "cuda" and compute == "int8":
            compute = "float16"
        print(f"[stt] carico Whisper '{stt['model']}' su {device} ({compute})...")
        self.model = WhisperModel(
            stt["model"],
            device=device,
            compute_type=compute,
            download_root=str(BACKEND_DIR / "models" / "whisper"),
        )

    def transcribe(self, audio: np.ndarray) -> str:
        samples = audio.astype(np.float32) / 32768.0
        segments, _info = self.model.transcribe(
            samples,
            language=self.language,
            beam_size=1,
            condition_on_previous_text=False,
            initial_prompt=f"Conversazione con l'assistente {self.name}.",
        )
        return self.clean(" ".join(s.text.strip() for s in segments))

    def clean(self, text: str) -> str:
        return self._strip_name(text.strip())

    def _strip_name(self, text: str) -> str:
        """Toglie "Ehi Sofia," iniziale, rimasto dalla wake word."""
        words = text.split()
        for i in range(min(3, len(words))):
            # Il nome può essere una parola ("Sofia,") o spezzato in due ("So fia,").
            for size in (1, 2):
                chunk = " ".join(words[i:i + size])
                if size == 2 and i + 1 >= len(words):
                    continue
                if name_matches(chunk, self.name):
                    rest = " ".join(words[i + size:]).lstrip(" ,.!?")
                    return rest[:1].upper() + rest[1:] if rest else ""
        # Allucinazioni tipiche di Whisper sul silenzio
        if re.fullmatch(r"(?i)\W*(sottotitoli.*|grazie( a tutti)?( per la visione)?\W*)", text):
            return ""
        return text
