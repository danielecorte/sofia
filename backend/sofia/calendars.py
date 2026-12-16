"""Calendari sul desktop: indirizzi iCal (es. l'«indirizzo segreto in formato iCal» di Google Calendar)
e, se Home Assistant è configurato, i suoi calendari.

Gli indirizzi stanno in calendari.json nella cartella dei dati (non in config.yaml: chi ha l'indirizzo
può leggere il calendario), uno per persona: [{"name": "Mario", "url": "https://…/basic.ics"}].
"""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from dataclasses import dataclass

from .paths import DATA_DIR

CALENDARS_FILE = DATA_DIR / "calendari.json"
ALL_WORDS = {"tutti", "tutto", "tutte", "tutti i calendari", "tutti gli account"}


@dataclass
class Event:
    title: str
    start: dt.datetime        # ora locale; per gli eventi di tutto il giorno, mezzanotte del giorno
    end: dt.datetime
    all_day: bool
    location: str
    person: str               # di chi è il calendario


def normalize(s: str) -> str:
    s = unicodedata.normalize("NFD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", s).split())


def words(s: str) -> list[str]:
    return [w for w in normalize(re.sub(r"[@._\-0-9]+", " ", s)).split() if len(w) >= 2]


def person_name(label: str) -> str:
    """«mario.rossi@example.com» → «Mario»; un nome resta com'è."""
    if "@" in label:
        first = next((p for p in re.split(r"[._\-0-9]+", label.split("@")[0]) if p), label)
        return first[:1].upper() + first[1:]
    return label


# ------------------------------------------------------------------ elenco delle fonti

def load_sources() -> list[dict]:
    try:
        data = json.loads(CALENDARS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [{"name": str(d.get("name", "")).strip(), "url": str(d.get("url", "")).strip()}
            for d in data if isinstance(d, dict) and str(d.get("url", "")).strip()]


def save_sources(sources: list[dict]) -> None:
    clean = [{"name": " ".join(str(s.get("name", "")).split()) or "Calendario", "url": str(s.get("url", "")).strip()}
             for s in sources if str(s.get("url", "")).strip()]
    CALENDARS_FILE.parent.mkdir(parents=True, exist_ok=True)
    CALENDARS_FILE.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")


def valid_url(url: str) -> bool:
    return bool(re.match(r"^(https?|webcal)://\S+$", url.strip(), re.I))


# ------------------------------------------------------------------ lettura

class Calendars:
    """Tutti i calendari configurati. Gli .ics si riscaricano al massimo ogni 10 minuti."""

    CACHE_S = 600

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self._cache: dict[str, tuple[float, bytes]] = {}
        self._lock = threading.Lock()
        self._ha = None
        if cfg.get("tools", {}).get("home_assistant"):
            try:
                from .homeassistant import from_config

                self._ha = from_config(cfg)
            except Exception:  # noqa: BLE001
                self._ha = None

    def people(self) -> list[str]:
        return [s["name"] for s in load_sources()] + [name for _, name in self._ha_calendars()]

    @property
    def available(self) -> bool:
        return bool(load_sources()) or self._ha is not None

    def match(self, who: str) -> list[str] | None:
        """Le persone (nomi dei calendari) che corrispondono a «who», tutte se vuoto o «tutti», None se nessuna."""
        people = self.people()
        if not who.strip() or normalize(who) in ALL_WORDS:
            return people
        wanted = [w for w in words(who) if w not in {"di", "del", "della", "il", "la", "calendario", "account"}]
        if not wanted:
            return None

        def score(name: str) -> int:
            have = words(name)
            return sum(1 for x in wanted if any(h == x or (len(x) >= 3 and h.startswith(x)) for h in have))

        scores = {p: score(p) for p in people}
        best = max(scores.values(), default=0)
        return [p for p, s in scores.items() if s == best] if best > 0 else None

    def no_match(self, who: str) -> str:
        people = self.people()
        if not people:
            return "Non ci sono calendari configurati: si aggiungono nella procedura guidata (Opzioni → Calendari)."
        return f"Non trovo un calendario di «{who}». Calendari configurati: {', '.join(people)}. Chiedi all'utente quale intende."

    def events(self, start: dt.date, days: int = 1, people: list[str] | None = None) -> list[Event]:
        """Eventi dal giorno «start» per «days» giorni, delle persone indicate (None = tutte), in ordine."""
        begin = dt.datetime.combine(start, dt.time())
        end = begin + dt.timedelta(days=days)
        out: list[Event] = []
        for src in load_sources():
            if people is not None and src["name"] not in people:
                continue
            try:
                out += self._ics_events(src, begin, end)
            except Exception as e:  # noqa: BLE001
                print(f"[calendari] {src['name']}: {e}")
        for entity, name in self._ha_calendars():
            if people is not None and name not in people:
                continue
            try:
                out += self._ha_events(entity, name, begin, end)
            except Exception as e:  # noqa: BLE001
                print(f"[calendari] {name}: {e}")
        return sorted(out, key=lambda e: (e.start, not e.all_day))

    # -------------------------------------------------------------- iCal

    def _download(self, url: str) -> bytes:
        url = re.sub(r"^webcal://", "https://", url.strip(), flags=re.I)
        with self._lock:
            hit = self._cache.get(url)
            if hit and time.time() - hit[0] < self.CACHE_S:
                return hit[1]
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (calendar reader)"})
        with urllib.request.urlopen(req, timeout=20) as r:
            data = r.read(20 * 1024 * 1024)
        with self._lock:
            self._cache[url] = (time.time(), data)
        return data

    def _ics_events(self, src: dict, begin: dt.datetime, end: dt.datetime) -> list[Event]:
        import icalendar
        import recurring_ical_events

        cal = icalendar.Calendar.from_ical(self._download(src["url"]))
        out = []
        for comp in recurring_ical_events.of(cal).between(begin, end):
            s = comp.get("DTSTART")
            if s is None:
                continue
            s = s.dt
            e = comp.get("DTEND")
            e = e.dt if e is not None else None
            all_day = not isinstance(s, dt.datetime)
            if all_day:
                start = dt.datetime.combine(s, dt.time())
                stop = dt.datetime.combine(e, dt.time()) if e is not None else start + dt.timedelta(days=1)
            else:
                start = _local(s)
                stop = _local(e) if isinstance(e, dt.datetime) else start
            out.append(Event(str(comp.get("SUMMARY") or "(senza titolo)"), start, stop, all_day,
                             str(comp.get("LOCATION") or ""), src["name"]))
        return out

    # -------------------------------------------------------------- Home Assistant

    def _ha_calendars(self) -> list[tuple[str, str]]:
        if self._ha is None:
            return []
        with self._lock:
            hit = self._cache.get("ha:list")
            if hit and time.time() - hit[0] < self.CACHE_S:
                return [tuple(x) for x in json.loads(hit[1])]
        try:
            items = self._ha.request("GET", "/api/calendars") or []
            found = [(c["entity_id"], person_name(c.get("name") or c["entity_id"].split(".", 1)[-1])) for c in items]
        except Exception as e:  # noqa: BLE001
            print(f"[calendari] Home Assistant: {e}")
            found = []
        with self._lock:
            self._cache["ha:list"] = (time.time(), json.dumps(found).encode())
        return found

    def _ha_events(self, entity: str, name: str, begin: dt.datetime, end: dt.datetime) -> list[Event]:
        tz = dt.datetime.now().astimezone().tzinfo
        q = f"start={_iso(begin.replace(tzinfo=tz))}&end={_iso(end.replace(tzinfo=tz))}"
        out = []
        for ev in self._ha.request("GET", f"/api/calendars/{entity}?{q}") or []:
            s, e = ev.get("start", {}), ev.get("end", {})
            if "date" in s:
                start = dt.datetime.fromisoformat(s["date"])
                stop = dt.datetime.fromisoformat(e.get("date", s["date"]))
                all_day = True
            else:
                start = _local(dt.datetime.fromisoformat(s["dateTime"]))
                stop = _local(dt.datetime.fromisoformat(e.get("dateTime", s["dateTime"])))
                all_day = False
            out.append(Event(ev.get("summary") or "(senza titolo)", start, stop, all_day, ev.get("location") or "", name))
        return out


def _local(d: dt.datetime) -> dt.datetime:
    """Ora locale senza fuso (gli orari «flottanti» degli .ics sono già locali)."""
    return d.astimezone().replace(tzinfo=None) if d.tzinfo else d


def _iso(d: dt.datetime) -> str:
    return urllib.parse.quote(d.isoformat(timespec="seconds"))
