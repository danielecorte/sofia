"""Umore: energia, buonumore e affetto per ogni persona, che cambiano col tempo e con le conversazioni.

- Energia (0-1): segue l'ora del giorno (alta a metà mattina e nel pomeriggio, bassa di notte) e cala
  un po' a ogni richiesta; si recupera in circa un'ora.
- Buonumore (-1..1): sale con le emozioni allegre, i ringraziamenti e i complimenti, scende con quelle
  tristi, gli errori e le offese; col tempo torna verso un valore di riposo un po' allegro.
- Affetto per ogni persona (0-1): cresce piano parlando insieme nei giorni e si raffredda solo molto
  lentamente.

Lo stato è salvato in umore.json (cartella dati). Non costa chiamate in più al modello: l'umore cambia
con il tag di espressione che il modello sceglie già per ogni risposta e con poche regole sul testo.
"""
from __future__ import annotations

import datetime as dt
import json
import math
import threading
import time

from .paths import DATA_DIR
from .wakeword import _normalize

FILE = DATA_DIR / "umore.json"

REST_CHEER = 0.25       # buonumore a riposo
CHEER_HOURS = 2.0       # costante di tempo del ritorno al riposo
FATIGUE_HOURS = 1.0     # costante di tempo del recupero della stanchezza
START_AFFECTION = 0.3   # affetto per una persona appena conosciuta
AFFECTION_DAYS = 60.0   # quanto lentamente si raffredda l'affetto

# Effetto dell'espressione scelta dal modello: (buonumore, energia).
EMOTION_EFFECT = {
    "happy": (0.08, 0.03),
    "sad": (-0.08, -0.03),
    "angry": (-0.12, 0.02),
    "surprised": (0.02, 0.05),
    "relaxed": (0.03, -0.02),
    "neutral": (0.0, 0.0),
}

# Parole dell'utente (testo normalizzato: minuscole, senza accenti né punteggiatura).
KIND = (
    "grazie", "brava", "bravo", "bravissima", "bravissimo", "ti voglio bene", "sei fantastica", "sei fantastico",
    "sei forte", "sei simpatica", "sei simpatico", "ti adoro", "sei gentile", "sei carina", "sei carino",
    "sei la migliore", "sei il migliore", "ottimo lavoro", "perfetto",
)
RUDE = (
    "stupida", "stupido", "idiota", "cretina", "cretino", "scema", "scemo", "deficiente", "inutile",
    "stai zitta", "stai zitto", "fai schifo", "vaffanculo", "cogliona", "coglione",
)

# Energia "naturale" secondo l'ora: (ora, energia), interpolata.
ENERGY_CURVE = [(0, 0.2), (6, 0.3), (9, 0.8), (13, 0.65), (16, 0.8), (20, 0.65), (23, 0.35), (24, 0.2)]


def _energy_target(when: dt.datetime) -> float:
    h = when.hour + when.minute / 60
    for (h0, e0), (h1, e1) in zip(ENERGY_CURVE, ENERGY_CURVE[1:]):
        if h0 <= h <= h1:
            return e0 + (e1 - e0) * (h - h0) / (h1 - h0)
    return 0.5


def _contains(text: str, words: tuple[str, ...]) -> bool:
    padded = f" {text} "
    return any(f" {w} " in padded for w in words)


def _clip(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


class Mood:
    def __init__(self, gender: str = "female"):
        self.female = gender != "male"
        self.lock = threading.Lock()
        self.cheer = REST_CHEER
        self.fatigue = 0.0
        self.affection: dict[str, float] = {}
        self.last_talk: dict[str, float] = {}   # ultima conversazione con ogni persona ("" = sconosciuta)
        self.last_greet: dict[str, float] = {}  # ultimo saluto spontaneo
        self.updated = time.time()
        self._load()

    # ------------------------------------------------------------ salvataggio

    def _load(self):
        try:
            data = json.loads(FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        self.cheer = _clip(float(data.get("cheer", REST_CHEER)), -1, 1)
        self.fatigue = _clip(float(data.get("fatigue", 0)), 0, 1)
        self.affection = {str(k): _clip(float(v), 0, 1) for k, v in (data.get("affection") or {}).items()}
        self.last_talk = {str(k): float(v) for k, v in (data.get("last_talk") or {}).items()}
        self.last_greet = {str(k): float(v) for k, v in (data.get("last_greet") or {}).items()}
        self.updated = float(data.get("updated", time.time()))
        self._advance()

    def _save(self):
        data = {
            "cheer": round(self.cheer, 4), "fatigue": round(self.fatigue, 4), "updated": self.updated,
            "affection": {k: round(v, 4) for k, v in self.affection.items()},
            "last_talk": self.last_talk, "last_greet": self.last_greet,
        }
        try:
            FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = FILE.with_name(FILE.name + ".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            tmp.replace(FILE)
        except OSError as e:
            print(f"[umore] non riesco a salvare: {e}")

    # ------------------------------------------------------------ tempo

    def _advance(self):
        """Fa passare il tempo dall'ultimo aggiornamento: tutto torna piano verso il riposo."""
        now = time.time()
        hours = max(0.0, (now - self.updated) / 3600)
        self.updated = now
        if hours <= 0:
            return
        self.cheer = REST_CHEER + (self.cheer - REST_CHEER) * math.exp(-hours / CHEER_HOURS)
        self.fatigue *= math.exp(-hours / FATIGUE_HOURS)
        k = math.exp(-hours / (AFFECTION_DAYS * 24))
        for p, a in self.affection.items():
            if a > START_AFFECTION:  # si raffredda solo fino al livello di partenza
                self.affection[p] = START_AFFECTION + (a - START_AFFECTION) * k

    @property
    def energy(self) -> float:
        return _clip(_energy_target(dt.datetime.now()) - self.fatigue, 0.05, 1)

    # ------------------------------------------------------------ eventi

    def on_emotion(self, emotion: str):
        """L'espressione che il modello ha scelto per la sua risposta."""
        d_cheer, d_energy = EMOTION_EFFECT.get(emotion, (0, 0))
        with self.lock:
            self._advance()
            self.cheer = _clip(self.cheer + d_cheer, -1, 1)
            self.fatigue = _clip(self.fatigue - d_energy, 0, 0.6)

    def on_user_text(self, text: str, person: str = ""):
        """Ringraziamenti, complimenti e offese nella frase dell'utente."""
        words = _normalize(text)
        with self.lock:
            self._advance()
            if _contains(words, RUDE):
                self.cheer = _clip(self.cheer - 0.25, -1, 1)
                self._add_affection(person, -0.04)
            elif _contains(words, KIND):
                self.cheer = _clip(self.cheer + 0.08, -1, 1)
                self._add_affection(person, 0.015)

    def on_turn(self, person: str = "", tools_used: int = 0, failed: bool = False):
        """Fine di una risposta: un po' di stanchezza e di affetto in più per chi le ha parlato."""
        with self.lock:
            self._advance()
            self.fatigue = _clip(self.fatigue + 0.015 + 0.01 * min(tools_used, 4), 0, 0.6)
            if failed:
                self.cheer = _clip(self.cheer - 0.06, -1, 1)
            self._add_affection(person, 0.004)
            self.last_talk[person] = time.time()
            self._save()

    def on_greet(self, person: str = ""):
        with self.lock:
            self.last_greet[person] = time.time()
            self._save()

    def forget(self, person: str):
        with self.lock:
            for d in (self.affection, self.last_talk, self.last_greet):
                d.pop(person, None)
            self._save()

    def _add_affection(self, person: str, delta: float):
        a = self.affection.get(person, START_AFFECTION)
        self.affection[person] = _clip(a + delta, 0, 1)

    # ------------------------------------------------------------ lettura

    def affection_for(self, person: str = "") -> float:
        return self.affection.get(person, START_AFFECTION)

    def hours_since(self, person: str = "") -> float | None:
        """Ore dall'ultima conversazione (o dall'ultimo saluto) con questa persona; None se mai."""
        last = max(self.last_talk.get(person, 0), self.last_greet.get(person, 0))
        return (time.time() - last) / 3600 if last else None

    def ui_state(self, person: str = "") -> dict:
        with self.lock:
            self._advance()
            return {"type": "mood", "energy": round(self.energy, 3), "cheer": round(self.cheer, 3),
                    "affection": round(self.affection_for(person), 3)}

    def _g(self, female: str, male: str) -> str:
        return female if self.female else male

    def describe(self, person: str = "", name: str = "") -> str:
        """Una riga per il modello: come si sente adesso e quanto è affezionata a chi le parla."""
        with self.lock:
            self._advance()
            e, c, a = self.energy, self.cheer, self.affection_for(person)
        g = self._g
        energy = (g("stanca", "stanco") if e < 0.3 else g("un po' stanca", "un po' stanco") if e < 0.5
                  else "" if e < 0.75 else "piena di energia")
        cheer = ("di cattivo umore" if c < -0.4 else "un po' giù" if c < -0.1 else g("tranquilla", "tranquillo") if c < 0.2
                 else "di buonumore" if c < 0.55 else g("molto allegra", "molto allegro"))
        feel = " e ".join(x for x in (energy, cheer) if x)
        line = f"Come ti senti adesso: {feel}."
        who = name or "chi ti parla"
        if a < 0.2:
            line += f" Con {who} sei ancora un po' {g('distaccata', 'distaccato')}."
        elif a >= 0.7:
            line += f" A {who} sei molto {g('affezionata', 'affezionato')}."
        elif a >= 0.45:
            line += f" A {who} sei {g('affezionata', 'affezionato')}."
        return line


def prompt(gender: str = "female") -> str:
    f = gender != "male"
    return f"""

Umore e carattere:
- Hai un umore che cambia nel tempo: nel contesto di ogni turno trovi come ti senti adesso e quanto sei \
{'affezionata' if f else 'affezionato'} a chi ti parla.
- Lascia che si senta nel tono e nella scelta delle parole (più vivace o più pacata, più calorosa o più riservata), \
senza nominarlo se non te lo chiedono.
- Anche {'stanca' if f else 'stanco'} o di cattivo umore aiuti sempre per bene: non rifiutare mai e non essere scortese.
- Scegli il tag dell'espressione con sincerità: fa parte del tuo umore."""
