"""Spotify per sofIA, con un account per ogni persona di casa (ognuno serve Premium: il piano Family va bene).

sofIA non suona Spotify da sola: comanda un dispositivo Spotify Connect con le Web API.
  - sul PC: l'app di Spotify (aperta) o il dispositivo già attivo di quell'account;
  - sul chiosco: uno Spotify Soloist per account, avviato da sofIA, che compare su Spotify come «sofIA (Anna)».
    Un dispositivo è collegato a un solo account alla volta, e le API mostrano a ognuno solo i suoi: per questo
    uno a testa. La prima volta ognuno sceglie il suo dal telefono (Spotify → dispositivi), poi resta collegato.

Chi parla (riconosciuto dalla voce, family.py) usa il suo account: «metti la mia playlist». Si può
anche chiedere quello di un altro («la playlist di Anna»). Se non sa chi parla usa l'account di chi ha installato
sofIA (assistant.user_name), o il primo collegato.

Accesso: un'app gratuita su developer.spotify.com (Client ID in config.yaml, spotify.client_id) con indirizzo di
ritorno http://127.0.0.1:8768/callback. Finché l'app è «in sviluppo», ogni account va aggiunto agli utenti
dell'app nella dashboard. «Collega il mio Spotify» apre la pagina di accesso (nel pannello sul chiosco, nel
browser sul PC); il codice torna a un piccolo server locale e i token restano in spotify/<persona>.json, nella
cartella dei dati. PKCE: nessun segreto da custodire. Solo libreria standard.

Stessa interfaccia del lettore di YouTube (player.Player): play, control, duck, stop, active, playing, now.
"""
from __future__ import annotations

import atexit
import base64
import hashlib
import http.server
import json
import os
import random
import secrets
import shutil
import signal
import subprocess
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from .paths import DATA_DIR

API = "https://api.spotify.com/v1"
ACCOUNTS_URL = "https://accounts.spotify.com"
SCOPES = ("user-read-playback-state user-modify-playback-state user-read-currently-playing "
          "playlist-read-private playlist-read-collaborative user-library-read")
ACCOUNTS_DIR = DATA_DIR / "spotify"           # un file per account: {"name": "Anna", "token": {...}}
DEVICES_DIR = DATA_DIR / "soloist"            # chiosco: chiave e collegamento di ogni Spotify Soloist
OLD_TOKEN_FILE = DATA_DIR / "spotify_token.json"  # prima versione, con un solo account
DUCK_VOLUME = 25  # % mentre sofIA ascolta o parla (al massimo: se era già più bassa resta così)
VOLUME_SETTLE = 10  # secondi in cui ci si fida del volume appena impostato e non di quello letto da Spotify
KINDS = ("brano", "artista", "album", "playlist", "preferiti")


class SpotifyError(Exception):
    pass


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    return " ".join("".join(c for c in s if c.isalnum() or c.isspace()).split())


def _key(name: str) -> str:
    return _norm(name).replace(" ", "-") or "principale"


def _sound(name: str) -> str:
    """Il nome come si pronuncia: Erika ed Erica, Sara e Sarah sono la stessa persona (la voce viene trascritta)."""
    k = _key(name).replace("ph", "f").replace("ch", "k").replace("ck", "k").replace("h", "")
    k = k.translate(str.maketrans("cyjw", "kiiv"))
    return "".join(c for i, c in enumerate(k) if i == 0 or c != k[i - 1])


# ------------------------------------------------------------------ un account

class Account:
    def __init__(self, client_id: str, name: str, token: dict | None = None):
        self.client_id = client_id
        self.name = name
        self.key = _key(name)
        self.token: dict[str, Any] = token or {}
        self.state: dict | None = None   # ultimo /me/player
        self.state_at = 0.0              # quando (time.monotonic)
        self.level_set: tuple[int, float] | None = None  # ultimo volume impostato da qui, e quando
        self.volume: int | None = None   # volume da rimettere quando lei smette di parlare, se è stato abbassato
        self._lock = threading.Lock()

    @property
    def file(self) -> Path:
        return ACCOUNTS_DIR / f"{self.key}.json"

    @property
    def linked(self) -> bool:
        return bool(self.token.get("refresh_token"))

    def save(self):
        ACCOUNTS_DIR.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text(json.dumps({"name": self.name, "token": self.token}), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(self.file)

    # -------------------------------------------------------------- token

    def exchange(self, code: str, verifier: str, redirect_uri: str):
        self._token_request({"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri,
                             "code_verifier": verifier})

    def _refresh(self):
        if not self.linked:
            raise SpotifyError(f"lo Spotify di {self.name} non è collegato: dimmi «collega il mio Spotify»")
        self._token_request({"grant_type": "refresh_token", "refresh_token": self.token["refresh_token"]})

    def _token_request(self, data: dict):
        data = {**data, "client_id": self.client_id}
        req = urllib.request.Request(f"{ACCOUNTS_URL}/api/token", data=urllib.parse.urlencode(data).encode(),
                                     headers={"Content-Type": "application/x-www-form-urlencoded"})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                tok = json.loads(r.read())
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")[:200]
            if data["grant_type"] == "refresh_token" and e.code == 400:
                self.token = {}  # accesso revocato: va rifatto
                self.save()
                raise SpotifyError(f"lo Spotify di {self.name} va ricollegato: dimmi «collega il mio Spotify»") from e
            raise SpotifyError(f"Spotify ha rifiutato l'accesso ({e.code}): {detail}") from e
        except (OSError, ValueError) as e:
            raise SpotifyError(f"Spotify non risponde: {e}") from e
        tok["expires_at"] = time.time() + int(tok.get("expires_in", 3600)) - 60
        if "refresh_token" not in tok:  # il rinnovo può non restituirne uno nuovo
            tok["refresh_token"] = self.token.get("refresh_token")
        self.token = tok
        self.save()

    # -------------------------------------------------------------- Web API

    def api(self, method: str, path: str, params: dict | None = None, body: dict | None = None,
            retry: bool = True) -> Any:
        with self._lock:
            if not self.token.get("access_token") or time.time() > self.token.get("expires_at", 0):
                self._refresh()
            token = self.token["access_token"]
        url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
        data = json.dumps(body).encode() if body is not None else (b"" if method in ("PUT", "POST") else None)
        req = urllib.request.Request(url, data=data, method=method, headers={
            "Authorization": f"Bearer {token}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                raw = r.read()
            try:
                return json.loads(raw) if raw.strip() else None
            except ValueError:
                if method == "GET":
                    raise
                return None  # ai comandi (pausa…) a volte risponde 200 con un testo che non è JSON: è andata bene
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            if e.code == 401 and retry:
                self.token["expires_at"] = 0
                return self.api(method, path, params, body, retry=False)
            if e.code == 429 and retry:
                time.sleep(min(int(e.headers.get("Retry-After") or 2), 10))
                return self.api(method, path, params, body, retry=False)
            try:
                err = json.loads(detail).get("error", {})
                reason, message = err.get("reason", ""), err.get("message", "")
            except (ValueError, AttributeError):
                reason, message = "", detail[:200]
            if reason == "NO_ACTIVE_DEVICE":
                raise SpotifyError("nessun dispositivo Spotify acceso") from e
            if reason == "PREMIUM_REQUIRED":
                raise SpotifyError(f"l'account Spotify di {self.name} non è Premium: serve per comandare la musica") from e
            if e.code == 403 and "regist" in message.lower():
                raise SpotifyError(f"l'account Spotify di {self.name} va aggiunto agli utenti dell'app su "
                                   f"developer.spotify.com (Dashboard → l'app → User Management)") from e
            raise SpotifyError(f"Spotify ha risposto {e.code}: {message or reason}") from e
        except (OSError, ValueError) as e:
            raise SpotifyError(f"Spotify non risponde: {e}") from e


# ------------------------------------------------------------------ chiosco: uno Spotify Soloist per account

class Devices:
    """Sul chiosco: un Spotify Soloist (il riproduttore ufficiale) per account, «sofIA (Anna)».

    Ognuno ha la sua cartella soloist/<nome>, con la sua chiave (developer.spotify.com/dashboard/soloist, la salva
    il comando sofia-soloist-chiave) e il collegamento fatto dal telefono. Prima c'era spotifyd: dal 2026 Spotify non
    dà più le chiavi dei brani ai programmi non ufficiali."""

    def __init__(self, prefix: str):
        self.prefix = prefix
        self.exe = shutil.which("soloist")
        self.procs: dict[str, subprocess.Popen] = {}
        self.names: dict[str, str] = {}
        self._failures: dict[str, float] = {}
        self._no_key: set[str] = set()
        atexit.register(self.stop_all)

    @property
    def available(self) -> bool:
        return bool(self.exe)

    def name_for(self, person: str) -> str:
        return f"{self.prefix} ({person})"

    @staticmethod
    def folder(person: str) -> Path:
        """La cartella della persona, anche se la chiave è stata salvata col nome scritto diverso (Erika/Erica)."""
        exact = DEVICES_DIR / _key(person)
        if exact.is_dir() or not DEVICES_DIR.is_dir():
            return exact
        return next((d for d in sorted(DEVICES_DIR.iterdir()) if d.is_dir() and _sound(d.name) == _sound(person)), exact)

    def has_key(self, person: str) -> bool:
        try:
            return any((self.folder(person) / "credentials").iterdir())
        except OSError:
            return False

    def ensure(self, key: str, person: str):
        if not self.exe:
            return
        self.names[key] = person
        proc = self.procs.get(key)
        if proc and proc.poll() is None:
            return
        if proc and time.time() - self._failures.get(key, 0) < 30:
            return  # appena uscito: riprova tra un po'
        if not self.has_key(person):
            if key not in self._no_key:
                print(f"[spotify] per {person} manca la chiave di Spotify Soloist (comando: sofia-soloist-chiave {key})")
                self._no_key.add(key)
            return
        self._no_key.discard(key)
        if proc:
            print(f"[spotify] Soloist di {person} si era chiuso (codice {proc.returncode}"
                  f"{': versione scaduta, va aggiornato' if proc.returncode == 10 else ''}): lo riavvio")
        data = self.folder(person)
        self._kill_stale(data)
        cmd = [self.exe, "--device-name", self.name_for(person), "--integrator-name", "sofIA", "--data-dir", str(data),
               "--cache-dir", str(Path.home() / ".cache" / f"soloist-{key}"), "--cache-size", "1000",
               "--initial-volume", "80"]
        # Solo le variabili che servono: tra quelle di sofIA ci sono le chiavi degli altri servizi.
        env = {k: v for k, v in os.environ.items() if k in ("HOME", "PATH", "LANG", "USER", "XDG_RUNTIME_DIR",
                                                             "DBUS_SESSION_BUS_ADDRESS")}
        try:
            proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, env=env)
        except OSError as e:
            print(f"[spotify] non riesco ad avviare Soloist: {e}")
            return
        (data / "pid").write_text(str(proc.pid))
        self.procs[key] = proc
        self._failures[key] = time.time()
        print(f"[spotify] dispositivo «{self.name_for(person)}» avviato")

    @staticmethod
    def _kill_stale(cache: Path):
        """Un Soloist rimasto da un avvio precedente (sofIA chiusa di colpo) terrebbe occupato il nome."""
        try:
            pid = int((cache / "pid").read_text())
            cmdline = Path(f"/proc/{pid}/cmdline").read_bytes()
        except (OSError, ValueError):
            return
        if b"soloist" in cmdline and str(cache).encode() in cmdline:
            try:
                os.kill(pid, signal.SIGTERM)
                time.sleep(0.5)
            except OSError:
                pass

    def check(self):
        """Riavvia quelli che si sono chiusi, e avvia quelli di cui è appena arrivata la chiave."""
        for key, person in list(self.names.items()):
            self.ensure(key, person)

    def stop(self, key: str, forget: bool = False):
        proc = self.procs.pop(key, None)
        person = self.names.pop(key, None)
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        if forget and person:  # scollegato: via anche la chiave e il collegamento del dispositivo
            shutil.rmtree(self.folder(person), ignore_errors=True)

    def stop_all(self):
        for key in list(self.procs):
            self.stop(key)


# ------------------------------------------------------------------ tutti gli account

class Spotify:
    def __init__(self, cfg: dict, on_change: Callable[[dict], None] = lambda msg: None,
                 who: Callable[[], str] = lambda: ""):
        sp = cfg.get("spotify") or {}
        self.client_id = str(sp.get("client_id") or "").strip()
        self.port = int(sp.get("redirect_port") or 8768)
        self.kiosk = bool((cfg.get("kiosk") or {}).get("enabled"))
        # Sul chiosco: prefisso dei dispositivi di Soloist. Sul PC: dispositivo preferito (vuoto: quello attivo).
        self.device_pref = str(sp.get("device") or ("sofIA" if self.kiosk else "")).strip()
        self.owner = str((cfg.get("assistant") or {}).get("user_name") or "").strip()
        self.default = str(sp.get("default_account") or "").strip()  # se non riconosce chi parla
        self.on_change = on_change
        self.who = who                       # nome di chi sta parlando ("" se non lo sa)
        self.accounts: dict[str, Account] = {}
        self.current: Account | None = None  # l'account della musica che sta suonando (o ha suonato per ultima)
        self.started = False
        self._volume_lock = threading.Lock()  # abbassare e rialzare: uno alla volta
        self.ducked = False
        self._last: dict = {}
        self._login: dict | None = None
        self.devices = Devices(self.device_pref) if self.kiosk else None
        if self.client_id:
            self._load()
            if self.devices:
                for acc in self.accounts.values():
                    self.devices.ensure(acc.key, acc.name)
        threading.Thread(target=self._watch, daemon=True, name="sofia-spotify").start()

    def _load(self):
        if OLD_TOKEN_FILE.exists():  # un solo account (prima versione): diventa quello di chi l'ha installata
            try:
                token = json.loads(OLD_TOKEN_FILE.read_text(encoding="utf-8"))
                Account(self.client_id, self.owner or "principale", token).save()
                OLD_TOKEN_FILE.unlink()
            except (OSError, ValueError) as e:
                print(f"[spotify] vecchio accesso non leggibile: {e}")
        for f in sorted(ACCOUNTS_DIR.glob("*.json")) if ACCOUNTS_DIR.exists() else []:
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                acc = Account(self.client_id, str(data["name"]), data.get("token") or {})
            except (OSError, ValueError, KeyError) as e:
                print(f"[spotify] {f.name} non leggibile: {e}")
                continue
            if acc.linked:
                self.accounts[acc.key] = acc

    @property
    def redirect_uri(self) -> str:
        return f"http://127.0.0.1:{self.port}/callback"

    @property
    def connected(self) -> bool:
        return bool(self.client_id and self.accounts)

    def names(self) -> list[str]:
        return [a.name for a in self.accounts.values()]

    def _account_of(self, person: str) -> Account | None:
        """L'account di una persona, anche se il nome è scritto in un altro modo (Erika/Erica)."""
        if not person:
            return None
        return self.accounts.get(_key(person)) or next(
            (a for a in self.accounts.values() if _sound(a.name) == _sound(person)), None)

    def account_for(self, person: str = "") -> Account:
        """L'account da usare: quello chiesto, se no di chi parla, se no il predefinito (spotify.default_account), se no
        di chi l'ha installata, se no il primo."""
        if person:
            acc = self._account_of(person)
            if acc:
                return acc
            known = ", ".join(self.names()) or "nessuno"
            raise SpotifyError(f"{person} non ha collegato Spotify (collegati: {known})")
        speaker = self.who()
        for name in (speaker, self.default, self.owner):
            acc = self._account_of(name)
            if acc:
                return acc
        if not self.accounts:
            raise SpotifyError("Spotify non è collegato: dimmi «collega il mio Spotify»")
        return next(iter(self.accounts.values()))

    # -------------------------------------------------------------- accesso (PKCE)

    def login_url(self, person: str, on_done: Callable[[str], None] = lambda text: None) -> str:
        """Prepara l'accesso per una persona: restituisce la pagina da aprire e aspetta il ritorno."""
        if not self.client_id:
            raise SpotifyError("manca spotify.client_id in config.yaml")
        person = " ".join(person.split()).strip()
        if not person:
            raise SpotifyError("di chi è l'account?")
        verifier = secrets.token_urlsafe(64)[:96]
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        state = secrets.token_urlsafe(16)
        self._login = {"verifier": verifier, "state": state, "person": person}
        self._serve_callback(on_done)
        return f"{ACCOUNTS_URL}/authorize?" + urllib.parse.urlencode({
            "client_id": self.client_id, "response_type": "code", "redirect_uri": self.redirect_uri,
            "scope": SCOPES, "state": state, "code_challenge_method": "S256", "code_challenge": challenge,
            "show_dialog": "true",  # con più account: sempre la pagina di accesso, non quello di prima
        })

    def _linked(self, person: str, code: str, verifier: str) -> str:
        known = self._account_of(person)   # ricollegato con il nome scritto diverso: resta lo stesso account
        acc = Account(self.client_id, known.name if known else person)
        acc.exchange(code, verifier, self.redirect_uri)
        old = self.accounts.get(acc.key)
        if old is self.current:
            self.current = acc
        self.accounts[acc.key] = acc
        text = f"lo Spotify di {person} è collegato"
        if self.devices and self.devices.available:
            self.devices.ensure(acc.key, acc.name)
            if not self.devices.has_key(acc.name):
                return text + f". Per farlo suonare qui manca ancora la chiave di Spotify Soloist di {acc.name}"
            text += (f". Ora, dal telefono di {person}, nell'app di Spotify scegli una volta il dispositivo "
                     f"«{self.devices.name_for(acc.name)}»")
        return text

    def _serve_callback(self, on_done: Callable[[str], None]):
        spotify = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):  # niente righe nel registro per ogni richiesta
                pass

            def do_GET(self):
                url = urllib.parse.urlparse(self.path)
                if url.path != "/callback":
                    self.send_error(404)
                    return
                q = urllib.parse.parse_qs(url.query)
                login = spotify._login or {}
                if not login or q.get("state", [""])[0] != login.get("state"):
                    # Non è il ritorno che aspettiamo: si rifiuta e si continua ad aspettare quello vero.
                    self.send_error(400, "richiesta non valida")
                    return
                if "error" in q:
                    ok, text = False, f"accesso negato ({q['error'][0]})"
                else:
                    try:
                        ok, text = True, spotify._linked(login["person"], q.get("code", [""])[0], login["verifier"])
                    except SpotifyError as e:
                        ok, text = False, str(e)
                body = (f"<!DOCTYPE html><meta charset='utf-8'><title>sofIA</title>"
                        f"<body style='font-family:sans-serif;text-align:center;margin:20vh 8vw;font-size:24px'>"
                        f"{'✅' if ok else '⚠️'} {text[:1].upper() + text[1:]}.<br>"
                        f"<small>Puoi chiudere questa pagina.</small>").encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                spotify._login = None
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                on_done(f"{text[:1].upper() + text[1:]}." if ok else f"Non sono riuscita a collegare Spotify: {text}.")

        old = getattr(self, "_server", None)
        if old:  # un accesso lasciato a metà: vale solo l'ultimo
            threading.Thread(target=old.shutdown, daemon=True).start()
            old.server_close()
            time.sleep(0.2)
        try:
            server = http.server.HTTPServer(("127.0.0.1", self.port), Handler)
        except OSError as e:
            raise SpotifyError(f"la porta {self.port} è occupata ({e})") from e
        self._server = server

        def run():
            # Dieci minuti per accedere, poi il server si chiude.
            timer = threading.Timer(600, server.shutdown)
            timer.daemon = True
            timer.start()
            server.serve_forever()
            timer.cancel()
            server.server_close()
            if self._server is server:
                self._server = None

        threading.Thread(target=run, daemon=True, name="sofia-spotify-login").start()

    def unlink(self, person: str) -> str:
        acc = self._account_of(person)
        if not acc:
            return f"{person} non aveva collegato Spotify."
        self.accounts.pop(acc.key, None)
        if acc is self.current:
            self.stop(quiet=False)
            self.current = None
        acc.file.unlink(missing_ok=True)
        if self.devices:
            self.devices.stop(acc.key, forget=True)
        return f"Ho scollegato lo Spotify di {acc.name}."

    # -------------------------------------------------------------- dispositivo

    def _device(self, acc: Account) -> str:
        devices = (acc.api("GET", "/me/player/devices") or {}).get("devices", [])
        devices = [d for d in devices if not d.get("is_restricted")]
        if self.devices:
            # Sul chiosco si suona dal suo dispositivo, mai sul telefono di qualcuno.
            want = self.devices.name_for(acc.name)
            named = [d for d in devices if _norm(d.get("name", "")) == _norm(want)]
            if named:
                return named[0]["id"]
            if not self.devices.has_key(acc.name):
                raise SpotifyError(f"per {acc.name} manca la chiave di Spotify Soloist, va inserita una volta")
            raise SpotifyError(f"non vedo «{want}» tra i dispositivi di {acc.name}. La prima volta va scelto dal "
                               f"telefono: Spotify → icona dei dispositivi → {want}")
        if self.device_pref:
            named = [d for d in devices if _norm(d.get("name", "")) == _norm(self.device_pref)]
            if named:
                return named[0]["id"]
        for pick in (lambda d: d.get("is_active"), lambda d: d.get("type") == "Computer", lambda d: True):
            found = [d for d in devices if pick(d)]
            if found:
                return found[0]["id"]
        raise SpotifyError(f"non vedo nessun dispositivo Spotify acceso per {acc.name}: apri Spotify sul "
                           f"computer o sul telefono")

    # -------------------------------------------------------------- comandi

    def play(self, query: str, kind: str = "", person: str = "") -> str:
        query = " ".join(query.split())[:200]
        kind = kind if kind in KINDS else ""
        try:
            acc = self.account_for(person)
            what, body = self._find(acc, query, kind)
            device = self._device(acc)
            # Una musica alla volta: se suonava quella di un altro, si ferma.
            if self.current and self.current is not acc and self.playing:
                try:
                    self.current.api("PUT", "/me/player/pause")
                except SpotifyError:
                    pass
            acc.api("PUT", "/me/player/play", {"device_id": device}, body)
            if kind in ("preferiti", "playlist", "artista"):
                try:
                    acc.api("PUT", "/me/player/shuffle", {"state": "true", "device_id": device})
                except SpotifyError:
                    pass
        except SpotifyError as e:
            print(f"[spotify] non parte ({kind or 'ricerca'}): {e}")
            return f"Spotify: {e}."
        self.current, self.started = acc, True
        for _ in range(3):  # accettato non vuol dire che suoni: si guarda
            time.sleep(1.5)
            self._poll()
            if (acc.state or {}).get("is_playing"):
                break
        else:
            print("[spotify] comando accettato, ma non risulta in riproduzione")
            return "Spotify ha accettato la richiesta, ma la musica non risulta partita."
        title = self.now().get("title")
        whose = f" (account di {acc.name})" if len(self.accounts) > 1 else ""
        return f"Sto suonando su Spotify {what}{whose}" + (f": {title}." if title else ".")

    def _find(self, acc: Account, query: str, kind: str) -> tuple[str, dict]:
        """Cosa suonare: (descrizione per la risposta, corpo per /me/player/play)."""
        if kind == "preferiti":
            items = (acc.api("GET", "/me/tracks", {"limit": 50}) or {}).get("items", [])
            uris = [i["track"]["uri"] for i in items if i.get("track")]
            if not uris:
                raise SpotifyError(f"non trovo brani tra i preferiti di {acc.name}")
            random.shuffle(uris)
            return f"i brani preferiti di {acc.name}", {"uris": uris}
        if not query:
            raise SpotifyError("dimmi cosa vuoi ascoltare")
        if kind in ("", "playlist"):
            mine = self._my_playlist(acc, query)
            if mine:
                return f"la playlist «{mine['name']}»", {"context_uri": mine["uri"]}
        types = {"brano": "track", "artista": "artist", "album": "album", "playlist": "playlist"}
        res = acc.api("GET", "/search", {"q": query, "type": types[kind] if kind else "track,artist", "limit": 5}) or {}
        first = lambda key: next((x for x in (res.get(key) or {}).get("items", []) if x), None)  # noqa: E731
        artist, track = first("artists"), first("tracks")
        album, playlist = first("albums"), first("playlists")
        # Senza indicazioni: se la richiesta è il nome di un artista, si ascolta l'artista (non un suo brano).
        if artist and (kind == "artista" or not kind and _norm(artist["name"]) == _norm(query)):
            return artist["name"], {"context_uri": artist["uri"]}
        if album and kind == "album":
            return f"l'album «{album['name']}» di {album['artists'][0]['name']}", {"context_uri": album["uri"]}
        if playlist and kind == "playlist":
            return f"la playlist «{playlist['name']}»", {"context_uri": playlist["uri"]}
        if track:
            # Il brano dentro il suo album: finito quello, la musica continua.
            return (f"«{track['name']}» di {track['artists'][0]['name']}",
                    {"context_uri": track["album"]["uri"], "offset": {"uri": track["uri"]}})
        if artist:
            return artist["name"], {"context_uri": artist["uri"]}
        raise SpotifyError(f"non trovo niente per «{query}»")

    @staticmethod
    def _my_playlist(acc: Account, query: str) -> dict | None:
        want = _norm(query)
        if not want:
            return None
        found = []
        for offset in range(0, 200, 50):
            page = acc.api("GET", "/me/playlists", {"limit": 50, "offset": offset}) or {}
            found += [p for p in page.get("items", []) if p]
            if not page.get("next"):
                break
        exact = [p for p in found if _norm(p.get("name", "")) == want]
        partial = [p for p in found if want in _norm(p.get("name", ""))]
        return (exact or partial or [None])[0]

    def current_volume(self) -> int | None:
        """Volume scelto per la musica (non quello abbassato mentre sofIA parla), None se non si sa."""
        if self.current and self.current.volume is not None:
            return self.current.volume
        return self._level(self.current) if self.current else None

    @staticmethod
    def _level(acc: Account) -> int | None:
        """Volume del dispositivo. Dopo un cambio Spotify riporta ancora quello vecchio per qualche secondo."""
        if acc.level_set and time.monotonic() - acc.level_set[1] < VOLUME_SETTLE:
            return acc.level_set[0]
        current = ((acc.state or {}).get("device") or {}).get("volume_percent")
        return int(current) if current is not None else None

    def control(self, action: str, level: int | None = None) -> str:
        if not self.current:
            return "Non sto suonando niente."
        try:
            result = self._control(self.current, action, level)
        except SpotifyError as e:
            result = f"Spotify: {e}."
        self._poll()
        return result

    def _control(self, acc: Account, action: str, level: int | None) -> str:
        playing = bool(acc.state and acc.state.get("is_playing"))
        if action == "play_pausa":
            acc.api("PUT", "/me/player/pause" if playing else "/me/player/play")
            return "In pausa." if playing else "Riprendo."
        if action == "pausa":
            acc.api("PUT", "/me/player/pause")
            return "In pausa."
        if action == "riprendi":
            acc.api("PUT", "/me/player/play")
            return "Riprendo."
        if action == "successivo":
            acc.api("POST", "/me/player/next")
            return "Brano successivo."
        if action == "precedente":
            acc.api("POST", "/me/player/previous")
            return "Brano precedente."
        if action == "stop":
            # Spotify non ha uno stop: pausa, e la musica non è più «sua».
            if playing:
                acc.api("PUT", "/me/player/pause")
            self.started = False
            return "Musica fermata."
        if action == "volume" and level is not None:
            level = max(0, min(100, int(level)))
            with self._volume_lock:
                if self.ducked:
                    acc.volume = level  # si applica quando lei smette di parlare
                else:
                    self._set_volume(acc, level)
            return f"Musica al {level}%."
        return "Comando non valido."

    def stop(self, quiet: bool = False):
        if self.current and self.active:
            try:
                self._control(self.current, "stop", None)
            except SpotifyError:
                pass
        self.started = False
        if not quiet:
            self._notify(force=True)

    def duck(self, on: bool):
        """Musica più bassa mentre sofIA ascolta o parla (solo se suona: ogni cambio è una chiamata alle API)."""
        if on == self.ducked:
            return
        self.ducked = on
        acc = self.current
        if on and (not acc or not self.playing):
            return
        if not on and not any(a.volume is not None for a in self.accounts.values()) and not self._volume_lock.locked():
            return

        def apply():
            with self._volume_lock:
                if self.ducked != on:
                    return  # nel frattempo ha cambiato stato: ci pensa l'altro giro
                if on:
                    current = self._level(acc)
                    if acc.volume is None and current is not None and current > DUCK_VOLUME:
                        acc.volume = current
                        self._set_volume(acc, DUCK_VOLUME)
                    return
                # Tutti quelli abbassati, anche se intanto la musica si è fermata o è passata a un altro account:
                # se no quel dispositivo resterebbe basso per sempre.
                for a in list(self.accounts.values()):
                    if a.volume is not None and self._set_volume(a, a.volume):
                        a.volume = None

        threading.Thread(target=apply, daemon=True).start()

    @staticmethod
    def _set_volume(acc: Account, level: int) -> bool:
        params = {"volume_percent": level}
        device = (acc.state or {}).get("device") or {}
        if device.get("id"):
            params["device_id"] = device["id"]
        try:
            acc.api("PUT", "/me/player/volume", params)
        except SpotifyError as e:
            print(f"[spotify] volume: {e}")
            return False
        device["volume_percent"] = level  # senza aspettare la prossima lettura
        acc.level_set = (level, time.monotonic())
        return True

    # -------------------------------------------------------------- stato

    def _poll_account(self, acc: Account) -> dict | None:
        asked = time.monotonic()
        try:
            acc.state = acc.api("GET", "/me/player")
        except SpotifyError:
            return None
        acc.state_at = (asked + time.monotonic()) / 2  # a quando si riferisce progress_ms
        return acc.state

    def karaoke(self, fresh: bool = False) -> dict | None:
        """Per il karaoke: canzone, artista, durata e punto in cui è (secondi)."""
        if fresh and self.current:
            self._poll_account(self.current)
        state = self.current.state if self.active else None
        item = (state or {}).get("item")
        if not item:
            return None
        playing = bool(state.get("is_playing"))
        elapsed = time.monotonic() - self.current.state_at if playing else 0
        artists = item.get("artists") or [{}]
        return {"song": item.get("name", ""), "artist": artists[0].get("name", ""), "playing": playing,
                "seconds": (item.get("duration_ms") or 0) / 1000,
                "position": (state.get("progress_ms") or 0) / 1000 + elapsed}

    def _on_own_device(self, acc: Account) -> bool:
        device = ((acc.state or {}).get("device") or {}).get("name", "")
        return bool(self.devices) and _norm(device) == _norm(self.devices.name_for(acc.name))

    def _poll(self):
        acc = self.current
        if acc:
            state = self._poll_account(acc)
            if not state or not state.get("item"):
                self.started = False
            elif state.get("is_playing") and self._on_own_device(acc):
                self.started = True  # sul chiosco è sua anche se l'ha fatta partire il telefono
        self._notify()

    def _scan(self):
        """Chiosco: qualcuno ha fatto partire la musica dal telefono su uno dei dispositivi di sofIA?"""
        for acc in list(self.accounts.values()):
            if acc is self.current and self.started:
                continue
            state = self._poll_account(acc)
            if state and state.get("is_playing") and self._on_own_device(acc):
                self.current, self.started = acc, True
                self._notify()
                return

    @property
    def active(self) -> bool:
        return self.connected and self.started and self.current is not None

    @property
    def playing(self) -> bool:
        return self.active and bool(self.current.state and self.current.state.get("is_playing"))

    def now(self) -> dict:
        state = self.current.state if self.current else None
        if not self.active or not state:
            return {"type": "now_playing", "playing": False, "title": ""}
        item = state.get("item") or {}
        artists = ", ".join(a["name"] for a in item.get("artists", []))
        title = f"{item.get('name', '')} – {artists}" if artists else str(item.get("name", ""))
        msg = {"type": "now_playing", "playing": bool(state.get("is_playing")), "title": title, "source": "spotify",
               "volume": self.current_volume()}
        if len(self.accounts) > 1:
            msg["account"] = self.current.name
        return msg

    def _notify(self, force: bool = False):
        msg = self.now()
        if force or msg != self._last:
            self._last = msg
            self.on_change(msg)

    def _watch(self):
        # Spesso quando suona (per la barra del brano e il ballo); sul chiosco ogni 30 secondi guarda anche se
        # qualcuno ha fatto partire la musica dal telefono, e riavvia i Soloist che si sono chiusi.
        last_scan = 0.0
        while True:
            time.sleep(4 if self.started else 10)
            if not self.connected:
                continue
            try:
                if self.started:
                    self._poll()
                if self.devices and time.time() - last_scan > 30:
                    last_scan = time.time()
                    self.devices.check()
                    self._scan()
            except Exception as e:  # noqa: BLE001  (il thread non deve morire)
                print(f"[spotify] {e}")
