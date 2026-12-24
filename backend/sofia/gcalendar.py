"""Google Calendar con l'API ufficiale: lettura e scrittura del calendario di famiglia.

Accesso con un «account di servizio» di Google Cloud: la sua chiave (google_calendario.json) sta nella cartella
dei dati, e il calendario va condiviso con il suo indirizzo (…gserviceaccount.com). Così sofIA
vede solo quel calendario, non il resto dell'account, e l'accesso non scade.

I titoli del calendario di famiglia sono «🦷 Mario - Dentista»: icona, persona (o più persone), trattino, impegno.
"""
from __future__ import annotations

import base64
import datetime as dt
import html
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from .paths import DATA_DIR

KEY_FILE = DATA_DIR / "google_calendario.json"
TOKEN_URL = "https://oauth2.googleapis.com/token"
API = "https://www.googleapis.com/calendar/v3/calendars"
# Gli eventi in lettura e scrittura; il resto (i colori delle etichette) in sola lettura.
SCOPE = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly"

# I colori degli eventi come li mostra Google Calendar (colorId dell'API).
COLORS = {
    "1": "#7986cb", "2": "#33b679", "3": "#8e24aa", "4": "#e67c73",    # Lavanda, Salvia, Vinaccia, Fenicottero
    "5": "#f6bf26", "6": "#f4511e", "7": "#039be5", "8": "#616161",    # Banana, Mandarino, Pavone, Grafite
    "9": "#3f51b5", "10": "#0b8043", "11": "#d50000",                  # Mirtillo, Basilico, Pomodoro
}
# Oggi il colore sta nell'etichetta dell'evento (eventLabelId), definita nel calendario: vedi labels().
# Senza un colore suo l'evento prende quello del calendario, che un account di servizio non può leggere:
# FAMIGLIA è Eucalipto.
DEFAULT_COLOR = "#009688"


def is_calendar_id(s: str) -> bool:
    """L'ID di un calendario Google: «…@group.calendar.google.com», o l'email per quello principale."""
    return bool(re.match(r"^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$", s.strip()))


# ------------------------------------------------------------------ titoli

def parse_title(title: str) -> tuple[str, list[str], str]:
    """«🦷 Mario e Anna - Dentista» → («🦷», [«Mario», «Anna»], «Dentista»). Senza trattino, nessuna persona."""
    m = re.match(r"^([^\w(\[\"'«]*)(.*)$", title.strip(), re.S)
    icon, rest = m.group(1).strip(" -–—"), m.group(2).strip()
    # Il trattino ha uno spazio almeno da un lato: «Check-up» non è un separatore.
    parts = re.split(r"\s+[-–—]\s*|\s*[-–—]\s+", rest, maxsplit=1)
    if len(parts) == 2 and parts[1].strip():
        names = [n.strip() for n in re.split(r"\s*[,/&+]\s*|\s+ed?\s+", parts[0]) if n.strip()]
        if names and all(len(n.split()) <= 3 and not re.search(r"\d", n) for n in names):
            return icon, names, parts[1].strip()
    return icon, [], rest or title.strip()


def make_title(icon: str, person: str, title: str) -> str:
    head = " ".join(x for x in (icon.strip(), person.strip()) if x)
    if person.strip():
        return f"{head} - {title.strip()}"
    return " ".join(x for x in (head, title.strip()) if x)


def plain(text: str) -> str:
    """Le note di Google Calendar possono contenere HTML."""
    text = re.sub(r"<(br|/p|/li|/div)[^>]*>", "\n", text or "", flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


# ------------------------------------------------------------------ API

class GoogleCalendar:
    def __init__(self):
        self._token = ""
        self._expires = 0.0
        self._key_time = 0.0
        self._lock = threading.Lock()

    @staticmethod
    def key() -> dict:
        try:
            k = json.loads(KEY_FILE.read_text(encoding="utf-8"))
        except OSError:
            raise RuntimeError(f"manca la chiave di Google ({KEY_FILE.name} nella cartella dei dati)") from None
        except ValueError:
            raise RuntimeError(f"{KEY_FILE.name} non è un file JSON valido") from None
        if not isinstance(k, dict) or not k.get("client_email") or not k.get("private_key"):
            raise RuntimeError(f"{KEY_FILE.name} non è la chiave di un account di servizio")
        return k

    def _access_token(self) -> str:
        with self._lock:
            key = self.key()
            changed = KEY_FILE.stat().st_mtime
            if self._token and changed == self._key_time and time.time() < self._expires - 60:
                return self._token
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import padding

            def b64(b: bytes) -> bytes:
                return base64.urlsafe_b64encode(b).rstrip(b"=")

            now = int(time.time())
            claims = {"iss": key["client_email"], "scope": SCOPE, "aud": TOKEN_URL, "iat": now, "exp": now + 3600}
            body = b64(b'{"alg":"RS256","typ":"JWT"}') + b"." + b64(json.dumps(claims).encode())
            private = serialization.load_pem_private_key(key["private_key"].encode(), password=None)
            signed = body + b"." + b64(private.sign(body, padding.PKCS1v15(), hashes.SHA256()))
            data = urllib.parse.urlencode({"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                                           "assertion": signed.decode()}).encode()
            try:
                with urllib.request.urlopen(urllib.request.Request(TOKEN_URL, data=data), timeout=20) as r:
                    tok = json.load(r)
            except urllib.error.HTTPError as e:
                raise RuntimeError(f"Google non accetta la chiave (errore {e.code}): forse è stata cancellata, "
                                   "o l'orologio del computer è sbagliato") from None
            self._token, self._key_time = tok["access_token"], changed
            self._expires = time.time() + int(tok.get("expires_in", 3600))
            return self._token

    def _request(self, method: str, calendar: str, path: str = "/events", query: dict | None = None, body: dict | None = None) -> dict:
        url = f"{API}/{urllib.parse.quote(calendar.strip(), safe='')}{path}"
        if query:
            url += "?" + urllib.parse.urlencode(query)
        req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                     headers={"Authorization": f"Bearer {self._access_token()}",
                                              "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            raise RuntimeError(self._explain(e)) from None
        return json.loads(raw) if raw else {}

    def _explain(self, e: urllib.error.HTTPError) -> str:
        try:
            detail = json.loads(e.read())["error"]
            message = str(detail.get("message", ""))
            reasons = {str(x.get("reason")) for x in detail.get("errors", [])}
        except Exception:  # noqa: BLE001
            message, reasons = "", set()
        if e.code in (404, 410):
            return f"evento o calendario non trovato: il calendario è condiviso con {self.key()['client_email']}?"
        if "accessNotConfigured" in reasons:
            return "nel progetto di Google Cloud va attivata la «Google Calendar API»"
        if e.code == 403 and reasons & {"requiredAccessLevel", "forbidden"}:
            return ("sofIA non ha il permesso di modificare il calendario: nella condivisione serve "
                    "«Apportare modifiche agli eventi»")
        return f"Google Calendar, errore {e.code}: {message}"

    def list(self, calendar: str, begin: dt.datetime, end: dt.datetime) -> tuple[list[dict], str]:
        """Gli eventi (le ricorrenze già aperte) e il livello di accesso («reader», «writer», …)."""
        q = {"singleEvents": "true", "orderBy": "startTime", "maxResults": 2500,
             "timeMin": begin.astimezone().isoformat(), "timeMax": end.astimezone().isoformat()}
        items, role = [], ""
        while True:
            page = self._request("GET", calendar, query=q)
            items += page.get("items", [])
            role = page.get("accessRole", role)
            if not page.get("nextPageToken"):
                return [i for i in items if i.get("status") != "cancelled"], role
            q["pageToken"] = page["nextPageToken"]

    def labels(self, calendar: str) -> dict[str, str]:
        """I colori delle etichette del calendario: {id: «#d50000»}."""
        found = self._request("GET", calendar, "").get("labelProperties", {}).get("eventLabels", [])
        return {str(x["id"]): str(x["backgroundColor"]) for x in found
                if x.get("id") and re.fullmatch(r"#[0-9a-fA-F]{6}", str(x.get("backgroundColor")))}

    def insert(self, calendar: str, body: dict) -> dict:
        return self._request("POST", calendar, query=_label_query(body), body=body)

    def patch(self, calendar: str, event_id: str, body: dict) -> dict:
        return self._request("PATCH", calendar, "/events/" + urllib.parse.quote(event_id, safe=""), _label_query(body), body)

    def delete(self, calendar: str, event_id: str) -> None:
        self._request("DELETE", calendar, "/events/" + urllib.parse.quote(event_id, safe=""))


def _label_query(body: dict) -> dict | None:
    """Google considera l'etichetta solo con eventLabelVersion=1 (e allora ignora colorId)."""
    return {"eventLabelVersion": 1} if "eventLabelId" in body else None


def times(start: dt.datetime, end: dt.datetime, all_day: bool) -> dict:
    """Inizio e fine per l'API. Il campo che non serve va a null: così un evento può passare a tutto il giorno."""
    if all_day:
        return {"start": {"date": start.date().isoformat(), "dateTime": None},
                "end": {"date": end.date().isoformat(), "dateTime": None}}
    return {"start": {"dateTime": start.astimezone().isoformat(), "date": None},
            "end": {"dateTime": end.astimezone().isoformat(), "date": None}}
