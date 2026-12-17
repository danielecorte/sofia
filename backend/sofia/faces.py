"""Occhi: la webcam guarda chi c'è (OpenCV: YuNet trova i volti, SFace ne fa l'impronta), solo in locale.

Un fotogramma al secondo, a bassa risoluzione: le immagini non vengono mai salvate, restano solo le
impronte numeriche dei volti (128 numeri) passate a chi ascolta.
"""
from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np

MIN_FACE = 48       # lato minimo del volto in pixel (su 640): più piccolo è troppo lontano
MIN_SCORE = 0.85    # sicurezza minima del rilevatore
INTERVAL = 1.0      # secondi tra due fotogrammi


class Eyes:
    def __init__(self, detector: Path, recognizer: Path, device: int, on_faces: Callable[[list[np.ndarray]], None]):
        import cv2

        self.cv2 = cv2
        self.detector = cv2.FaceDetectorYN.create(str(detector), "", (320, 240), MIN_SCORE)
        self.recognizer = cv2.FaceRecognizerSF.create(str(recognizer), "")
        self.device = device
        self.on_faces = on_faces
        self.running = threading.Event()
        self.thread: threading.Thread | None = None
        self.error = ""

    def start(self):
        if self.running.is_set():
            return
        self.running.set()
        self.thread = threading.Thread(target=self._loop, daemon=True, name="occhi")
        self.thread.start()

    def stop(self):
        self.running.clear()

    @property
    def active(self) -> bool:
        return self.running.is_set()

    def _open(self):
        cv2 = self.cv2
        cap = cv2.VideoCapture(self.device, cv2.CAP_DSHOW) if hasattr(cv2, "CAP_DSHOW") and _is_windows() else cv2.VideoCapture(self.device)
        if not cap.isOpened():
            cap.release()
            return None
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        return cap

    def _loop(self):
        cap = None
        warned = False
        while self.running.is_set():
            if cap is None:
                cap = self._open()
                if cap is None:
                    if not warned:
                        print(f"[webcam] non riesco ad aprire la webcam {self.device}: riprovo ogni 30 secondi")
                        self.error = "webcam non disponibile"
                        warned = True
                    self._sleep(30)
                    continue
                print("[webcam] accesa")
                self.error = ""
                warned = False
            cap.grab()  # scarta il fotogramma vecchio rimasto nel buffer
            ok, frame = cap.read()
            if not ok or frame is None:
                cap.release()
                cap = None
                self._sleep(5)
                continue
            try:
                self.on_faces(self.look(frame))
            except Exception as e:  # noqa: BLE001
                print(f"[webcam] errore: {e}")
            self._sleep(INTERVAL)
        if cap is not None:
            cap.release()
        print("[webcam] spenta")

    def _sleep(self, seconds: float):
        end = time.monotonic() + seconds
        while self.running.is_set() and time.monotonic() < end:
            time.sleep(0.2)

    def look(self, frame: np.ndarray) -> list[np.ndarray]:
        """Impronte normalizzate dei volti abbastanza grandi e nitidi nel fotogramma."""
        h, w = frame.shape[:2]
        if w > 640:
            frame = self.cv2.resize(frame, (640, int(h * 640 / w)))
            h, w = frame.shape[:2]
        self.detector.setInputSize((w, h))
        _n, faces = self.detector.detect(frame)
        out = []
        for face in faces if faces is not None else []:
            if face[14] < MIN_SCORE or min(face[2], face[3]) < MIN_FACE:
                continue
            aligned = self.recognizer.alignCrop(frame, face)
            emb = self.recognizer.feature(aligned).reshape(-1).astype(np.float32)
            norm = float(np.linalg.norm(emb))
            if norm > 0:
                out.append(emb / norm)
        return out


def _is_windows() -> bool:
    import sys

    return sys.platform == "win32"
