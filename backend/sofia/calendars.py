"""Calendari sul desktop: indirizzi iCal (es. l'«indirizzo segreto in formato iCal» di Google Calendar)
e, se Home Assistant è configurato, i suoi calendari.

Al posto dell'indirizzo ci può essere l'ID di un calendario Google («…@group.calendar.google.com»): allora si usa
l'API (gcalendar.py), si può anche scrivere, e le persone si leggono dai titoli («🦷 Mario - Dentista»).

Gli indirizzi stanno in calendari.json nella cartella dei dati (non in config.yaml: chi ha l'indirizzo
può leggere il calendario), uno per persona: [{"name": "Mario", "url": "https://…/basic.ics"}].
"""
from __future__ import annotations

import collections
import datetime as dt
import json
import re
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from dataclasses import dataclass, field

from .gcalendar import COLORS, DEFAULT_COLOR, GoogleCalendar, is_calendar_id, make_title, parse_title, plain, times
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
    person: str               # di chi è il calendario, o le persone scritte nel titolo («Mario e Anna»)
    people: list[str] = field(default_factory=list)  # le persone del titolo; vuoto = riguarda tutti
    icon: str = ""
    notes: str = ""
    calendar: str = ""        # calendario Google: il suo ID e quello dell'evento, per modificarlo
    event_id: str = ""
    written: str = ""         # le persone come sono scritte nel titolo, anche «Tutti»
    color_id: str = ""        # colore scelto in Google Calendar ("" = quello del calendario)
    label: str = ""           # la sua etichetta colorata (eventLabelId)
    color: str = ""           # il colore in esadecimale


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
    return is_calendar_id(url) or bool(re.match(r"^(https?|webcal)://\S+$", url.strip(), re.I))


# ------------------------------------------------------------------ lettura

class Calendars:
    """Tutti i calendari configurati. Gli .ics si riscaricano al massimo ogni 10 minuti."""

    CACHE_S = 600
    GOOGLE_CACHE_S = 60       # con l'API gli impegni nuovi si vedono entro un minuto

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self._cache: dict[str, tuple[float, bytes]] = {}
        self._lock = threading.Lock()
        self._google = GoogleCalendar()
        self._label_cache: dict[str, tuple[float, dict[str, str]]] = {}
        self._google_cache: dict[tuple, tuple[float, list[Event]]] = {}
        self.on_change = lambda: None          # dopo una modifica: il calendario sullo schermo si aggiorna
        self._refs: dict[int, Event] = {}      # numeri brevi degli eventi, per dire al modello quale modificare
        self._ha = None
        if cfg.get("tools", {}).get("home_assistant"):
            try:
                from .homeassistant import from_config

                self._ha = from_config(cfg)
            except Exception:  # noqa: BLE001
                self._ha = None

    def people(self) -> list[str]:
        names = [s["name"] for s in load_sources()] + [name for _, name in self._ha_calendars()]
        seen = {normalize(n) for n in names}
        for n in self._title_people():
            if normalize(n) not in seen:
                seen.add(normalize(n))
                names.append(n)
        return names

    def _title_people(self) -> list[str]:
        """Le persone scritte nei titoli dei calendari Google, da due mesi fa a sei mesi avanti."""
        today = dt.datetime.combine(dt.date.today(), dt.time())
        out = []
        for src in self.google_sources():
            try:
                for e in self._google_events(src, today - dt.timedelta(days=60), today + dt.timedelta(days=180), self.CACHE_S):
                    out += e.people
            except Exception as e:  # noqa: BLE001
                print(f"[calendari] {src['name']}: {e}")
        return out

    @staticmethod
    def google_sources() -> list[dict]:
        return [s for s in load_sources() if is_calendar_id(s["url"])]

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
        return f"Non trovo impegni o calendari di «{who}». Persone e calendari che conosco: {', '.join(people)}. Chiedi all'utente quale intende."

    def events(self, start: dt.date, days: int = 1, people: list[str] | None = None,
               errors: list[str] | None = None) -> list[Event]:
        """Eventi dal giorno «start» per «days» giorni, delle persone indicate (None = tutte), in ordine.

        In «errors» finiscono i calendari che non si riescono a leggere."""
        begin = dt.datetime.combine(start, dt.time())
        end = begin + dt.timedelta(days=days)
        out: list[Event] = []
        for src in load_sources():
            if is_calendar_id(src["url"]):
                try:
                    found = self._google_events(src, begin, end)
                except Exception as e:  # noqa: BLE001
                    print(f"[calendari] {src['name']}: {e}")
                    if errors is not None:
                        errors.append(f"{src['name']}: {e}")
                    continue
                wanted = None if people is None or src["name"] in people else {normalize(p) for p in people}
                # Di una persona contano anche gli impegni di tutta la famiglia.
                out += [e for e in found if wanted is None or not e.people or wanted & {normalize(p) for p in e.people}]
                continue
            if people is not None and src["name"] not in people:
                continue
            try:
                out += self._ics_events(src, begin, end)
            except Exception as e:  # noqa: BLE001
                print(f"[calendari] {src['name']}: {e}")
                if errors is not None:
                    errors.append(f"{src['name']}: {e}")
        for entity, name in self._ha_calendars():
            if people is not None and name not in people:
                continue
            try:
                out += self._ha_events(entity, name, begin, end)
            except Exception as e:  # noqa: BLE001
                print(f"[calendari] {name}: {e}")
                if errors is not None:
                    errors.append(f"{name}: {e}")
        return sorted(out, key=lambda e: (e.start, not e.all_day))

    # -------------------------------------------------------------- Google (API)

    def _google_events(self, src: dict, begin: dt.datetime, end: dt.datetime, max_age: float = GOOGLE_CACHE_S) -> list[Event]:
        key = (src["url"], src["name"], begin, end)
        with self._lock:
            hit = self._google_cache.get(key)
            if hit and time.time() - hit[0] < max_age:
                return hit[1]
        items, _role = self._google.list(src["url"], begin, end)
        labels = self._labels(src)
        out = [_google_event(i, src, labels) for i in items]
        with self._lock:
            if len(self._google_cache) > 50:
                self._google_cache.clear()
            self._google_cache[key] = (time.time(), out)
        return out

    def ref(self, e: Event) -> int:
        """Un numero breve per l'evento (0 se non si può modificare)."""
        if not e.event_id:
            return 0
        with self._lock:
            for n, old in self._refs.items():
                if (old.calendar, old.event_id) == (e.calendar, e.event_id):
                    self._refs[n] = e
                    return n
            n = max(self._refs, default=0) + 1
            self._refs[n] = e
            return n

    def by_ref(self, n: int) -> Event | None:
        with self._lock:
            return self._refs.get(int(n))

    def _changed(self) -> None:
        with self._lock:
            self._google_cache.clear()
        self.on_change()

    def _usual_color(self, src: dict, written: str) -> dict:
        """Il colore che di solito hanno gli impegni di quelle persone, per l'API ({} = quello del calendario)."""
        who = {normalize(p) for p in parse_title(f"{written} - x")[1]}
        today = dt.datetime.combine(dt.date.today(), dt.time())
        try:
            events = self._google_events(src, today - dt.timedelta(days=365), today + dt.timedelta(days=180), self.CACHE_S)
        except Exception as e:  # noqa: BLE001
            print(f"[calendari] {src['name']}: {e}")
            return {}
        used = collections.Counter((e.label, e.color_id) for e in events
                                   if who and who == {normalize(p) for p in e.written.split(" e ")})
        label, color = used.most_common(1)[0][0] if used else ("", "")
        return {"eventLabelId": label} if label else {"colorId": color} if color else {}

    def _labels(self, src: dict) -> dict[str, str]:
        """I colori delle etichette. Se non si leggono restano quelli di colorId."""
        with self._lock:
            hit = self._label_cache.get(src["url"])
        if hit and time.time() - hit[0] < self.CACHE_S:
            return hit[1]
        try:
            found = self._google.labels(src["url"])
        except Exception as e:  # noqa: BLE001
            print(f"[calendari] colori di {src['name']}: {e}")
            found = hit[1] if hit else {}
        with self._lock:
            self._label_cache[src["url"]] = (time.time(), found)
        return found

    def add(self, title: str, person: str, start: dt.datetime, end: dt.datetime, all_day: bool,
            location: str = "", notes: str = "", icon: str = "") -> Event:
        src = self.google_sources()[0]
        body = {"summary": make_title(icon, person, title), **times(start, end, all_day)}
        if location:
            body["location"] = location
        if notes:
            body["description"] = notes
        body.update(self._usual_color(src, person))
        item = self._google.insert(src["url"], body)
        self._changed()
        return _google_event(item, src, self._labels(src))

    def change(self, e: Event, title: str | None = None, person: str | None = None, start: dt.datetime | None = None,
               end: dt.datetime | None = None, all_day: bool = False, location: str | None = None,
               notes: str | None = None) -> Event:
        src = next((s for s in self.google_sources() if s["url"] == e.calendar), {"name": e.person, "url": e.calendar})
        body: dict = {}
        if person is not None and normalize(person) != normalize(e.written):
            body.update(self._usual_color(src, person) or {"eventLabelId": ""})  # cambia persona, cambia colore
        if title is not None or person is not None:
            body["summary"] = make_title(e.icon, e.written if person is None else person,
                                         e.title if title is None else title)
        if start is not None and end is not None:
            body.update(times(start, end, all_day))
        if location is not None:
            body["location"] = location
        if notes is not None:
            body["description"] = notes
        item = self._google.patch(e.calendar, e.event_id, body)
        self._changed()
        return _google_event(item, src, self._labels(src))

    def delete(self, e: Event) -> None:
        self._google.delete(e.calendar, e.event_id)
        self._changed()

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


def _google_event(item: dict, src: dict, labels: dict[str, str]) -> Event:
    s, e = item["start"], item.get("end") or item["start"]
    all_day = bool(s.get("date"))
    if all_day:
        start, end = dt.datetime.fromisoformat(s["date"]), dt.datetime.fromisoformat(e["date"])
    else:
        start = _local(dt.datetime.fromisoformat(s["dateTime"].replace("Z", "+00:00")))
        end = _local(dt.datetime.fromisoformat(e["dateTime"].replace("Z", "+00:00")))
    icon, people, title = parse_title(item.get("summary") or "(senza titolo)")
    written = " e ".join(people)
    if any(normalize(p) in ALL_WORDS or normalize(p) in ("famiglia", normalize(src["name"])) for p in people):
        people = []
    name = src["name"].capitalize() if src["name"].isupper() else src["name"]
    return Event(title, start, end, all_day, item.get("location") or "", " e ".join(people) or name, people, icon,
                 plain(item.get("description") or "")[:500], src["url"], item["id"], written,
                 str(item.get("colorId") or ""), str(item.get("eventLabelId") or ""),
                 labels.get(str(item.get("eventLabelId") or ""))
                 or COLORS.get(str(item.get("colorId") or ""), DEFAULT_COLOR))


def _local(d: dt.datetime) -> dt.datetime:
    """Ora locale senza fuso (gli orari «flottanti» degli .ics sono già locali)."""
    return d.astimezone().replace(tzinfo=None) if d.tzinfo else d


def _iso(d: dt.datetime) -> str:
    return urllib.parse.quote(d.isoformat(timespec="seconds"))
