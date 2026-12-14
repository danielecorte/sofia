"""Avvio del backend: python -m waifu"""
from __future__ import annotations

import asyncio
import sys
import threading

from .config import load_config, load_env_file
from .server import Bridge


def main():
    load_env_file()
    cfg = load_config()
    bridge = Bridge(cfg["server"]["host"], int(cfg["server"]["port"]))

    def start_assistant():
        from .assistant import Assistant

        try:
            assistant = Assistant(cfg, bridge.send)
        except Exception as e:  # noqa: BLE001
            print(f"[errore] impossibile avviare l'assistente: {e}", file=sys.stderr)
            bridge.send({"type": "error", "message": str(e)})
            return
        bridge.on_message = assistant.handle_message
        assistant.run()

    threading.Thread(target=start_assistant, daemon=True, name="assistente").start()
    try:
        asyncio.run(bridge.serve_forever())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
