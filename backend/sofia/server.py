"""Server WebSocket locale tra backend e avatar (Electron)."""
from __future__ import annotations

import asyncio
import json
from typing import Callable

from websockets.asyncio.server import ServerConnection, serve


class Bridge:
    def __init__(self, host: str, port: int):
        self.host = host
        self.port = port
        self.clients: set[ServerConnection] = set()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.on_message: Callable[[dict], None] = lambda msg: None
        self._last_state: dict | None = None
        self._last_music: dict | None = None
        self._last_loading: dict | None = None

    def send(self, msg: dict):
        """Thread-safe: può essere chiamato da qualsiasi thread."""
        if msg.get("type") == "state":
            self._last_state = msg
        elif msg.get("type") == "music":
            self._last_music = msg
        elif msg.get("type") == "loading":
            self._last_loading = msg
        if self.loop is None:
            return
        data = json.dumps(msg)
        self.loop.call_soon_threadsafe(lambda: [asyncio.ensure_future(self._send(c, data)) for c in list(self.clients)])

    async def _send(self, client: ServerConnection, data: str):
        try:
            await client.send(data)
        except Exception:  # noqa: BLE001
            self.clients.discard(client)

    async def _handler(self, ws: ServerConnection):
        self.clients.add(ws)
        print("[server] avatar collegato")
        if self._last_loading:  # la barra di caricamento del chiosco riparte da dove è il backend
            await ws.send(json.dumps(self._last_loading))
        if self._last_state:
            await ws.send(json.dumps(self._last_state))
        if self._last_music:
            await ws.send(json.dumps(self._last_music))
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if isinstance(msg, dict):
                    self.on_message(msg)
        finally:
            self.clients.discard(ws)
            print("[server] avatar scollegato")

    @property
    def state(self) -> str:
        return (self._last_state or {}).get("state", "idle")

    async def serve_forever(self):
        self.loop = asyncio.get_running_loop()
        async with serve(self._handler, self.host, self.port, max_size=2**24):
            print(f"[server] in ascolto su ws://{self.host}:{self.port}")
            await asyncio.Future()
