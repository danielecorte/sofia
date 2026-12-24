"""Caricamento della configurazione (config.yaml nella cartella del progetto)."""
from __future__ import annotations

import copy
import os
import shutil
from pathlib import Path
from typing import Any

import yaml

from .paths import (  # noqa: F401 (riesportati per gli altri moduli)
    BACKEND_DIR, CONFIG_FILE, DATA_DIR, ENV_FILE, EXAMPLE_CONFIG, INSTALLED, MODELS_BASE, MODELS_DIR, PROJECT_DIR,
)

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
    "personality": {
        "enabled": True,           # umore che cambia nel tempo (energia, buonumore, affetto)
        "proactive": True,         # saluta per prima chi torna dopo un po'
        "greet_after_hours": 3,    # dopo quante ore di assenza saluta
        "quiet_hours": [23, 7],    # di notte non prende l'iniziativa
        "bored_after_minutes": 20,  # sente parlare in casa ma nessuno la chiama: si siede per terra annoiata (0 = mai)
    },
    "family": {
        "enabled": True,           # riconosce le persone di casa (dati solo su questo PC)
        "voice": True,             # dalla voce
        "voice_threshold": 0.5,    # somiglianza minima 0-1 per riconoscere una voce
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
    "llm": {
        "provider": "claude",  # claude | openai | local
        "model": "claude-opus-5-5",
        "effort": "low",
        "max_tokens": 32000,
        "web_search": True,
        "web_search_engine": "duckduckgo",  # con OpenAI e modelli locali: duckduckgo | searxng
        "searxng_url": "",
        "openai_model": "",
        "local_url": "http://localhost:11434/v1",
        "local_model": "",
    },
    "server": {"host": "127.0.0.1", "port": 8765},
    # Chiosco: un dispositivo dedicato a sofIA (es. un mini PC con schermo touch e nessun desktop). Lo attiva
    # Electron avviato con --kiosk (variabile SOFIA_KIOSK=1). Niente browser né altre app: calendario e pagine
    # web si aprono in un pannello accanto a lei, la musica la suona lei (mpv + yt-dlp).
    "kiosk": {
        "enabled": False,
        "dashboard": "",           # pagina da aprire con «mostrami la casa» (es. la dashboard di Home Assistant)
    },
    "spotify": {
        "client_id": "",           # app su developer.spotify.com (Premium); «collega Spotify» fa l'accesso
        "device": "",              # dispositivo Spotify Connect su cui suonare (sul chiosco: «sofIA»)
        "default_account": "",     # di chi è l'account da usare se non riconosce chi parla (o chi parla non ne ha uno)
        "redirect_port": 8768,     # ritorno dell'accesso: http://127.0.0.1:8768/callback
    },
    "tools": {
        "power": True,
        "system_info": True,
        "open_apps": True,
        "media": True,
        "music": True,             # «metti …»: Spotify (se collegato) o YouTube con mpv + yt-dlp (se installati)
        "timers": True,
        "email": False,
        "run_command": False,
        "workspace": True,
        "home_assistant": False,
        "weather": True,           # meteo di casa (Open-Meteo, senza chiave): luogo in «meteo»
        "apps": {},
    },
    "meteo": {
        "luogo": "Santa Giustina (BL)",
        "lat": 46.0811,
        "lon": 12.0386,
    },
    "email": {
        "imap_host": "imap.gmail.com",
        "imap_port": 993,
        "username": "",
        "password_env": "SOFIA_EMAIL_PASSWORD",
        "mailbox": "INBOX",
    },
    "network": {
        "enabled": False,
        "device_name": "",
        "port": 8766,
    },
    "home_assistant": {
        "url": "",
        "token_env": "HOME_ASSISTANT_TOKEN",
        "verify_ssl": True,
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
    """I percorsi relativi nel config ("models/...") partono da backend/ (o dalla cartella dati)."""
    path = Path(p).expanduser()
    return path if path.is_absolute() else MODELS_BASE / path


def load_env_file() -> None:
    """Carica le variabili dal file .env del progetto (es. ANTHROPIC_API_KEY, OPENAI_API_KEY),
    senza sovrascrivere quelle già impostate nell'ambiente."""
    env_file = ENV_FILE
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def load_config() -> dict[str, Any]:
    cfg_file = CONFIG_FILE
    if not cfg_file.exists() and INSTALLED:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(EXAMPLE_CONFIG, cfg_file)
    if not cfg_file.exists():
        cfg_file = EXAMPLE_CONFIG
        print(f"[config] config.yaml non trovato, uso {cfg_file.name}")
    with open(cfg_file, encoding="utf-8") as f:
        user = yaml.safe_load(f) or {}
    cfg = _merge(DEFAULTS, user)
    if os.environ.get("SOFIA_KIOSK") == "1":
        cfg["kiosk"]["enabled"] = True
    return cfg
