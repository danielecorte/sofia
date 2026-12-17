"""Rete di sofIA: più sofIA nella stessa rete di casa (PC Windows o Linux, il chiosco) si trovano e si parlano.

- Si riconoscono con un «codice della casa», uguale su tutte: chi non lo conosce non le vede e non può
  chiedere niente. Il codice non viaggia mai: firma (HMAC-SHA256) gli annunci e ogni richiesta.
  I contenuti non sono cifrati: va bene per la rete di casa, non per una rete pubblica.
- Ogni 20 secondi ognuna si annuncia in broadcast UDP (porta 8767); risponde in HTTP (porta 8766).
- Condividono solo i documenti creati da sofIA (non il resto del disco): ognuna copia da sé quelli nuovi
  delle altre, così un PDF fatto ieri sul chiosco c'è anche sul PC quando il chiosco è spento.
- Possono mandarsi messaggi da leggere a voce («di' alla sofia della cucina che la cena è pronta»).

Protocollo (lo stesso per ogni sofIA, anche per un'app su un altro sistema):
  annuncio UDP  {"sofia":1,"id","name","device","port","ts","sig"}, sig = HMAC(k, "beacon|id|name|port|ts")
  richieste     X-Sofia-Id, X-Sofia-Ts, X-Sofia-Sig = HMAC(k, METODO\\nPERCORSO\\nts\\nsha256(corpo))
  GET  /v1/info               {"id","name","device"}
  GET  /v1/documents          {"documents":[{"id","name","created","size","origin","origin_name"}]}
  GET  /v1/documents/<id>     il file
  POST /v1/announce           {"from","text"}
  k = sha256("sofia-rete|" + codice senza spazi né trattini, minuscolo)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable

from .paths import DATA_DIR

HTTP_PORT = 8766
BEACON_PORT = 8767
KEY_ENV = "SOFIA_NETWORK_KEY"
SHARED_FILE = DATA_DIR / "condivisi.json"     # i documenti condivisi (propri e copiati dalle altre)
RECEIVED_DIR = DATA_DIR / "documenti_rete"    # le copie dei documenti delle altre sofIA
ID_FILE = DATA_DIR / "rete_id.txt"
MAX_DOC = 25 * 1024 * 1024
SKEW_S = 300
IS_WIN = sys.platform == "win32"


def normalize_code(code: str) -> str:
    return re.sub(r"[\s\-_]", "", code).lower()


def derive_key(code: str) -> bytes:
    return hashlib.sha256(("sofia-rete|" + normalize_code(code)).encode()).digest()


def new_code() -> str:
    """Un codice facile da ricopiare sugli altri dispositivi: tre gruppi di 4 caratteri, senza lettere ambigue."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))


def sign(key: bytes, text: str) -> str:
    return hmac.new(key, text.encode(), hashlib.sha256).hexdigest()


def request_sig(key: bytes, method: str, path: str, ts: str, body: bytes) -> str:
    return sign(key, f"{method}\n{path}\n{ts}\n{hashlib.sha256(body).hexdigest()}")


def device_id() -> str:
    try:
        return ID_FILE.read_text(encoding="utf-8").strip() or _new_id()
    except OSError:
        return _new_id()


def _new_id() -> str:
    i = uuid.uuid4().hex
    ID_FILE.parent.mkdir(parents=True, exist_ok=True)
    ID_FILE.write_text(i, encoding="utf-8")
    return i


def _safe(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name).strip(" .")
    return name[:120] or "documento"


def open_file(path: Path) -> None:
    """Apre un file con il programma predefinito del sistema."""
    if IS_WIN:
        os.startfile(str(path))  # noqa: S606
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)], start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# ------------------------------------------------------------------ documenti condivisi

class SharedDocs:
    """Elenco dei documenti condivisi: quelli creati qui e le copie di quelli delle altre sofIA."""

    def __init__(self, my_id: str, my_name: str):
        self.my_id = my_id
        self.my_name = my_name
        self._lock = threading.Lock()

    def _load(self) -> list[dict]:
        try:
            data = json.loads(SHARED_FILE.read_text(encoding="utf-8"))
            return [d for d in data if isinstance(d, dict) and d.get("id")]
        except (OSError, ValueError):
            return []

    def _save(self, docs: list[dict]) -> None:
        SHARED_FILE.parent.mkdir(parents=True, exist_ok=True)
        SHARED_FILE.write_text(json.dumps(docs, ensure_ascii=False, indent=1), encoding="utf-8")

    def all(self) -> list[dict]:
        """I documenti che esistono ancora, dal più recente."""
        with self._lock:
            docs = [d for d in self._load() if Path(d["path"]).is_file()]
        return sorted(docs, key=lambda d: d.get("created", 0), reverse=True)

    def get(self, doc_id: str) -> dict | None:
        return next((d for d in self.all() if d["id"] == doc_id), None)

    def add(self, path: Path, origin: str | None = None, origin_name: str | None = None,
            doc_id: str | None = None, created: int | None = None) -> dict:
        path = Path(path).resolve()
        with self._lock:
            docs = [d for d in self._load() if Path(d["path"]).resolve() != path and d["id"] != doc_id]
            doc = {
                "id": doc_id or uuid.uuid4().hex,
                "name": path.name,
                "path": str(path),
                "created": created or int(time.time() * 1000),
                "size": path.stat().st_size,
                "origin": origin or self.my_id,
                "origin_name": origin_name or self.my_name,
            }
            docs.append(doc)
            self._save(docs)
        return doc


# ------------------------------------------------------------------ la rete

class Network:
    def __init__(self, name: str, code: str, announce: Callable[[str], None], device: str = "pc", port: int = HTTP_PORT):
        self.key = derive_key(code)
        self.id = device_id()
        self.name = name
        self.device = device
        self.port = port
        self.announce = announce
        self.docs = SharedDocs(self.id, name)
        self._peers: dict[str, dict] = {}   # id -> {name, device, host, port, seen}
        self._lock = threading.Lock()
        self._wake_sync = threading.Event()

    # -------------------------------------------------------------- avvio

    def start(self) -> None:
        threading.Thread(target=self._serve, daemon=True, name="rete-http").start()
        threading.Thread(target=self._beacon_out, daemon=True, name="rete-annunci").start()
        threading.Thread(target=self._beacon_in, daemon=True, name="rete-ascolto").start()
        threading.Thread(target=self._sync_loop, daemon=True, name="rete-copie").start()
        print(f"[rete] «{self.name}» in rete (porta {self.port})")

    # -------------------------------------------------------------- annunci (UDP broadcast)

    def _beacon(self) -> bytes:
        ts = str(int(time.time()))
        sig = sign(self.key, f"beacon|{self.id}|{self.name}|{self.port}|{ts}")
        return json.dumps({"sofia": 1, "id": self.id, "name": self.name, "device": self.device,
                           "port": self.port, "ts": ts, "sig": sig}).encode()

    def _beacon_out(self) -> None:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        while True:
            try:
                s.sendto(self._beacon(), ("255.255.255.255", BEACON_PORT))
            except OSError as e:
                print(f"[rete] annuncio non inviato: {e}")
            time.sleep(20)

    def _beacon_in(self) -> None:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            try:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            except OSError:
                pass
        try:
            s.bind(("", BEACON_PORT))
        except OSError as e:
            print(f"[rete] non posso ascoltare gli annunci sulla porta {BEACON_PORT}: {e}")
            return
        while True:
            try:
                data, (host, _) = s.recvfrom(4096)
                self._on_beacon(data, host)
            except Exception as e:  # noqa: BLE001
                print(f"[rete] annuncio non valido: {e}")

    def _on_beacon(self, data: bytes, host: str) -> None:
        b = json.loads(data)
        if b.get("sofia") != 1 or b.get("id") == self.id:
            return
        expected = sign(self.key, f"beacon|{b['id']}|{b['name']}|{b['port']}|{b['ts']}")
        if not hmac.compare_digest(expected, str(b.get("sig", ""))) or abs(time.time() - int(b["ts"])) > SKEW_S:
            return  # un'altra casa, o un codice diverso
        with self._lock:
            new = b["id"] not in self._peers
            self._peers[b["id"]] = {"id": b["id"], "name": str(b["name"]), "device": str(b.get("device", "")),
                                    "host": host, "port": int(b["port"]), "seen": time.time()}
        if new:
            print(f"[rete] trovata «{b['name']}» ({host})")
            self._wake_sync.set()

    def peers(self) -> list[dict]:
        """Le sofIA sentite negli ultimi 90 secondi."""
        now = time.time()
        with self._lock:
            return [p for p in self._peers.values() if now - p["seen"] < 90]

    def find_peer(self, who: str) -> dict | None:
        w = who.lower().strip()
        peers = self.peers()
        return next((p for p in peers if p["name"].lower() == w), None) or \
            next((p for p in peers if w and (w in p["name"].lower() or w in p["device"].lower())), None)

    # -------------------------------------------------------------- richieste verso le altre

    def _call(self, peer: dict, method: str, path: str, body: bytes = b"", timeout: float = 15) -> bytes:
        ts = str(int(time.time()))
        req = urllib.request.Request(f"http://{peer['host']}:{peer['port']}{path}", data=body or None, method=method, headers={
            "X-Sofia-Id": self.id, "X-Sofia-Ts": ts,
            "X-Sofia-Sig": request_sig(self.key, method, path, ts, body),
            "Content-Type": "application/json",
        })
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read(MAX_DOC + 1)

    def send_message(self, peer: dict, text: str) -> None:
        self._call(peer, "POST", "/v1/announce", json.dumps({"from": self.name, "text": text}).encode())

    def remote_documents(self, peer: dict) -> list[dict]:
        return json.loads(self._call(peer, "GET", "/v1/documents")).get("documents", [])

    # -------------------------------------------------------------- copie automatiche

    def _sync_loop(self) -> None:
        while True:
            self._wake_sync.wait(timeout=120)
            self._wake_sync.clear()
            try:
                self.sync()
            except Exception as e:  # noqa: BLE001
                print(f"[rete] copie: {e}")

    def sync(self) -> int:
        """Copia qui i documenti delle altre sofIA che ancora non ci sono. Restituisce quanti ne ha copiati."""
        have = {d["id"] for d in self.docs.all()}
        copied = 0
        for peer in self.peers():
            try:
                docs = self.remote_documents(peer)
            except (OSError, ValueError, urllib.error.URLError) as e:
                print(f"[rete] «{peer['name']}» non risponde: {e}")
                continue
            for d in docs:
                if d.get("id") in have or d.get("origin") == self.id or int(d.get("size", 0)) > MAX_DOC:
                    continue
                try:
                    data = self._call(peer, "GET", f"/v1/documents/{d['id']}", timeout=60)
                except (OSError, urllib.error.URLError) as e:
                    print(f"[rete] {d.get('name')}: {e}")
                    continue
                folder = RECEIVED_DIR / _safe(d.get("origin_name") or peer["name"])
                folder.mkdir(parents=True, exist_ok=True)
                dest = folder / _safe(d.get("name") or "documento")
                if dest.exists():
                    dest = dest.with_name(f"{dest.stem}-{d['id'][:6]}{dest.suffix}")
                dest.write_bytes(data)
                self.docs.add(dest, d.get("origin"), d.get("origin_name"), d["id"], int(d.get("created", 0)) or None)
                have.add(d["id"])
                copied += 1
                print(f"[rete] copiato «{dest.name}» da «{peer['name']}»")
        return copied

    # -------------------------------------------------------------- server HTTP

    def _serve(self) -> None:
        net = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):  # niente log per ogni richiesta
                pass

            def _reply(self, code: int, body: bytes, ctype: str = "application/json"):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _authorized(self, body: bytes) -> bool:
                ts = self.headers.get("X-Sofia-Ts", "")
                sig = self.headers.get("X-Sofia-Sig", "")
                try:
                    fresh = abs(time.time() - int(ts)) <= SKEW_S
                except ValueError:
                    return False
                return fresh and hmac.compare_digest(request_sig(net.key, self.command, self.path, ts, body), sig)

            def _handle(self):
                length = min(int(self.headers.get("Content-Length") or 0), 1024 * 1024)
                body = self.rfile.read(length) if length else b""
                if not self._authorized(body):
                    return self._reply(403, b'{"error":"codice della casa diverso"}')
                if self.command == "GET" and self.path == "/v1/info":
                    return self._reply(200, json.dumps({"id": net.id, "name": net.name, "device": net.device}).encode())
                if self.command == "GET" and self.path == "/v1/documents":
                    docs = [{k: d[k] for k in ("id", "name", "created", "size", "origin", "origin_name")} for d in net.docs.all()]
                    return self._reply(200, json.dumps({"documents": docs}, ensure_ascii=False).encode())
                m = re.fullmatch(r"/v1/documents/([0-9a-f]{8,64})", self.path)
                if self.command == "GET" and m:
                    d = net.docs.get(m.group(1))
                    if not d:
                        return self._reply(404, b'{"error":"documento non trovato"}')
                    return self._reply(200, Path(d["path"]).read_bytes(), "application/octet-stream")
                if self.command == "POST" and self.path == "/v1/announce":
                    msg = json.loads(body or b"{}")
                    text = " ".join(str(msg.get("text", "")).split())[:500]
                    if text:
                        net.announce(f"Messaggio da {str(msg.get('from', 'un altro dispositivo'))[:40]}: {text}")
                    return self._reply(200, b'{"ok":true}')
                return self._reply(404, b'{"error":"non trovato"}')

            def do_GET(self):  # noqa: N802
                self._handle()

            def do_POST(self):  # noqa: N802
                self._handle()

        try:
            server = ThreadingHTTPServer(("0.0.0.0", self.port), Handler)  # noqa: S104 (rete di casa, richieste firmate)
        except OSError as e:
            print(f"[rete] porta {self.port} occupata: {e}")
            return
        server.daemon_threads = True
        server.serve_forever()


def from_config(cfg: dict, announce: Callable[[str], None]) -> Network | None:
    """La rete, se attiva in config.yaml (network.enabled) e con il codice della casa nel file .env."""
    c = cfg.get("network") or {}
    code = os.environ.get(KEY_ENV, "")
    if not c.get("enabled") or not code:
        return None
    name = str(c.get("device_name") or "").strip() or socket.gethostname()
    return Network(name, code, announce, "pc", int(c.get("port") or HTTP_PORT))

