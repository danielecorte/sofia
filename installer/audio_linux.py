"""Controllo e riparazione dell'audio su Linux (solo libreria standard).

Problema tipico dopo un aggiornamento (es. Debian 12 -> 13): restano attivi sia PulseAudio sia
PipeWire + WirePlumber, ma manca pipewire-pulse. I due server si contendono la scheda audio e il
microfono smette di dare suono (spesso quando un programma lo chiude e lo riapre).

Riparazione consigliata (quella documentata da Debian): passare tutto a PipeWire.
  1. installare pipewire-pulse (serve la password: pkexec)
  2. systemctl --user: disattivare e mascherare PulseAudio, attivare pipewire-pulse
Se la password viene negata o non c'è apt: si tiene PulseAudio e si ferma WirePlumber
(reversibile con: systemctl --user unmask wireplumber.service && systemctl --user start wireplumber).
"""
from __future__ import annotations

import os
import shutil
import subprocess
import time
from dataclasses import dataclass
from typing import Callable

Log = Callable[[str], None]


def _run(cmd: list[str], timeout: float = 30) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def _running(name: str) -> bool:
    try:
        return _run(["pgrep", "-x", "-u", str(_uid()), name], timeout=5).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _uid() -> int:
    return os.getuid()


def _server_name() -> str:
    """Chi risponde ai programmi PulseAudio (l'output di pactl è tradotto: cerco solo i nomi)."""
    if not shutil.which("pactl"):
        return ""
    try:
        out = _run(["pactl", "info"], timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
    return "PipeWire" if "PipeWire" in out else "PulseAudio" if out else ""


@dataclass
class AudioStatus:
    ok: bool
    message: str
    conflict: bool = False


def diagnose() -> AudioStatus:
    pulse = _running("pulseaudio")
    pipewire = _running("pipewire")
    wireplumber = _running("wireplumber") or _running("pipewire-media-session")
    pw_pulse = _running("pipewire-pulse")
    if pulse and pipewire and wireplumber and not pw_pulse:
        return AudioStatus(False, "PulseAudio e PipeWire sono attivi insieme: si contendono il microfono.", True)
    if pw_pulse:
        return AudioStatus(True, "PipeWire")
    if pulse:
        return AudioStatus(True, "PulseAudio")
    if pipewire:
        return AudioStatus(True, "PipeWire (senza pipewire-pulse)")
    return AudioStatus(True, "nessun server audio rilevato (uso ALSA)")


def _systemctl(log: Log, *args: str) -> bool:
    cmd = ["systemctl", "--user", *args]
    log("$ " + " ".join(cmd))
    try:
        r = _run(cmd)
    except (OSError, subprocess.SubprocessError) as e:
        log(f"  {e}")
        return False
    if r.returncode != 0 and r.stderr.strip():
        log("  " + r.stderr.strip().splitlines()[-1])
    return r.returncode == 0


def _install_pipewire_pulse(log: Log) -> bool:
    if not (shutil.which("apt-get") and shutil.which("pkexec")):
        log("apt-get o pkexec non disponibili: non posso installare pipewire-pulse.")
        return False
    if shutil.which("pipewire-pulse"):
        log("pipewire-pulse è già installato.")
        return True
    log("$ pkexec apt-get install -y pipewire-pulse   (si apre la richiesta della password)")
    try:
        # pkexec azzera l'ambiente: la variabile per apt passa tramite env.
        r = subprocess.run(["pkexec", "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y",
                            "pipewire-pulse"], capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.SubprocessError) as e:
        log(f"  {e}")
        return False
    for line in (r.stdout + r.stderr).strip().splitlines()[-4:]:
        log("  " + line)
    if r.returncode in (126, 127):
        log("Password non inserita o autorizzazione negata.")
    return r.returncode == 0 and bool(shutil.which("pipewire-pulse"))


def _switch_to_pipewire(log: Log) -> bool:
    _systemctl(log, "disable", "--now", "pulseaudio.socket", "pulseaudio.service")
    _systemctl(log, "mask", "pulseaudio.socket", "pulseaudio.service")
    ok = _systemctl(log, "enable", "--now", "pipewire.socket", "pipewire-pulse.socket")
    _systemctl(log, "enable", "wireplumber.service")
    _systemctl(log, "restart", "pipewire.service", "wireplumber.service")
    _systemctl(log, "start", "pipewire-pulse.service")
    return ok


def _keep_pulseaudio(log: Log) -> bool:
    _systemctl(log, "disable", "--now", "wireplumber.service")
    ok = _systemctl(log, "mask", "wireplumber.service")
    _systemctl(log, "restart", "pulseaudio.service")
    return ok


def fix(log: Log) -> AudioStatus:
    """Risolve il conflitto. Va chiamata solo se diagnose().conflict."""
    if _install_pipewire_pulse(log):
        log("Passo a PipeWire (PulseAudio resta installato ma spento).")
        _switch_to_pipewire(log)
    else:
        log("Tengo PulseAudio e spengo WirePlumber (reversibile: systemctl --user unmask wireplumber.service).")
        _keep_pulseaudio(log)
    time.sleep(2)
    status = diagnose()
    server = _server_name()
    if status.ok:
        status.message = "Audio sistemato" + (f": {server}" if server else "") + "."
    return status
