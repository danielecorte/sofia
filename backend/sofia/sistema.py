"""Aggiornamenti di sistema (Debian) del chiosco.

Li cerca, li scarica e li installa un servizio di root installato da installer/chiosco/installa_chiosco.sh:
sofIA non è root. Lei legge lo stato da /var/lib/sofia-chiosco/sistema.json e chiede di installare (o di
riavviare il computer) lasciando un file vuoto in /var/lib/sofia-chiosco/richieste/. Fuori dal chiosco la
cartella non c'è e tutto questo resta spento.
"""
from __future__ import annotations

import json
from pathlib import Path

DIR = Path("/var/lib/sofia-chiosco")
STATO = DIR / "sistema.json"
RICHIESTE = DIR / "richieste"


def available() -> bool:
    return RICHIESTE.is_dir()


def read() -> dict:
    try:
        data = json.loads(STATO.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def mtime() -> float:
    try:
        return STATO.stat().st_mtime
    except OSError:
        return 0.0


def request(what: str) -> bool:
    """what: installa, controlla, riavvia o spegni."""
    try:
        (RICHIESTE / what).touch()
        return True
    except OSError:
        return False


def describe(s: dict) -> str:
    """Lo stato in parole, per il modello."""
    stato = s.get("stato") or "nessuno"
    n = int(s.get("pacchetti") or 0)
    nomi = ", ".join((s.get("nomi") or [])[:12])
    riavvio = " Per completare gli aggiornamenti già installati serve riavviare il computer." if s.get("riavvio") else ""
    if stato in ("scarico", "installo"):
        return f"Sto installando gli aggiornamenti di sistema: {int(s.get('progresso') or 0)}%."
    if stato == "errore":
        return f"L'ultima installazione degli aggiornamenti non è riuscita; ne restano {n}.{riavvio}"
    if n:
        return (f"Ci sono {n} aggiornamenti di sistema già scaricati, pronti da installare ({nomi}"
                f"{', …' if n > 12 else ''}). Installarli richiede qualche minuto.{riavvio}")
    return "Il sistema è aggiornato: nessun aggiornamento in attesa." + riavvio
