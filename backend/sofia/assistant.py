"""Ciclo principale: wake word -> ascolto -> trascrizione -> cervello (Claude, OpenAI o locale) -> voce."""
from __future__ import annotations

import base64
import queue
import random
import re
import threading
import time
import traceback
import uuid
from typing import Callable


from .audio import NO_AUDIO_MESSAGE, TOO_LOUD_MESSAGE, Microphone, UtteranceRecorder, lower_mic
from .llm import create_brain
from . import sistema
from .mood import Mood
from .stt import Transcriber
from .tools import Tool, ToolBox, _obj
from .tts import Speaker
from .wakeword import Segmenter, WhisperWakeWord, _normalize, create_wake_word, is_stop_command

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


# Ogni tanto al modello sfugge un pezzo tecnico («<reasoning_effort>5</…>»): non va detto né mostrato.
_NS = r"(?:antml:)?reasoning_?effort"
LEAK_RE = re.compile(
    rf"<{_NS}>[^<]{{0,20}}</{_NS}>|</?(?:antml:|{_NS})[^<>]*>|"
    rf"(?:</?)?{_NS}\b[\s=:>]*[\"']?(?:\d+|(?:low|medium|high|max)\b)?[\"']?>?|\bantml:\w+", re.IGNORECASE)


def _clean_for_speech(text: str) -> str:
    text = LEAK_RE.sub(" ", text)
    text = TAG_RE.sub("", text)
    text = re.sub(r"[*_#`>|]", "", text)
    text = re.sub(r"^\s*[-•]\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"https?://\S+", "il link", text)
    return " ".join(text.split())


class BargeIn:
    """«Sofia, stop» mentre pensa o parla: un filo ascolta il microfono (ripulito dall'eco: la sua voce non c'è)
    e, se sente il nome con una parola per fermarla, la interrompe come il tocco sullo schermo.
    Solo con la wake word di whisper (serve la trascrizione)."""

    def __init__(self, assistant: "Assistant"):
        self.a = assistant
        cfg = assistant.cfg
        self.segmenter = Segmenter(cfg["audio"]["vad_threshold"], silence_ms=400, max_s=4)
        self.active = threading.Event()
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        a = self.a
        while True:
            self.active.wait()
            # Mentre ascolta (conferme a voce) il microfono è del registratore.
            if a.state not in ("thinking", "speaking") or not a.mic.enabled or a.stop_requested.is_set():
                self.segmenter.reset()
                time.sleep(0.05)
                continue
            frame = a.mic.read(timeout=0.1)
            if frame is None:
                continue
            audio = self.segmenter.feed(frame)
            if audio is None:
                continue
            try:
                text = a.wake.transcribe(audio)
            except Exception as e:  # noqa: BLE001
                print(f"[stop] errore: {e}")
                continue
            if is_stop_command(text, a.wake.words, a.wake.threshold):
                print(f"[stop] «{text.strip()}»")
                a.stop_requested.set()
                a.inbox.put({"type": "stop"})
                a.send({"type": "stop_audio"})  # la UI smette subito di parlare

    def __enter__(self):
        self.segmenter.reset()
        self.active.set()

    def __exit__(self, *exc):
        self.active.clear()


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
            name = EMOTIONS[m.group(1).lower()]
            self.a.send({"type": "emotion", "name": name})
            if self.a.mood:
                self.a.mood.on_emotion(name)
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
        self.spontaneous: list[dict] = []  # cose che fa di sua iniziativa: saluti, chiedere il nome
        self.state = "idle"
        self.personality = cfg["personality"]
        self.mood = Mood(cfg["assistant"].get("gender", "female")) if self.personality.get("enabled", True) else None
        self.family = None
        if cfg["family"].get("enabled", True):
            from .family import Family

            self.family = Family(cfg, self.inbox.put)
        self._mood_sent = 0.0
        self.heard_audio = None
        # Noia: in casa si parla ma nessuno la chiama da un po' -> si siede per terra e dondola.
        self.ear = None  # MusicEar (da __main__): con la musica le voci sentite sono testi di canzoni
        self.last_contact = time.monotonic()
        self.bored_since: float | None = None
        self._bored_checked = 0.0
        self._bored_note = ""  # per il primo turno dopo: «eri lì seduta annoiata da N minuti»
        # Aggiornamenti di sistema (solo chiosco): stato letto da sistema.json, detto una volta per ogni gruppo nuovo.
        self._sys = {}
        self._sys_mtime = 0.0
        self._sys_checked = 0.0
        self._sys_note = ""
        self._sys_told: tuple = ()

        print("[assistente] caricamento modelli...")
        # Avanzamento per la barra di caricamento del chiosco (lei intanto dorme).
        step = lambda p, text: send({"type": "loading", "progress": p, "text": text})  # noqa: E731
        step(0.1, "Apro le orecchie…")
        self.mic = Microphone(cfg["audio"]["input_device"])
        self.recorder = UtteranceRecorder(
            self.mic,
            cfg["audio"]["vad_threshold"],
            cfg["audio"]["silence_ms"],
            cfg["audio"]["max_utterance_s"],
        )
        step(0.2, "Imparo ad ascoltare…")
        self.stt = Transcriber(cfg)
        step(0.55, "Ricordo il mio nome…")
        self.same_model = cfg["wake_word"]["whisper_model"] == cfg["stt"]["model"]
        self.wake = create_wake_word(cfg, self.stt.model if self.same_model else None)
        self.barge_in = BargeIn(self) if isinstance(self.wake, WhisperWakeWord) else None
        step(0.65, "Scaldo la voce…")
        self.tts = Speaker(cfg)
        step(0.85, "Preparo i miei attrezzi…")
        self.toolbox = ToolBox(cfg, announce=lambda text: self.inbox.put({"type": "announce", "text": text}))
        self.toolbox.render_pdf = self.render_pdf
        self.toolbox.ui = self.send  # pannelli del chiosco e brano in corso
        if self.toolbox.karaoke:  # il voto a fine canzone, e quando non ascoltare chi canta
            self.toolbox.karaoke.say = self.announcements.append
            self.toolbox.karaoke.idle = lambda: self.state == "idle"
        if self.family:  # chi parla: per usare il suo account (Spotify)
            self.toolbox.who = self.family.person_name
        if self.family:
            self._add_family_tools()
        if sistema.available():
            self._add_system_tools()
        step(0.95, "Mi sto svegliando…")
        self.brain = create_brain(cfg, self.toolbox)
        self.brain.extra_context = self._extra_context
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
                self.send({"type": "mic", "enabled": self.mic.enabled})  # pulsante del chiosco e menu
            elif kind == "announce":
                self.announcements.append(msg["text"])
            elif kind == "hello":
                self.send({"type": "state", "state": self.state})
                self.send({"type": "mic", "enabled": self.mic.enabled})
                self.send({"type": "info", "name": self.cfg["assistant"]["name"]})
                self.send({"type": "bored", "on": self.bored_since is not None})
                m = self.cfg.get("meteo", {})
                self.send({"type": "meteo_luogo", "luogo": m.get("luogo"), "lat": m.get("lat"), "lon": m.get("lon")})
                self._send_workspace()
                self._send_mood()
                if self.toolbox.player:
                    self.send(self.toolbox.player.now())
                if self._sys:
                    self.send({"type": "sistema", **self._sys})
            elif kind == "sistema_installa":  # dal chiosco: toccata l'icona degli aggiornamenti e detto «sì»
                if sistema.request("installa"):
                    self.announcements.append("Va bene, aggiorno il sistema: ci vorrà qualche minuto.")
            elif kind == "sistema_riavvia":  # dal chiosco: «Riavvio necessario», toccato e detto «sì»
                self.announcements.append("Riavvio il computer: a tra poco!")
                threading.Timer(6, sistema.request, ["riavvia"]).start()  # prima saluta
            elif kind == "presence":
                if len(self.spontaneous) < 5:
                    self.spontaneous.append(msg)
            elif kind == "workspace":
                self._set_workspace(str(msg.get("path", "")))
            elif kind == "avatar_parts" and isinstance(msg.get("parts"), list):
                self.toolbox.avatar_parts = msg["parts"][:40]
            elif kind == "music_control" and self.toolbox.player:
                # Tasti del brano in corso (chiosco). mpv risponde subito, ma lo stop aspetta che il processo esca.
                action, level = str(msg.get("action", "")), msg.get("level")
                level = int(level) if isinstance(level, (int, float)) else None   # solo per il volume
                threading.Thread(target=self.toolbox.player.control, args=(action, level), daemon=True).start()
            elif kind == "karaoke" and self.toolbox.karaoke:  # il microfono nella barra del brano
                threading.Thread(target=self.toolbox.karaoke.toggle, daemon=True).start()
            elif kind == "calendario":  # dal menu del chiosco: si apre senza passare dal modello
                threading.Thread(target=self._open_calendar, daemon=True).start()
            elif kind == "pdf_result":
                self.pdf_results[msg.get("id")] = msg

    def _open_calendar(self):
        tool = self.toolbox.tools.get("show_calendar")
        if tool is None:
            self.send({"type": "panel", "kind": "close"})
            self.announcements.append("Non c'è ancora un calendario: si aggiunge dalle Impostazioni.")
            return
        try:
            result = tool.func()
        except Exception as e:  # noqa: BLE001
            result = str(e)
        if not result.startswith("Calendario da parete"):
            print(f"[calendari] {result}")
            self.send({"type": "panel", "kind": "close"})
            self.announcements.append("Non riesco a leggere il calendario adesso. Riprova tra poco.")

    # -------------------------------------------------------------- stato e voce

    def set_state(self, state: str):
        self.state = state
        if state != "idle":
            self.last_contact = time.monotonic()
            self._set_bored(False)
        self.send({"type": "state", "state": state})
        if self.toolbox.player:  # la musica si abbassa mentre ascolta, pensa e parla
            self.toolbox.player.duck(state != "idle")

    def say(self, text: str):
        """Sintetizza una frase e la manda alla UI, che la riproduce (lip-sync)."""
        print(f"[lei] {text}")
        wav, duration = self.tts.synthesize_wav(text)
        if not wav or self.stop_requested.is_set():  # fermata mentre sintetizzava: la frase non si dice più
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
        if self.toolbox.kiosk:  # chiosco: la cartella di lavoro è fissa
            return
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

    def listen(self, timeout: float) -> tuple[str | None, object]:
        """Ascolta una frase: (testo, audio), oppure (None, None) se nessuno ha parlato."""
        self.set_state("listening")
        audio = self.recorder.record(timeout, should_abort=lambda: (self._drain_inbox(), self.stop_requested.is_set())[1])
        if audio is None:
            return None, None
        self.set_state("thinking")
        text = self.stt.transcribe(audio)
        if not text:
            print(f"[ascolto] {len(audio) / 16000:.1f}s di audio, nessuna parola riconosciuta")
        return text or None, audio

    def converse(self, text: str, audio=None, spontaneous: bool = False):
        if self.barge_in is None:
            return self._converse(text, audio, spontaneous)
        with self.barge_in:  # mentre pensa e parla la si può fermare a voce: «Sofia, stop»
            return self._converse(text, audio, spontaneous)

    def _converse(self, text: str, audio=None, spontaneous: bool = False):
        """Un turno: la frase dell'utente (audio = la sua voce, None se scritta) oppure, se spontaneous,
        un evento a cui reagire di sua iniziativa (un saluto a chi torna)."""
        self.stop_requested.clear()
        if self.family and not spontaneous:
            who = self.family.identify(audio)
            if who.person or who.new:
                print(f"[famiglia] parla: {who.person.name if who.person else 'persona nuova'} ({who.how})")
        person = self.family.person_key() if self.family else ""
        if spontaneous:
            print(f"[iniziativa] {text}")
        else:
            print(f"[tu] {text}")
            self.send({"type": "user_text", "text": text})
            if self.mood:
                self.mood.on_user_text(text, person)
        self.set_state("thinking")
        pipeline = SpeechPipeline(self)
        tools_used = 0
        failed = False

        def on_tool(name: str):
            nonlocal tools_used
            tools_used += 1
            self.send({"type": "tool", "name": name})

        # Mentre il modello scrive la chiamata (un documento può richiedere decine di secondi): lo schermo ci fa
        # vedere sofIA che cerca o che scrive alla lavagna.
        self.brain.on_activity = lambda name, partial: self.send({"type": "activity", "name": name, "text": partial})

        try:
            self.brain.reply(
                text,
                on_text=pipeline.feed,
                ask_confirmation=lambda q: (pipeline.drain(), self.ask_confirmation(q))[1],
                on_tool=on_tool,
                should_stop=self.stop_requested.is_set,
            )
        except Exception as e:  # noqa: BLE001
            spoken = self.brain.spoken_error(e)
            if spoken is None:
                raise
            print(f"[llm] {type(e).__name__}: {e}")
            failed = True
            pipeline.feed(spoken)
        finally:
            pipeline.flush()
            self.send({"type": "assistant_done"})
            if self.mood:
                # remember_person può aver appena dato un nome a chi parlava: l'affetto va a lui o lei.
                person = self.family.person_key() if self.family else ""
                self.mood.on_turn(person, tools_used, failed)
                self._send_mood()
        self.wait_playback()

    def conversation(self, first_text: str | None = None, first_audio=None, event: str | None = None):
        """Una conversazione: la prima frase (o un evento a cui reagire), poi i seguiti senza wake word."""
        follow_up = float(self.cfg["assistant"].get("follow_up_seconds", 0))
        if event is not None:
            self.converse(event, spontaneous=True)
            # Dopo un saluto o una domanda lascia il tempo di rispondere, anche se i seguiti sono spenti.
            text, audio = (None, None) if self.stop_requested.is_set() or not self.mic.enabled else self.listen(max(follow_up, 7))
        elif first_text:
            text, audio = first_text, first_audio
        else:
            text, audio = self.listen(self.cfg["audio"]["start_timeout_s"])
        while text:
            self.converse(text, audio)
            if self.stop_requested.is_set() or follow_up <= 0 or not self.mic.enabled:
                break
            if self.toolbox.karaoke and self.toolbox.karaoke.on:
                break  # chi canta non le sta rispondendo: per parlarle serve di nuovo «sofia»
            text, audio = self.listen(follow_up)
        self.set_state("idle")

    # -------------------------------------------------------------- personalità e famiglia

    def _extra_context(self) -> str:
        """Per il contesto di ogni turno: chi parla, chi conosce, l'umore."""
        parts = []
        if self.family:
            parts.append(self.family.describe())
        if self.mood:
            parts.append(self.mood.describe(self.family.person_key() if self.family else "",
                                            self.family.person_name() if self.family else ""))
        if self._bored_note:
            parts.append(self._bored_note)
            self._bored_note = ""
        if self._sys_note:
            parts.append(self._sys_note)
            self._sys_note = ""
        return " ".join(p for p in parts if p)

    def _send_mood(self):
        if self.mood:
            self.send(self.mood.ui_state(self.family.person_key() if self.family else ""))
            self._mood_sent = time.monotonic()

    def _add_family_tools(self):
        fam = self.family

        def forget(name: str) -> str:
            text, pid = fam.forget(name)
            if pid and self.mood:
                self.mood.forget(pid)
            return text

        self.toolbox._add(Tool(
            "remember_person",
            "Ricorda una persona di casa: associa il nome alla voce di chi ti sta parlando adesso. Usalo quando una "
            "persona nuova ti dice come si chiama, o quando qualcuno ti corregge sul suo nome.",
            _obj({"name": {"type": "string", "description": "Il nome della persona, es. «Marco»"}}, ["name"]),
            fam.remember,
        ))
        self.toolbox._add(Tool(
            "forget_person",
            "Dimentica una persona di casa: cancella il nome e le impronte della voce. Solo se te lo chiedono.",
            _obj({"name": {"type": "string", "description": "Il nome della persona da dimenticare"}}, ["name"]),
            forget,
            confirm=lambda a: f"Vuoi davvero che dimentichi {a['name']}?",
        ))

    def _quiet_now(self) -> bool:
        start, end = (self.personality.get("quiet_hours") or [23, 7])[:2]
        h = time.localtime().tm_hour
        return (start <= h or h < end) if start > end else (start <= h < end)

    def _next_spontaneous(self) -> str | None:
        """Il prossimo evento a cui reagire di sua iniziativa, già scritto per il modello (o None)."""
        msg = self.spontaneous.pop(0)
        if not self.mic.enabled or self._quiet_now():
            return None
        kind = msg.get("type")
        fam = self.family
        if not self.mood or not self.personality.get("proactive", True) or kind != "presence":
            return None
        # Non sa chi è tornato (lo saprà dalla voce): pensa a chi le ha parlato per ultimo.
        pid = (fam.person_key() if fam else "") or max(self.mood.last_talk, key=self.mood.last_talk.get, default="")
        hours = self.mood.hours_since(pid)
        if hours is None or hours < float(self.personality.get("greet_after_hours", 3)):
            return None
        self.mood.on_greet(pid)  # anche se poi non saluta: non ritentare a ogni movimento
        if random.random() > 0.35 + self.mood.affection_for(pid):  # più affetto, più spesso
            return None
        if fam:
            fam.set_current(person_id=pid)
        name = fam.name_of(pid) if fam else ""
        away = (f"da circa {round(hours)} ore" if hours < 20 else "da ieri" if hours < 40
                else f"da {round(hours / 24)} giorni")
        who = name or "L'utente"
        return (f"(Evento, non è l'utente che scrive: {who} è di nuovo davanti al computer e non vi sentite {away}. "
                "Salutalo di tua iniziativa con una frase breve e naturale, come ti senti adesso; "
                "non chiedere se ha bisogno di aiuto.)")

    def _set_bored(self, on: bool):
        if on == (self.bored_since is not None):
            return
        if on:
            self.bored_since = time.monotonic()
            print("[noia] sente parlare ma nessuno la chiama: si siede per terra")
        else:
            minutes = (time.monotonic() - self.bored_since) / 60
            self.bored_since = None
            if self.state != "idle" and minutes >= 1:
                self._bored_note = (f"Finché non ti hanno chiamata eri seduta per terra annoiata da circa "
                                    f"{round(minutes)} minuti: sentivi parlare in casa ma nessuno ti considerava. "
                                    "Se ti va, fallo notare con una battuta, senza lamentarti troppo.")
        self.send({"type": "bored", "on": on})

    def _check_bored(self):
        """Si annoia se in casa si parla (frasi senza il suo nome) ma nessuno le parla da bored_after_minutes."""
        now = time.monotonic()
        if now - self._bored_checked < 1:  # una volta al secondo: chiedere a mpv se suona costa
            return
        self._bored_checked = now
        after = float(self.personality.get("bored_after_minutes", 20) or 0) * 60
        heard = getattr(self.wake, "heard_at", float("-inf"))
        music = bool(self.ear and self.ear.playing) or bool(self.toolbox.player and self.toolbox.player.playing)
        if self.bored_since is None:
            on = (after > 0 and self.state == "idle" and self.mic.enabled and not music
                  and now - self.last_contact > after and now - heard < 120)
        else:
            # Resta seduta finché qualcuno le parla, o finché la casa tace da 10 minuti (se ne sono andati).
            on = self.mic.enabled and now - heard < 600
        self._set_bored(on)

    # -------------------------------------------------------------- aggiornamenti di sistema (chiosco)

    def _check_system(self):
        """Legge sistema.json quando cambia: lo manda allo schermo e decide cosa dire."""
        now = time.monotonic()
        if now - self._sys_checked < 2:
            return
        self._sys_checked = now
        m = sistema.mtime()
        if not m or m == self._sys_mtime:
            return
        self._sys_mtime = m
        prev, s = self._sys.get("stato"), sistema.read()
        self._sys = s
        self.send({"type": "sistema", **s})
        stato, n = s.get("stato"), int(s.get("pacchetti") or 0)
        if prev in ("scarico", "installo") and stato == "fatto":
            done = int(s.get("installati") or 0)
            text = f"Ho finito di aggiornare il sistema: {done} pacchett{'o' if done == 1 else 'i'} installat{'o' if done == 1 else 'i'}."
            if s.get("riavvio"):
                text += " Per completare devo riavviare il computer: dimmi tu quando."
            self.announcements.append(text)
        elif prev in ("scarico", "installo") and stato == "errore":
            self.announcements.append("Non sono riuscita a finire l'aggiornamento del sistema. Riprova più tardi.")
        elif stato == "disponibili" and n and tuple(s.get("nomi") or ()) != self._sys_told:
            self._sys_told = tuple(s.get("nomi") or ())
            self._sys_note = (f"(Novità: {sistema.describe(s)} Dillo all'utente con una frase breve, una volta sola, "
                              "e chiedi se vuole che li installi adesso. Se dice di sì usa install_system_updates.)")
            print(f"[sistema] {n} aggiornamenti di sistema disponibili")

    def _add_system_tools(self):
        def status() -> str:
            return sistema.describe(sistema.read())

        def install() -> str:
            s = sistema.read()
            if s.get("stato") in ("scarico", "installo"):
                return "Sto già installando gli aggiornamenti."
            if not int(s.get("pacchetti") or 0):
                return "Non ci sono aggiornamenti da installare."
            if not sistema.request("installa"):
                return "Non riesco a chiedere l'installazione (manca il servizio del chiosco)."
            return ("Installazione avviata: parte fra qualche secondo e dura alcuni minuti; lo schermo mostra "
                    "l'avanzamento e quando ho finito lo dico io. Avvisa l'utente in una frase.")

        def reboot() -> str:
            if not sistema.available():
                return "Non riesco a riavviare (manca il servizio del chiosco)."
            threading.Timer(12, sistema.request, ["riavvia"]).start()  # il tempo di salutare
            return "Il computer si riavvia fra una decina di secondi: saluta brevemente."

        self.toolbox._add(Tool(
            "system_updates",
            "Aggiornamenti del sistema operativo (Debian) di questo computer: quanti ce ne sono e se serve riavviare. "
            "Li cerca e li scarica il sistema da solo; tu li installi solo se l'utente vuole.",
            _obj({}, []), status,
        ))
        self.toolbox._add(Tool(
            "install_system_updates",
            "Installa gli aggiornamenti di sistema già scaricati (qualche minuto; intanto lo schermo diventa verde, "
            "stile Matrix). Solo se l'utente lo chiede o ha detto di sì.",
            _obj({}, []), install,
        ))
        self.toolbox._add(Tool(
            "restart_computer",
            "Riavvia il computer (serve dopo certi aggiornamenti di sistema). Solo se l'utente lo chiede.",
            _obj({}, []), reboot,
            confirm=lambda a: "Vuoi che riavvii il computer adesso?",
        ))

    def _check_mic(self):
        """Avvisa una volta se la scheda audio smette di mandare blocchi (non: se c'è silenzio)."""
        silent = self.mic.silent_for() > 8
        if silent and not self._mic_warned:
            print("[audio] il microfono non manda audio da 8 secondi")
            self.send({"type": "error", "message": NO_AUDIO_MESSAGE, "sticky": True})  # resta finché non torna
        elif not silent and self._mic_warned:
            print("[audio] il microfono funziona di nuovo")
            self.send({"type": "error_clear"})
        self._mic_warned = silent
        # Saturazione: più del 2% dei campioni al massimo in 5 secondi.
        if self.mic.clip_window == self._clip_seen:
            return
        self._clip_seen = self.mic.clip_window
        if not self.mic.enabled or self.mic.clip_ratio <= 0.02:
            return
        now = time.monotonic()
        if sistema.available():
            # Chiosco: niente mixer da toccare, lo abbassa da sola. Solo se ricapita entro un minuto: un colpo
            # isolato (una porta, un applauso) non conta.
            again, self._loud_at = now - self._loud_at < 60, now
            if again:
                self._loud_at = -1e9
                level = lower_mic()
                print(f"[audio] microfono saturo ({self.mic.clip_ratio:.0%}): "
                      + (f"abbassato al {level}%" if level else "non lo abbasso oltre"))
        elif now - self._loud_warned > 600:  # sul PC avvisa, al massimo ogni 10 minuti
            print(f"[audio] microfono saturo: {self.mic.clip_ratio:.0%} dei campioni al massimo")
            self.send({"type": "error", "message": TOO_LOUD_MESSAGE})
            self._loud_warned = now

    def run(self):
        self.mic.start()
        self.send({"type": "loading", "progress": 1, "text": ""})
        self._mic_warned = False
        self._loud_warned = self._loud_at = -1e9
        self._clip_seen = 0
        self.set_state("idle")
        while True:
            try:
                self._drain_inbox()
                self._check_mic()
                self._check_bored()
                self._check_system()
                if self.mood and time.monotonic() - self._mood_sent > 60:
                    self._send_mood()  # l'energia cambia con l'ora del giorno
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
                elif self.spontaneous:
                    event = self._next_spontaneous()
                    if event:
                        self.mic.clear()
                        self.conversation(event=event)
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
                        self.conversation(first_text=command, first_audio=event.audio)
            except Exception:  # noqa: BLE001
                traceback.print_exc()
                self.set_state("idle")
                time.sleep(0.5)
