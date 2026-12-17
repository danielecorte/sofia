"""Famiglia: riconosce le persone di casa dalla voce e (se la webcam è accesa) dal volto.

Tutto resta su questo PC: in famiglia/persone.json ci sono solo nomi e impronte numeriche di voce e
volto (nessuna registrazione, nessuna foto). Al modello arrivano solo i nomi.

Come funziona:
- Ogni frase detta a voce dà un'impronta della voce; la webcam, se accesa, un'impronta per volto ogni secondo.
- Chi parla: la voce, se somiglia abbastanza a una persona nota; altrimenti il volto, se davanti alla
  webcam c'è una persona sola; altrimenti chi parlava poco fa nella stessa conversazione.
- Una persona mai vista (voce chiaramente nuova, o volto nuovo davanti alla webcam): il modello le
  chiede il nome e lo strumento remember_person salva le impronte raccolte con quel nome.
- Le impronte migliorano con l'uso: quando il volto è sicuro si aggiunge la voce, e viceversa per i
  volti visti spesso.
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Callable

from pathlib import Path

import numpy as np

from .paths import DATA_DIR, MODELS_DIR

STORE = DATA_DIR / "famiglia" / "persone.json"
MODEL_DIR = MODELS_DIR / "famiglia"
MODELS = {
    "voice": ("wespeaker_en_voxceleb_resnet34_LM.onnx",
              "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/"
              "wespeaker_en_voxceleb_resnet34_LM.onnx"),
    "face_det": ("face_detection_yunet_2023mar.onnx",
                 "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"),
    "face_rec": ("face_recognition_sface_2021dec.onnx",
                 "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx"),
}
MAX_VOICE = 15        # impronte di voce per persona
MAX_FACE = 15         # impronte di volto per persona
VISIBLE_S = 4         # un volto visto negli ultimi N secondi è "davanti alla webcam"
AWAY_S = 300          # assente dalla webcam da N secondi: quando ricompare "è arrivato"
SAME_TALK_S = 90      # entro N secondi dall'ultima frase è la stessa conversazione
ASK_AGAIN_S = 1800    # non richiedere il nome alla stessa persona sconosciuta prima di N secondi


@dataclass
class Person:
    id: str
    name: str
    since: float
    voice: list[np.ndarray] = field(default_factory=list)
    face: list[np.ndarray] = field(default_factory=list)
    last_face_add: float = 0.0


@dataclass
class Stranger:
    """Un volto sconosciuto che la webcam sta vedendo (non salvato finché non si sa il nome)."""
    id: str
    faces: list[np.ndarray]
    first: float
    last: float
    frames: int = 1
    near_known: float = 0.0  # somiglianza massima con una persona nota (se alta, forse è lei)
    announced: bool = False


@dataclass
class Who:
    person: Person | None = None
    how: str = ""                  # "voce", "volto", "voce e volto", "conversazione", "nome"
    new: bool = False              # una persona chiaramente mai incontrata
    stranger: Stranger | None = None


def _score(emb: np.ndarray | None, samples: list[np.ndarray]) -> float:
    """Somiglianza (coseno) con una persona: media delle 3 impronte più vicine."""
    if emb is None or not samples:
        return -1.0
    sims = np.sort(np.stack(samples) @ emb)[::-1]
    return float(sims[:3].mean())


def clean_name(name: str) -> str:
    name = re.sub(r"[^\w' -]", " ", name or "").strip()
    name = " ".join(name.split())[:40]
    return " ".join(w[:1].upper() + w[1:] for w in name.split())


def _key(name: str) -> str:
    return " ".join(name.lower().split())


def ensure_model(kind: str) -> Path:
    from .profile import download

    file, url = MODELS[kind]
    dest = MODEL_DIR / file
    if not dest.exists():
        download(url, dest, lambda msg: print(f"[famiglia] {msg}"))
    return dest


class Family:
    def __init__(self, cfg: dict, events: Callable[[dict], None]):
        self.cfg = cfg["family"]
        self.owner = clean_name(cfg["assistant"].get("user_name") or "")
        self.events = events  # messaggi per l'assistente (arrivi, volti nuovi, stato della webcam)
        self.lock = threading.RLock()
        self.people: list[Person] = []
        self.voice = None   # voiceid.VoiceId, quando il modello è pronto
        self.eyes = None    # faces.Eyes, se la webcam è accesa
        self.seen: dict[str, float] = {}
        self.strangers: list[Stranger] = []
        self.current = Who()
        self.current_at = 0.0
        self.pending_voice: list[np.ndarray] = []  # voce della persona sconosciuta che sta parlando
        self.asked_at = 0.0
        self._dirty_at = 0.0
        self._load()
        threading.Thread(target=self._start, daemon=True, name="famiglia").start()

    # ------------------------------------------------------------ avvio e webcam

    def _start(self):
        if self.cfg.get("voice", True):
            try:
                from .voiceid import VoiceId

                self.voice = VoiceId(ensure_model("voice"))
                print("[famiglia] riconoscimento della voce pronto")
            except Exception as e:  # noqa: BLE001
                print(f"[famiglia] riconoscimento della voce non disponibile: {e}")
        if self.cfg.get("camera"):
            self.set_camera(True, save=False)

    @property
    def camera_on(self) -> bool:
        return bool(self.eyes and self.eyes.active)

    def set_camera(self, on: bool, save: bool = True):
        """Accende o spegne la webcam (dal menu dell'avatar); la scelta resta in config.yaml."""
        if save:
            try:
                from .profile import apply_camera

                apply_camera(on)
            except Exception as e:  # noqa: BLE001
                print(f"[famiglia] non riesco a salvare la scelta della webcam: {e}")
        if not on:
            if self.eyes:
                self.eyes.stop()
            with self.lock:
                self.seen.clear()
                self.strangers.clear()
            self.events({"type": "camera_state", "enabled": False})
            return
        if self.eyes is None:
            try:
                from .faces import Eyes

                self.eyes = Eyes(ensure_model("face_det"), ensure_model("face_rec"),
                                 int(self.cfg.get("camera_device") or 0), self._on_faces)
            except Exception as e:  # noqa: BLE001
                print(f"[famiglia] webcam non disponibile: {e}")
                self.events({"type": "camera_state", "enabled": False,
                             "error": f"Non riesco a usare la webcam: {e}"})
                return
        self.eyes.start()
        self.events({"type": "camera_state", "enabled": True})

    # ------------------------------------------------------------ salvataggio

    def _load(self):
        try:
            data = json.loads(STORE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for p in data.get("people", []):
            try:
                self.people.append(Person(
                    id=str(p["id"]), name=str(p["name"]), since=float(p.get("since", 0)),
                    voice=[np.asarray(v, np.float32) for v in p.get("voice", [])],
                    face=[np.asarray(f, np.float32) for f in p.get("face", [])],
                ))
            except (KeyError, TypeError, ValueError):
                continue

    def _save(self):
        data = {"people": [{
            "id": p.id, "name": p.name, "since": p.since,
            "voice": [[round(float(x), 5) for x in v] for v in p.voice],
            "face": [[round(float(x), 5) for x in f] for f in p.face],
        } for p in self.people]}
        try:
            STORE.parent.mkdir(parents=True, exist_ok=True)
            tmp = STORE.with_name(STORE.name + ".tmp")
            tmp.write_text(json.dumps(data), encoding="utf-8")
            tmp.replace(STORE)
        except OSError as e:
            print(f"[famiglia] non riesco a salvare: {e}")
        self._dirty_at = 0.0

    def _changed(self):
        """Salva subito al primo cambiamento, poi al massimo ogni 5 minuti (i volti cambiano spesso)."""
        now = time.time()
        if not self._dirty_at:
            self._dirty_at = now
        if now - self._dirty_at < 1 or now - self._dirty_at > 300:
            self._save()

    # ------------------------------------------------------------ ricerca

    def find(self, name: str) -> Person | None:
        k = _key(clean_name(name))
        return next((p for p in self.people if _key(p.name) == k), None)

    def _best(self, emb: np.ndarray | None, kind: str) -> tuple[Person | None, float]:
        best, score = None, -1.0
        for p in self.people:
            s = _score(emb, p.voice if kind == "voice" else p.face)
            if s > score:
                best, score = p, s
        return best, score

    def _visible(self) -> tuple[list[Person], list[Stranger]]:
        if not self.camera_on:
            return [], []
        now = time.time()
        return ([p for p in self.people if now - self.seen.get(p.id, 0) < VISIBLE_S],
                [s for s in self.strangers if now - s.last < VISIBLE_S])

    # ------------------------------------------------------------ webcam

    def _on_faces(self, faces: list[np.ndarray]):
        thr = float(self.cfg.get("face_threshold", 0.4))
        now = time.time()
        with self.lock:
            for emb in faces:
                p, score = self._best(emb, "face")
                if p is not None and score >= thr:
                    if now - self.seen.get(p.id, 0) > AWAY_S:
                        self.events({"type": "person_arrived", "id": p.id})
                    self.seen[p.id] = now
                    # Impara il volto in luci e pose diverse, senza riempirsi di copie quasi uguali.
                    wait = 60 if len(p.face) < 5 else 600
                    if score < 0.75 and now - p.last_face_add > wait:
                        p.face = (p.face + [emb])[-MAX_FACE:]
                        p.last_face_add = now
                        self._changed()
                    continue
                s = max(self.strangers, key=lambda s: _score(emb, s.faces), default=None)
                if s is None or _score(emb, s.faces) < thr:
                    s = Stranger(uuid.uuid4().hex[:8], [emb], now, now)
                    self.strangers.append(s)
                else:
                    s.frames += 1
                    s.last = now
                    if len(s.faces) < 10 and max(float(f @ emb) for f in s.faces) < 0.85:
                        s.faces.append(emb)
                s.near_known = max(s.near_known, score)
                # Un volto nuovo, visto bene per qualche secondo e diverso da tutti: chiede chi è.
                if (not s.announced and s.frames >= 3 and now - s.first >= 2 and s.near_known < thr - 0.08):
                    s.announced = True
                    self.events({"type": "stranger", "id": s.id})
            self.strangers = [s for s in self.strangers if now - s.last < 600]
            if self._dirty_at and now - self._dirty_at > 300:
                self._save()

    def stranger_visible(self, sid: str) -> bool:
        with self.lock:
            return any(s.id == sid for s in self._visible()[1])

    # ------------------------------------------------------------ chi parla

    def identify(self, audio: np.ndarray | None) -> Who:
        """Decide chi ha appena parlato (audio = la frase, None se l'ha scritta)."""
        vemb = self.voice.embed(audio) if self.voice is not None and audio is not None else None
        thr = float(self.cfg.get("voice_threshold", 0.5))
        now = time.time()
        with self.lock:
            people, strangers = self._visible()
            vp, vs = self._best(vemb, "voice")
            same_talk = self.current_at and now - self.current_at < SAME_TALK_S
            prev = self.current
            who: Who
            if vp is not None and vs >= thr:
                who = Who(vp, "voce e volto" if vp in people else "voce")
                if vs >= thr + 0.1 and len(vp.voice) < MAX_VOICE:  # sicura: impara la voce in più situazioni
                    vp.voice.append(vemb)
                    self._changed()
            elif len(people) == 1 and not strangers and (
                    vemb is None or len(people[0].voice) < 3 or _score(vemb, people[0].voice) >= thr - 0.15):
                who = Who(people[0], "volto")
                if vemb is not None:  # il volto è sicuro: impara anche la voce
                    people[0].voice = (people[0].voice + [vemb])[-MAX_VOICE:]
                    self._changed()
            elif len(strangers) == 1 and not people:
                who = Who(None, "volto", new=True, stranger=strangers[0])
            elif same_talk and (prev.person or prev.new) and (
                    vemb is None or prev.person is None or _score(vemb, prev.person.voice) >= thr - 0.15):
                who = Who(prev.person, "conversazione", prev.new, prev.stranger)
            elif vemb is not None and (vp is None or vs < thr - 0.15):
                who = Who(None, "voce", new=True)  # una voce che non somiglia a nessuno
            else:
                who = Who()  # incerto: meglio non tirare a indovinare
            if who.person is None:  # nuova o incerta: se poi dice il nome, la voce è pronta
                if not (same_talk and prev.person is None):
                    self.pending_voice = []
                if vemb is not None:
                    self.pending_voice = (self.pending_voice + [vemb])[-5:]
            else:
                self.pending_voice = []
            self.current, self.current_at = who, now
            return who

    def set_current(self, person_id: str = "", stranger_id: str = ""):
        """Chi ha davanti quando prende lei l'iniziativa (saluto o domanda del nome)."""
        with self.lock:
            p = next((p for p in self.people if p.id == person_id), None)
            s = next((s for s in self.strangers if s.id == stranger_id), None)
            self.current = Who(p, "volto") if p else Who(None, "volto", new=True, stranger=s) if s else Who()
            self.current_at = time.time()
            if self.current.new:
                self.pending_voice = []

    def person_key(self) -> str:
        return self.current.person.id if self.current.person else ""

    def person_name(self) -> str:
        return self.current.person.name if self.current.person else ""

    def name_of(self, pid: str) -> str:
        p = next((p for p in self.people if p.id == pid), None)
        return p.name if p else ""

    def owner_unknown(self) -> bool:
        """Chi l'ha installata ha detto il suo nome, ma non sa ancora riconoscerlo."""
        return bool(self.owner) and self.find(self.owner) is None

    # ------------------------------------------------------------ strumenti

    def remember(self, name: str) -> str:
        name = clean_name(name)
        if not name or len(name.split()) > 4:
            return "Nome non valido: serve il nome della persona (es. «Marco»)."
        with self.lock:
            p = self.find(name)
            created = p is None
            if created:
                p = Person(uuid.uuid4().hex[:8], name, time.time())
                self.people.append(p)
            voices = len(self.pending_voice)
            p.voice = (p.voice + self.pending_voice)[-MAX_VOICE:]
            self.pending_voice = []
            s = self.current.stranger
            _people, strangers = self._visible()
            if s is None and len(strangers) == 1:
                s = strangers[0]
            faces = 0
            if s is not None:
                faces = len(s.faces)
                p.face = (p.face + s.faces)[-MAX_FACE:]
                self.strangers = [x for x in self.strangers if x is not s]
                self.seen[p.id] = time.time()
            self.current, self.current_at = Who(p, "nome"), time.time()
            self._save()
        got = " e ".join(x for x in ("voce" if voices or p.voice else "", "volto" if faces or p.face else "") if x)
        if created and not got:
            return (f"Ho segnato {name}, ma non ho ancora né la voce né il volto: imparerò a riconoscere {name} "
                    "quando mi parlerà a voce per qualche secondo.")
        if created:
            return f"Ho conosciuto {name}: da ora so riconoscere {name} ({got})."
        return f"Ok, era {name}: ho aggiornato le impronte di {name} ({got})."

    def forget(self, name: str) -> tuple[str, str | None]:
        with self.lock:
            p = self.find(name)
            if p is None:
                return f"Non conosco nessuno che si chiama {clean_name(name)}.", None
            self.people.remove(p)
            self.seen.pop(p.id, None)
            if self.current.person is p:
                self.current = Who()
            self._save()
            return f"Ho dimenticato {p.name}: voce e volto cancellati.", p.id

    # ------------------------------------------------------------ per il modello

    def describe(self) -> str:
        """Righe per il contesto del turno: chi parla, chi è davanti alla webcam, chi conosce."""
        with self.lock:
            lines = []
            who = self.current
            if who.person:
                lines.append(f"Chi ti parla: {who.person.name}.")
            elif who.new:
                line = "Chi ti parla: una persona che non conosci ancora."
                if self.owner_unknown():
                    line += (f" Potrebbe essere {self.owner}, che ti ha installata: chiediglielo, e se è lui o lei "
                             "usa remember_person.")
                elif time.time() - self.asked_at > ASK_AGAIN_S:
                    line += " Dopo averle risposto chiedile come si chiama; quando te lo dice usa remember_person."
                    self.asked_at = time.time()
                else:
                    line += " Le hai già chiesto il nome: non insistere."
                lines.append(line)
            if self.camera_on:
                people, strangers = self._visible()
                names = [p.name for p in people]
                if strangers:
                    names.append("una persona che non conosci" if len(strangers) == 1
                                 else f"{len(strangers)} persone che non conosci")
                lines.append("Davanti alla webcam: " + (", ".join(names) if names else "nessuno") + ".")
            known = [p.name for p in self.people]
            lines.append("Persone di casa che conosci: " + (", ".join(known) if known else "nessuna, per ora") + ".")
            return " ".join(lines)


PROMPT = """

Persone di casa (riconosci voce e volto, tutto in locale):
- Nel contesto di ogni turno trovi chi ti parla, chi vedi dalla webcam e chi conosci. Chiama le persone per nome \
ogni tanto, con naturalezza.
- Se il contesto dice che chi ti parla non lo conosci, fai come indica (di solito: rispondi e poi chiedi il nome). \
Appena ti dice come si chiama usa remember_person.
- Se qualcuno ti corregge («non sono Marco, sono Luca») usa remember_person col nome giusto.
- Se nel contesto non c'è scritto chi parla, non tirare a indovinare il nome.
- Usa forget_person solo se te lo chiedono."""
