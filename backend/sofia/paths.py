"""Percorsi del programma e dei dati dell'utente (solo libreria standard).

Dai sorgenti tutto sta nella cartella del progetto (config.yaml, .env, backend/models,
frontend/models). Nell'app installata la cartella del programma è in sola lettura: Electron
passa SOFIA_DATA_DIR (la cartella dati dell'utente) e lì finiscono config, chiave e modelli.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

FROZEN = getattr(sys, "frozen", False)  # backend impacchettato con PyInstaller
BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BACKEND_DIR.parent
# File inclusi nel programma (config.example.yaml): nel pacchetto stanno accanto al codice.
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", PROJECT_DIR))

_data = os.environ.get("SOFIA_DATA_DIR")
INSTALLED = bool(_data)
DATA_DIR = Path(_data) if _data else PROJECT_DIR
MODELS_BASE = DATA_DIR if _data else BACKEND_DIR  # i percorsi "models/..." del config partono da qui
MODELS_DIR = MODELS_BASE / "models"
AVATAR_DIR = DATA_DIR / "avatar" if _data else PROJECT_DIR / "frontend" / "models"
CONFIG_FILE = DATA_DIR / "config.yaml"
ENV_FILE = DATA_DIR / ".env"
EXAMPLE_CONFIG = RESOURCE_DIR / "config.example.yaml"
