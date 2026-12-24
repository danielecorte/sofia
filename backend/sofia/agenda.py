"""Letture programmate degli impegni e avvisi prima di ogni impegno.

«Ogni mattina alle 8 leggimi gli impegni di oggi»: all'orario scelto sofIA legge gli impegni del
calendario; se non ce ne sono sta zitta. Con il preavviso attivo: «Mario, tra 15 minuti: dentista».
Tutto sta in agenda.json nella cartella dei dati; si programma a voce (o scrivendole).
"""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time
from dataclasses import asdict, dataclass, field
from typing import Callable

from .calendars import Calendars, Event, normalize
from .paths import DATA_DIR

AGENDA_FILE = DATA_DIR / "agenda.json"
ALL_DAYS = [1, 2, 3, 4, 5, 6, 7]  # 1 = lunedì … 7 = domenica
WEEKDAYS = [1, 2, 3, 4, 5]
WEEKEND = [6, 7]
DAY_NAMES = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"]


@dataclass
class Plan:
    time: str                       # HH:MM
    days: list[int] = field(default_factory=lambda: list(ALL_DAYS))
    tomorrow: bool = False          # impegni di domani invece che di oggi
    who: str = ""                   # di chi ("" = tutti)

    def describe(self) -> str:
        days = sorted(set(self.days))
        d = {tuple(ALL_DAYS): "ogni giorno", tuple(WEEKDAYS): "dal lunedì al venerdì",
             tuple(WEEKEND): "il sabato e la domenica"}.get(tuple(days)) or ", ".join(DAY_NAMES[i - 1] for i in days)
        return (f"{d} alle {self.time}: impegni di {'domani' if self.tomorrow else 'oggi'}, "
                + (f"di {self.who}" if self.who else "di tutti"))


# ------------------------------------------------------------------ salvataggio

def _load() -> dict:
    try:
        data = json.loads(AGENDA_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(data: dict) -> None:
    AGENDA_FILE.parent.mkdir(parents=True, exist_ok=True)
    AGENDA_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def plans() -> list[Plan]:
    out = []
    for p in _load().get("plans", []):
        try:
            out.append(Plan(str(p["time"]), [int(d) for d in p.get("days", ALL_DAYS)], bool(p.get("tomorrow")), str(p.get("who", ""))))
        except (KeyError, TypeError, ValueError):
            continue
    return out


def add_plan(plan: Plan) -> None:
    data = _load()
    kept = [p for p in plans() if not (p.time == plan.time and sorted(p.days) == sorted(plan.days) and p.who == plan.who)]
    data["plans"] = [asdict(p) for p in kept + [plan]]
    _save(data)


def remove_plan(n: int) -> bool:
    """Toglie la lettura numero n (da 1), o tutte con 0."""
    data = _load()
    current = plans()
    if n == 0:
        data["plans"] = []
        _save(data)
        return bool(current)
    if not 1 <= n <= len(current):
        return False
    data["plans"] = [asdict(p) for i, p in enumerate(current) if i != n - 1]
    _save(data)
    return True


def reminder_minutes() -> int:
    try:
        return max(0, int(_load().get("reminder_minutes", 0)))
    except (TypeError, ValueError):
        return 0


def set_reminder_minutes(m: int) -> None:
    data = _load()
    data["reminder_minutes"] = max(0, min(int(m), 24 * 60))
    _save(data)


# ------------------------------------------------------------------ come si dice a voce

def spoken_time(t: dt.datetime) -> str:
    """«alle 9 e 30», «all'una», «a mezzogiorno»."""
    base = {0: "a mezzanotte", 1: "all'una", 13: "all'una", 12: "a mezzogiorno"}.get(t.hour, f"alle {t.hour}")
    return base if t.minute == 0 else f"{base} e {t.minute}"


def parse_time(s: str) -> str | None:
    """«8», «08:00», «8.30», «20 e 15» → «08:00»; None se non è un orario."""
    m = re.search(r"(\d{1,2})(?:\s*(?:[:.]|e)\s*(\d{1,2}))?", s.strip())
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2) or 0)
    return f"{h:02d}:{mi:02d}" if 0 <= h <= 23 and 0 <= mi <= 59 else None


def parse_days(s: str) -> list[int]:
    n = normalize(s)
    if not n or any(w in n for w in ("ogni", "tutti", "sempre")):
        return list(ALL_DAYS)
    if any(w in n for w in ("feriali", "lavorativi", "settimana lavorativa")):
        return list(WEEKDAYS)
    if "weekend" in n or "fine settimana" in n:
        return list(WEEKEND)
    out = sorted({i + 1 for w in n.split() for i, p in enumerate(("lun", "mar", "mer", "gio", "ven", "sab", "dom"))
                  if w.startswith(p)})
    return out or list(ALL_DAYS)


def _items(events: list[Event]) -> str:
    ordered = sorted(events, key=lambda e: (not e.all_day, e.start))
    parts = [f"tutto il giorno {e.title}" if e.all_day else f"{spoken_time(e.start)} {e.title}" for e in ordered[:8]]
    if len(ordered) > 8:
        parts.append(f"e altri {len(ordered) - 8} impegni")
    return "; ".join(parts)


def compose(cal: Calendars, plan: Plan, now: dt.datetime | None = None) -> str | None:
    """Il testo da leggere, o None se non ci sono impegni (allora sofIA sta zitta)."""
    now = now or dt.datetime.now()
    people = cal.match(plan.who)
    if people is None:
        return None
    day = now.date() + dt.timedelta(days=1 if plan.tomorrow else 0)
    events = cal.events(day, 1, people)
    if not plan.tomorrow:
        events = [e for e in events if e.all_day or e.end > now]  # oggi: solo quelli non ancora finiti
    if not events:
        return None
    groups: dict[str, list[Event]] = {}
    for e in events:
        groups.setdefault(e.person, []).append(e)
    when = "domani" if plan.tomorrow else "oggi"
    greeting = "Buongiorno" if now.hour < 12 else "Buon pomeriggio" if now.hour < 18 else "Buonasera"
    if len(groups) == 1:
        name, items = next(iter(groups.items()))
        verb = "hanno" if len(items[0].people) > 1 else "ha"
        return f"{greeting}! {when.capitalize()} {name} {verb}: {_items(items)}."
    return f"{greeting}! Ecco gli impegni di {when}. " + " ".join(f"{n}: {_items(i)}." for n, i in groups.items())


# ------------------------------------------------------------------ controllo dell'orario

class Scheduler:
    """Ogni 30 secondi: letture in programma e avvisi. «announce» fa parlare l'assistente."""

    def __init__(self, cal: Calendars, announce: Callable[[str], None]):
        self.cal = cal
        self.announce = announce
        self._fired: set[str] = set()
        self._warned: set[str] = set()

    def start(self):
        threading.Thread(target=self._loop, daemon=True, name="impegni").start()

    def _loop(self):
        while True:
            try:
                for text in self.due():
                    self.announce(text)
            except Exception as e:  # noqa: BLE001
                print(f"[impegni] {e}")
            time.sleep(30)

    def due(self, now: dt.datetime | None = None) -> list[str]:
        now = now or dt.datetime.now()
        out = []
        hhmm = now.strftime("%H:%M")
        for p in plans():
            key = f"{now:%Y%m%d}|{p.time}|{sorted(p.days)}|{p.tomorrow}|{p.who}"
            if p.time == hhmm and now.isoweekday() in p.days and key not in self._fired:
                self._fired.add(key)
                text = compose(self.cal, p, now)
                if text:
                    out.append(text)
        if len(self._fired) > 200:
            self._fired.clear()
        out += self._reminders(now)
        return out

    def _reminders(self, now: dt.datetime) -> list[str]:
        minutes = reminder_minutes()
        if not minutes:
            return []
        horizon = now + dt.timedelta(minutes=minutes, seconds=30)
        many = len(self.cal.people()) > 1
        out = []
        days = (horizon.date() - now.date()).days + 1
        for e in self.cal.events(now.date(), days):
            if e.all_day or not (now < e.start <= horizon):
                continue
            key = f"{e.start:%Y%m%d%H%M}|{e.title}|{e.person}"
            if key in self._warned:
                continue
            self._warned.add(key)
            left = max(1, round((e.start - now).total_seconds() / 60))
            who = f"{e.person}, tra" if many else "Tra"
            out.append(f"{who} {'un minuto' if left == 1 else f'{left} minuti'}: {e.title}.")
        if len(self._warned) > 500:
            self._warned.clear()
        return out
