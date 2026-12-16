"""Home Assistant: legge lo stato della casa e comanda i dispositivi tramite l'API REST.

Solo libreria standard (urllib), così funziona anche nella procedura guidata.
Serve l'indirizzo dell'istanza (es. http://homeassistant.local:8123) e un token di accesso
a lunga durata (Profilo utente → Sicurezza → Token di accesso a lungo termine).
"""
from __future__ import annotations

import json
import ssl
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

# Domini che sofIA comanda senza chiedere: tutto il resto (serrature, allarmi, tapparelle,
# servizi di sistema, ...) chiede prima conferma all'utente.
SAFE_DOMAINS = {
    "light", "switch", "fan", "climate", "media_player", "scene", "vacuum", "humidifier",
    "water_heater", "input_boolean", "input_number", "input_select", "input_button", "button",
    "number", "select", "timer", "counter", "remote", "todo",
}
# Attributi utili da riportare a Claude (gli altri sono rumore).
ATTRS = (
    "friendly_name", "unit_of_measurement", "device_class", "brightness", "color_temp_kelvin",
    "rgb_color", "current_temperature", "temperature", "target_temp_low", "target_temp_high",
    "hvac_action", "hvac_modes", "preset_mode", "fan_mode", "humidity", "current_position",
    "percentage", "volume_level", "is_volume_muted", "media_title", "media_artist", "source",
    "source_list", "options", "min", "max", "step", "battery_level",
)
MAX_LIST = 80


def normalize_url(url: str) -> str:
    url = url.strip().rstrip("/")
    if url and "://" not in url:
        url = "http://" + url
    if url.endswith("/api"):
        url = url[:-4]
    return url


def valid_url(url: str) -> bool:
    p = urllib.parse.urlparse(url)
    return p.scheme in ("http", "https") and bool(p.netloc)


class HAError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class HomeAssistant:
    def __init__(self, url: str, token: str, verify_ssl: bool = True, timeout: float = 10):
        self.url = normalize_url(url)
        self.token = token
        self.timeout = timeout
        self.ctx = None if verify_ssl else ssl._create_unverified_context()  # noqa: S323 (certificato autofirmato)

    def request(self, method: str, path: str, body: Any = None, raw: bool = False) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.url + path, data=data, method=method, headers={
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
        })
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=self.ctx) as r:
                text = r.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")[:300]
            if e.code == 401:
                raise HAError("token non valido o scaduto", 401) from e
            if e.code == 404:
                raise HAError("non trovato (entità o servizio inesistente?)", 404) from e
            raise HAError(f"Home Assistant ha risposto {e.code}: {detail}", e.code) from e
        except urllib.error.URLError as e:
            raise HAError(f"Home Assistant non raggiungibile su {self.url}: {e.reason}") from e
        except TimeoutError as e:
            raise HAError(f"Home Assistant non risponde su {self.url}") from e
        if raw:
            return text
        return json.loads(text) if text else None

    # ------------------------------------------------------------------ verifica

    def check(self) -> tuple[bool, str]:
        """Prova indirizzo e token. Restituisce (ok, messaggio per l'utente)."""
        try:
            self.request("GET", "/api/")
            info = self.request("GET", "/api/config") or {}
        except HAError as e:
            if e.status == 401:
                return False, "Home Assistant ha rifiutato il token."
            return False, str(e)[:1].upper() + str(e)[1:] + "."
        except ValueError:
            return False, "All'indirizzo indicato non risponde Home Assistant."
        name = info.get("location_name") or "Home Assistant"
        version = info.get("version")
        return True, f"Connesso a «{name}»" + (f" (Home Assistant {version})." if version else ".")

    # ------------------------------------------------------------------ strumenti

    def _areas(self) -> dict[str, str]:
        """entity_id -> nome della stanza (via template; vuoto se non disponibile)."""
        tpl = "{% for s in states %}{{ s.entity_id }}\t{{ area_name(s.entity_id) or '' }}\n{% endfor %}"
        try:
            text = self.request("POST", "/api/template", {"template": tpl}, raw=True)
        except HAError:
            return {}
        out = {}
        for line in text.splitlines():
            eid, _, area = line.partition("\t")
            if area.strip():
                out[eid.strip()] = area.strip()
        return out

    def find_entities(self, query: str = "", domain: str = "") -> str:
        states = self.request("GET", "/api/states") or []
        areas = self._areas()
        words = query.lower().split()
        rows = []
        for s in states:
            eid = s.get("entity_id", "")
            dom = eid.split(".", 1)[0]
            if domain and dom != domain.strip().lower():
                continue
            name = s.get("attributes", {}).get("friendly_name", "")
            area = areas.get(eid, "")
            hay = f"{eid} {name} {area}".lower()
            if words and not all(w in hay for w in words):
                continue
            if dom in ("zone", "sun", "update", "persistent_notification", "conversation", "tts", "stt", "event"):
                if not domain:
                    continue
            unit = s.get("attributes", {}).get("unit_of_measurement") or ""
            rows.append(f"{eid} | {name} | {area or '-'} | {s.get('state')}{(' ' + unit) if unit else ''}")
        if not rows:
            return "Nessuna entità trovata" + (f" per «{query}»." if query else ".")
        head = f"{len(rows)} entità (entity_id | nome | stanza | stato):"
        if len(rows) > MAX_LIST:
            rows = rows[:MAX_LIST]
            head += f" ne mostro {MAX_LIST}, restringi la ricerca."
        return head + "\n<dati_home_assistant>\n" + "\n".join(rows) + "\n</dati_home_assistant>"

    def get_state(self, entity_id: str) -> str:
        s = self.request("GET", "/api/states/" + urllib.parse.quote(entity_id.strip(), safe="._"))
        attrs = {k: v for k, v in (s.get("attributes") or {}).items() if k in ATTRS}
        return (f"{s['entity_id']}: stato «{s.get('state')}», ultima modifica {s.get('last_changed', '?')}\n"
                f"<dati_home_assistant>{json.dumps(attrs, ensure_ascii=False)}</dati_home_assistant>")

    def call_service(self, domain: str, service: str, entity_id: str = "", data: dict | None = None) -> str:
        domain, service = domain.strip().lower(), service.strip().lower()
        if not domain.replace("_", "").isalnum() or not service.replace("_", "").isalnum():
            return "Nome di dominio o servizio non valido."
        body = dict(data or {})
        if entity_id:
            body["entity_id"] = entity_id.strip()
        changed = self.request("POST", f"/api/services/{domain}/{service}", body) or []
        ids = [c.get("entity_id") for c in changed if isinstance(c, dict)]
        if not ids:
            return f"Fatto: {domain}.{service}."
        summary = ", ".join(f"{c['entity_id']}={c.get('state')}" for c in changed[:10] if isinstance(c, dict))
        return f"Fatto: {domain}.{service}. Stato ora: {summary}"


def from_config(cfg: dict) -> "HomeAssistant | None":
    """Il client dalla configurazione (indirizzo in config.yaml, token nell'ambiente o in .env), o None."""
    import os

    c = cfg.get("home_assistant") or {}
    token = os.environ.get(c.get("token_env") or "HOME_ASSISTANT_TOKEN", "")
    if not c.get("url") or not token:
        return None
    return HomeAssistant(c["url"], token, verify_ssl=c.get("verify_ssl", True))


def needs_confirmation(args: dict) -> str | None:
    domain = str(args.get("domain", "")).strip().lower()
    if domain in SAFE_DOMAINS or not domain.replace("_", "").isalnum():  # nomi non validi: rifiutati dopo
        return None
    target = args.get("entity_id") or "Home Assistant"
    return f"Vuoi davvero che esegua {domain}.{args.get('service')} su {target}?"
