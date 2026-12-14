"""Caricamento della configurazione (config.yaml nella cartella del progetto)."""
from __future__ import annotations

import copy
import os
from pathlib import Path
from typing import Any

import yaml

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BACKEND_DIR.parent

DEFAULTS: dict[str, Any] = {
    "assistant": {
        "name": "Sofia",
        "gender": "female",  # female | male: concordanze nel prompt (la voce si imposta in tts)
        "user_name": "",
        "persona": "Sei una ragazza anime allegra e gentile che aiuta l'utente con il computer.",
        "follow_up_seconds": 6,
        "reset_after_minutes": 30,
        "max_history_turns": 30,
    },
    "wake_word": {
        "engine": "whisper",
        "words": ["aiko"],
        "threshold": 0.9,
        "whisper_model": "base",
        "openwakeword_model": "",
        "openwakeword_threshold": 0.5,
    },
    "audio": {
        "input_device": None,
        "vad_threshold": 0.5,
        "silence_ms": 900,
        "start_timeout_s": 7,
        "max_utterance_s": 30,
    },
    "stt": {"model": "base", "device": "auto", "compute_type": "int8", "language": "it"},
    "tts": {
        "engine": "piper",
        "voice": "models/piper/it_IT-paola-medium.onnx",
        "length_scale": 1.0,
        "kokoro_model": "models/kokoro/kokoro-v1.0.int8.onnx",
        "kokoro_voices": "models/kokoro/voices-v1.0.bin",
        "kokoro_voice": "if_sara",
        "kokoro_speed": 1.0,
        "kokoro_lang": "it",
        "kokoro_threads": 4,
    },
    "llm": {"model": "claude-opus-5-5", "effort": "low", "max_tokens": 32000, "web_search": True},
    "server": {"host": "127.0.0.1", "port": 8765},
    "tools": {
        "power": True,
        "system_info": True,
        "open_apps": True,
        "media": True,
        "timers": True,
        "email": False,
        "run_command": False,
        "workspace": True,
        "apps": {},
    },
    "email": {
        "imap_host": "imap.gmail.com",
        "imap_port": 993,
        "username": "",
        "password_env": "WAIFU_EMAIL_PASSWORD",
        "mailbox": "INBOX",
    },
}


def _merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict) and key != "apps":
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def resolve_path(p: str) -> Path:
    """I percorsi relativi nel config sono relativi alla cartella backend/."""
    path = Path(p).expanduser()
    return path if path.is_absolute() else BACKEND_DIR / path


def load_env_file() -> None:
    """Carica le variabili dal file .env del progetto (es. ANTHROPIC_API_KEY),
    senza sovrascrivere quelle già impostate nell'ambiente."""
    env_file = PROJECT_DIR / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def load_config() -> dict[str, Any]:
    cfg_file = PROJECT_DIR / "config.yaml"
    if not cfg_file.exists():
        cfg_file = PROJECT_DIR / "config.example.yaml"
        print(f"[config] config.yaml non trovato, uso {cfg_file.name}")
    with open(cfg_file, encoding="utf-8") as f:
        user = yaml.safe_load(f) or {}
    return _merge(DEFAULTS, user)
