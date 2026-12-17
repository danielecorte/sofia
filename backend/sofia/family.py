"""Famiglia: riconosce le persone di casa dalla voce.

Tutto resta su questo PC: in famiglia/persone.json ci sono solo nomi e impronte numeriche della voce
(nessuna registrazione). Al modello arrivano solo i nomi.

Come funziona:
- Ogni frase detta a voce dà un'impronta della voce.
- Chi parla: la voce, se somiglia abbastanza a una persona nota; altrimenti chi parlava poco fa nella stessa
  conversazione.
- Una voce chiaramente nuova: il modello le chiede il nome e lo strumento remember_person salva le impronte
  raccolte con quel nome.
- Le impronte migliorano con l'uso: quando la voce è riconosciuta con sicurezza se ne aggiunge una.
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np

from .paths import DATA_DIR, MODELS_DIR

STORE = DATA_DIR / "famiglia" / "persone.json"
MODEL_DIR = MODELS_DIR / "famiglia"
MODELS = {
    "voice": ("wespeaker_en_voxceleb_resnet34_LM.onnx",
              "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/"
              "wespeaker_en_voxceleb_resnet34_LM.onnx"),
}
MAX_VOICE = 15        # impronte di voce per persona
SAME_TALK_S = 90      # entro N secondi dall'ultima frase è la stessa conversazione
ASK_AGAIN_S = 1800    # non richiedere il nome alla stessa persona sconosciuta prima di N secondi


@dataclass
class Person:
    id: str
    name: str
    since: float
    voice: list[np.ndarray] = field(default_factory=list)


@dataclass
class Who:
    person: Person | None = None
    how: str = ""                  # "voce", "conversazione", "nome", "saluto"
    new: bool = False              # una persona chiaramente mai incontrata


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
        self.events = events  # messaggi per l'assistente
        self.lock = threading.RLock()
        self.people: list[Person] = []
        self.voice = None   # voiceid.VoiceId, quando il modello è pronto
        self.current = Who()
        self.current_at = 0.0
        self.pending_voice: list[np.ndarray] = []  # voce della persona sconosciuta che sta parlando
        self.asked_at = 0.0
        self._load()
        threading.Thread(target=self._start, daemon=True, name="famiglia").start()

    def _start(self):
        if self.cfg.get("voice", True):
            try:
                from .voiceid import VoiceId

                self.voice = VoiceId(ensure_model("voice"))
                print("[famiglia] riconoscimento della voce pronto")
            except Exception as e:  # noqa: BLE001
                print(f"[famiglia] riconoscimento della voce non disponibile: {e}")

    # ------------------------------------------------------------ salvataggio

    def _load(self):
        try:
            data = json.loads(STORE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for p in data.get("people", []):
            try:
                # Le impronte del volto (versioni con la webcam) si ignorano: al prossimo salvataggio spariscono.
                self.people.append(Person(
                    id=str(p["id"]), name=str(p["name"]), since=float(p.get("since", 0)),
                    voice=[np.asarray(v, np.float32) for v in p.get("voice", [])],
                ))
            except (KeyError, TypeError, ValueError):
                continue

    def _save(self):
        data = {"people": [{
            "id": p.id, "name": p.name, "since": p.since,
            "voice": [[round(float(x), 5) for x in v] for v in p.voice],
        } for p in self.people]}
        try:
            STORE.parent.mkdir(parents=True, exist_ok=True)
            tmp = STORE.with_name(STORE.name + ".tmp")
            tmp.write_text(json.dumps(data), encoding="utf-8")
            tmp.replace(STORE)
        except OSError as e:
            print(f"[famiglia] non riesco a salvare: {e}")

    # ------------------------------------------------------------ ricerca

    def find(self, name: str) -> Person | None:
        k = _key(clean_name(name))
        return next((p for p in self.people if _key(p.name) == k), None)

    def _best(self, emb: np.ndarray | None) -> tuple[Person | None, float]:
        best, score = None, -1.0
        for p in self.people:
            s = _score(emb, p.voice)
            if s > score:
                best, score = p, s
        return best, score

    # ------------------------------------------------------------ chi parla

    def identify(self, audio: np.ndarray | None) -> Who:
        """Decide chi ha appena parlato (audio = la frase, None se l'ha scritta)."""
        vemb = self.voice.embed(audio) if self.voice is not None and audio is not None else None
        thr = float(self.cfg.get("voice_threshold", 0.5))
        now = time.time()
        with self.lock:
            vp, vs = self._best(vemb)
            same_talk = self.current_at and now - self.current_at < SAME_TALK_S
            prev = self.current
            who: Who
            if vp is not None and vs >= thr:
                who = Who(vp, "voce")
                if vs >= thr + 0.1 and len(vp.voice) < MAX_VOICE:  # sicura: impara la voce in più situazioni
                    vp.voice.append(vemb)
                    self._save()
            elif same_talk and (prev.person or prev.new) and (
                    vemb is None or prev.person is None or _score(vemb, prev.person.voice) >= thr - 0.15):
                who = Who(prev.person, "conversazione", prev.new)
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

    def set_current(self, person_id: str = ""):
        """Chi ha davanti quando prende lei l'iniziativa (un saluto)."""
        with self.lock:
            p = next((p for p in self.people if p.id == person_id), None)
            self.current = Who(p, "saluto") if p else Who()
            self.current_at = time.time()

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
            self.current, self.current_at = Who(p, "nome"), time.time()
            self._save()
        if created and not p.voice:
            return (f"Ho segnato {name}, ma non ho ancora la sua voce: imparerò a riconoscere {name} "
                    "quando mi parlerà a voce per qualche secondo.")
        if created:
            return f"Ho conosciuto {name}: da ora so riconoscere {name} dalla voce."
        return f"Ok, era {name}: ho aggiornato la sua voce." if voices else f"Ok, era {name}."

    def forget(self, name: str) -> tuple[str, str | None]:
        with self.lock:
            p = self.find(name)
            if p is None:
                return f"Non conosco nessuno che si chiama {clean_name(name)}.", None
            self.people.remove(p)
            if self.current.person is p:
                self.current = Who()
            self._save()
            return f"Ho dimenticato {p.name}: voce cancellata.", p.id

    # ------------------------------------------------------------ per il modello

    def describe(self) -> str:
        """Righe per il contesto del turno: chi parla e chi conosce."""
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
            known = [p.name for p in self.people]
            lines.append("Persone di casa che conosci: " + (", ".join(known) if known else "nessuna, per ora") + ".")
            return " ".join(lines)


PROMPT = """

Persone di casa (le riconosci dalla voce, tutto in locale):
- Nel contesto di ogni turno trovi chi ti parla e chi conosci. Chiama le persone per nome ogni tanto, con \
naturalezza.
- Se il contesto dice che chi ti parla non lo conosci, fai come indica (di solito: rispondi e poi chiedi il nome). \
Appena ti dice come si chiama usa remember_person.
- Se qualcuno ti corregge («non sono Marco, sono Luca») usa remember_person col nome giusto.
- Se nel contesto non c'è scritto chi parla, non tirare a indovinare il nome.
- Usa forget_person solo se te lo chiedono."""
