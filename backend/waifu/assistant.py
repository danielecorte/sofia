"""Ciclo principale: wake word -> ascolto -> trascrizione -> Claude -> voce."""
from __future__ import annotations

import base64
import queue
import re
import threading
import time
import traceback
import uuid
from typing import Callable

import anthropic

from .audio import NO_AUDIO_MESSAGE, TOO_LOUD_MESSAGE, Microphone, UtteranceRecorder
from .llm import Brain
from .stt import Transcriber
from .tools import ToolBox
from .tts import Speaker
from .wakeword import _normalize, create_wake_word

EMOTIONS = {
    "felice": "happy",
    "triste": "sad",
    "arrabbiata": "angry",
    "arrabbiato": "angry",
    "sorpresa": "surprised",
    "sorpreso": "surprised",
    "rilassata": "relaxed",
    "rilassato": "relaxed",
    "neutra": "neutral",
    "neutro": "neutral",
}
TAG_RE = re.compile(r"\[(" + "|".join(EMOTIONS) + r")\]", re.IGNORECASE)
SENTENCE_END = re.compile(r"(?<=[.!?…:;])\s+|\n+")
YES = {"si", "sì", "certo", "conferma", "confermo", "ok", "okay", "vai", "procedi", "esatto", "sicuro", "assolutamente"}


def _split_clauses(text: str, min_len: int = 15, max_len: int = 50) -> list[str]:
    """Spezza una frase lunga alle virgole/punti e virgola/due punti, senza pezzi troppo corti."""
    if len(text) <= max_len:
        return [text]
    pieces: list[str] = []
    for part in re.split(r"(?<=[,;:])\s+", text):
        if pieces and len(pieces[-1]) < min_len:
            pieces[-1] = f"{pieces[-1]} {part}"
        else:
            pieces.append(part)
    if len(pieces) > 1 and len(pieces[-1]) < min_len:
        last = pieces.pop()
        pieces[-1] = f"{pieces[-1]} {last}"
    return pieces


def _clean_for_speech(text: str) -> str:
    text = TAG_RE.sub("", text)
    text = re.sub(r"[*_#`>|]", "", text)
    text = re.sub(r"^\s*[-•]\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"https?://\S+", "il link", text)
    return " ".join(text.split())


class SpeechPipeline:
    """Riceve il testo in streaming, lo spezza in frasi e lo sintetizza in un thread separato."""

    def __init__(self, assistant: "Assistant"):
        self.a = assistant
        self.buffer = ""
        self.jobs: queue.Queue = queue.Queue()
        self.first = True
        self.worker = threading.Thread(target=self._work, daemon=True)
        self.worker.start()

    def feed(self, delta: str):
        self.buffer += delta
        # Estrai i tag di emozione completi.
        for m in TAG_RE.finditer(self.buffer):
            self.a.send({"type": "emotion", "name": EMOTIONS[m.group(1).lower()]})
        self.buffer = TAG_RE.sub("", self.buffer)
        # Non spezzare un tag ancora incompleto ("[feli").
        cut_limit = self.buffer.rfind("[") if "[" in self.buffer and "]" not in self.buffer[self.buffer.rfind("["):] else len(self.buffer)
        parts = SENTENCE_END.split(self.buffer[:cut_limit])
        if len(parts) <= 1:
            return
        ready, rest = parts[:-1], parts[-1] + self.buffer[cut_limit:]
        sentence = ""
        for p in ready:
            sentence = f"{sentence} {p}".strip()
            # La prima frase parte subito; le altre si accorpano se cortissime.
            if self.first or len(sentence) >= 25:
                self._enqueue(sentence)
                sentence = ""
        self.buffer = f"{sentence} {rest}".strip() if sentence else rest

    def drain(self):
        """Pronuncia il testo rimasto e aspetta che tutte le frasi siano state sintetizzate."""
        if self.buffer.strip():
            self._enqueue(self.buffer)
        self.buffer = ""
        self.jobs.join()

    def flush(self):
        self.drain()
        self.jobs.put(None)
        self.worker.join()

    def _enqueue(self, text: str):
        text = _clean_for_speech(text)
        if text:
            self.first = False
            # Con un motore lento (Kokoro su CPU) le frasi lunghe si spezzano alle virgole:
            # pezzi più corti sono pronti prima e le pause tra una frase e l'altra si accorciano.
            pieces = _split_clauses(text) if getattr(self.a.tts, "split_clauses", False) else [text]
            for piece in pieces:
                self.jobs.put(piece)

    def _work(self):
        while True:
            text = self.jobs.get()
            try:
                if text is None:
                    return
                if not self.a.stop_requested.is_set():
                    self.a.say(text)
            except Exception as e:  # noqa: BLE001
                print(f"[tts] errore: {e}")
            finally:
                self.jobs.task_done()


class Assistant:
    def __init__(self, cfg: dict, send: Callable[[dict], None]):
        self.cfg = cfg
        self.send = send
        self.inbox: queue.Queue[dict] = queue.Queue()
        self.stop_requested = threading.Event()
        self.pending_audio: dict[str, float] = {}  # id -> scadenza di sicurezza
        self.pending_lock = threading.Lock()
        self.confirm_answers: dict[str, bool] = {}
        self.pdf_results: dict[str, dict] = {}
        self.wake_requested = False
        self.texts: list[str] = []
        self.announcements: list[str] = []
        self.state = "idle"

        print("[assistente] caricamento modelli...")
        self.mic = Microphone(cfg["audio"]["input_device"])
        self.recorder = UtteranceRecorder(
            self.mic,
            cfg["audio"]["vad_threshold"],
            cfg["audio"]["silence_ms"],
            cfg["audio"]["max_utterance_s"],
        )
        self.stt = Transcriber(cfg)
        self.same_model = cfg["wake_word"]["whisper_model"] == cfg["stt"]["model"]
        self.wake = create_wake_word(cfg, self.stt.model if self.same_model else None)
        self.tts = Speaker(cfg)
        self.toolbox = ToolBox(cfg, announce=lambda text: self.inbox.put({"type": "announce", "text": text}))
        self.toolbox.render_pdf = self.render_pdf
        self.brain = Brain(cfg, self.toolbox)
        print(f"[assistente] pronta! Strumenti: {', '.join(self.toolbox.tools) or 'nessuno'}")

    # -------------------------------------------------------------- messaggi dalla UI

    def handle_message(self, msg: dict):
        """Chiamato dal server WebSocket (altro thread)."""
        self.inbox.put(msg)

    def _drain_inbox(self):
        while True:
            try:
                msg = self.inbox.get_nowait()
            except queue.Empty:
                return
            kind = msg.get("type")
            if kind == "playback_done":
                with self.pending_lock:
                    self.pending_audio.pop(msg.get("id"), None)
            elif kind == "stop":
                self.stop_requested.set()
                with self.pending_lock:
                    self.pending_audio.clear()
            elif kind == "wake":
                self.wake_requested = True
            elif kind == "text_input" and str(msg.get("text", "")).strip():
                self.texts.append(str(msg["text"]).strip())
            elif kind == "confirm_reply":
                self.confirm_answers[msg.get("id")] = bool(msg.get("ok"))
            elif kind == "mic":
                self.mic.enabled = bool(msg.get("enabled"))
                if not self.mic.enabled:
                    self.mic.clear()
            elif kind == "announce":
                self.announcements.append(msg["text"])
            elif kind == "hello":
                self.send({"type": "state", "state": self.state})
                self.send({"type": "info", "name": self.cfg["assistant"]["name"]})
                self._send_workspace()
            elif kind == "workspace":
                self._set_workspace(str(msg.get("path", "")))
            elif kind == "pdf_result":
                self.pdf_results[msg.get("id")] = msg

    # -------------------------------------------------------------- stato e voce

    def set_state(self, state: str):
        self.state = state
        self.send({"type": "state", "state": state})

    def say(self, text: str):
        """Sintetizza una frase e la manda alla UI, che la riproduce (lip-sync)."""
        print(f"[lei] {text}")
        wav, duration = self.tts.synthesize_wav(text)
        if not wav:
            return
        audio_id = uuid.uuid4().hex
        with self.pending_lock:
            self.pending_audio[audio_id] = time.time() + duration + 30
        if self.state != "speaking":
            self.set_state("speaking")
        self.send({"type": "audio", "id": audio_id, "text": text, "wav": base64.b64encode(wav).decode()})

    def wait_playback(self):
        """Aspetta che la UI abbia finito di riprodurre tutto l'audio."""
        while True:
            self._drain_inbox()
            with self.pending_lock:
                now = time.time()
                for k in [k for k, deadline in self.pending_audio.items() if deadline < now]:
                    del self.pending_audio[k]  # UI scollegata: non bloccarti
                if not self.pending_audio:
                    break
            time.sleep(0.05)
        self.mic.clear()  # scarta quello che il microfono ha sentito mentre parlava
        self.wake.reset()

    # -------------------------------------------------------------- conferme

    # -------------------------------------------------------------- cartella di lavoro

    def _send_workspace(self):
        ws = self.toolbox.workspace
        target = ws.file or ws.root
        self.send({"type": "workspace", "path": str(target) if target else "",
                   "name": target.name if target else "", "is_file": ws.file is not None})

    def _set_workspace(self, path: str):
        try:
            root = self.toolbox.workspace.set(path)
        except Exception as e:  # noqa: BLE001
            self.send({"type": "error", "message": f"Non posso lavorarci: {e}"})
            return
        print(f"[cartella] {root}")
        self._send_workspace()
        if root.is_file():
            self.announcements.append(f"Ok, ho preso il file {root.name}. Cosa ci devo fare?")
        else:
            self.announcements.append(f"Ok, ora lavoro nella cartella {root.name}.")

    def render_pdf(self, html: str) -> bytes:
        """Chiede alla finestra (Chromium di Electron) di trasformare l'HTML in PDF."""
        req_id = uuid.uuid4().hex
        self.send({"type": "render_pdf", "id": req_id, "html": html})
        deadline = time.time() + 90
        while req_id not in self.pdf_results:
            if time.time() > deadline:
                raise RuntimeError("la finestra non ha risposto: è aperta?")
            self._drain_inbox()
            time.sleep(0.05)
        res = self.pdf_results.pop(req_id)
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "conversione in PDF non riuscita")
        return base64.b64decode(res["pdf"])

    def ask_confirmation(self, question: str) -> bool:
        confirm_id = uuid.uuid4().hex
        self.send({"type": "confirm", "id": confirm_id, "question": question})
        self.say(question)
        self.wait_playback()
        self.set_state("listening")
        audio = self.recorder.record(8, should_abort=lambda: (self._drain_inbox(), confirm_id in self.confirm_answers)[1])
        if confirm_id in self.confirm_answers:
            ok = self.confirm_answers.pop(confirm_id)
        elif audio is not None:
            words = set(_normalize(self.stt.transcribe(audio)).split())
            ok = bool(words & YES) and not ({"no", "annulla", "aspetta", "fermo"} & words)
        else:
            ok = False
        self.send({"type": "confirm_done", "id": confirm_id, "ok": ok})
        self.set_state("thinking")
        return ok

    # -------------------------------------------------------------- conversazione

    def listen(self, timeout: float) -> str | None:
        self.set_state("listening")
        audio = self.recorder.record(timeout, should_abort=lambda: (self._drain_inbox(), self.stop_requested.is_set())[1])
        if audio is None:
            return None
        self.set_state("thinking")
        text = self.stt.transcribe(audio)
        if not text:
            print(f"[ascolto] {len(audio) / 16000:.1f}s di audio, nessuna parola riconosciuta")
        return text or None

    def converse(self, text: str):
        self.stop_requested.clear()
        print(f"[tu] {text}")
        self.send({"type": "user_text", "text": text})
        self.set_state("thinking")
        pipeline = SpeechPipeline(self)
        try:
            self.brain.reply(
                text,
                on_text=pipeline.feed,
                ask_confirmation=lambda q: (pipeline.drain(), self.ask_confirmation(q))[1],
                on_tool=lambda name: self.send({"type": "tool", "name": name}),
                should_stop=self.stop_requested.is_set,
            )
        except anthropic.AuthenticationError:
            pipeline.feed("[triste] Non riesco a collegarmi a Claude: controlla la chiave API o fai il login.")
        except anthropic.RateLimitError:
            pipeline.feed("[triste] Ho raggiunto il limite di richieste, riprova fra poco.")
        except anthropic.APIConnectionError:
            pipeline.feed("[triste] Non riesco a connettermi a internet.")
        except anthropic.APIStatusError as e:
            print(f"[llm] errore API {e.status_code}: {e.message}")
            pipeline.feed("[triste] C'è stato un errore con il servizio, riprova.")
        finally:
            pipeline.flush()
            self.send({"type": "assistant_done"})
        self.wait_playback()

    def conversation(self, first_text: str | None = None):
        """Una conversazione: la prima frase, poi eventuali seguiti senza wake word."""
        text = first_text or self.listen(self.cfg["audio"]["start_timeout_s"])
        follow_up = float(self.cfg["assistant"].get("follow_up_seconds", 0))
        while text:
            self.converse(text)
            if self.stop_requested.is_set() or follow_up <= 0 or not self.mic.enabled:
                break
            text = self.listen(follow_up)
        self.set_state("idle")

    def _check_mic(self):
        """Avvisa una volta se la scheda audio smette di mandare blocchi (non: se c'è silenzio)."""
        silent = self.mic.silent_for() > 8
        if silent and not self._mic_warned:
            print("[audio] il microfono non manda audio da 8 secondi")
            self.send({"type": "error", "message": NO_AUDIO_MESSAGE})
        elif not silent and self._mic_warned:
            print("[audio] il microfono funziona di nuovo")
        self._mic_warned = silent
        # Saturazione: più del 2% dei campioni al massimo in 5 secondi. Avvisa al massimo ogni 10 minuti.
        if self.mic.enabled and self.mic.clip_ratio > 0.02 and time.monotonic() - self._loud_warned > 600:
            print(f"[audio] microfono saturo: {self.mic.clip_ratio:.0%} dei campioni al massimo")
            self.send({"type": "error", "message": TOO_LOUD_MESSAGE})
            self._loud_warned = time.monotonic()

    def run(self):
        self.mic.start()
        self._mic_warned = False
        self._loud_warned = -1e9
        self.set_state("idle")
        while True:
            try:
                self._drain_inbox()
                self._check_mic()
                if self.announcements:
                    self.stop_requested.clear()
                    self.send({"type": "emotion", "name": "surprised"})
                    self.say(self.announcements.pop(0))
                    self.wait_playback()
                    self.set_state("idle")
                elif self.texts:
                    self.mic.clear()
                    self.converse(self.texts.pop(0))
                    self.set_state("idle")
                elif self.wake_requested:
                    self.wake_requested = False
                    self.conversation()
                else:
                    frame = self.mic.read(timeout=0.1)
                    event = self.wake.process(frame) if frame is not None and self.mic.enabled else None
                    if event is not None:
                        # "Sofia, che ore sono?" detto tutto insieme: la richiesta è già nella frase.
                        command = None
                        if event.text is not None and self.same_model:
                            command = self.stt.clean(event.text) or None  # già trascritta
                        elif event.audio is not None:
                            self.set_state("thinking")
                            command = self.stt.transcribe(event.audio) or None
                        if command is None:
                            self.send({"type": "emotion", "name": "happy"})
                        self.conversation(first_text=command)
            except Exception:  # noqa: BLE001
                traceback.print_exc()
                self.set_state("idle")
                time.sleep(0.5)
