"""Scarica le voci: Kokoro (~120 MB, tutte le voci) e Piper italiana (~60 MB). I modelli Whisper
vengono scaricati dalla procedura guidata o automaticamente al primo avvio.

Uso:  python scripts/download_models.py [--gender female|male] [--no-kokoro]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from waifu import profile  # noqa: E402  (solo libreria standard)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gender", choices=sorted(profile.VOICES), default="female", help="voce Piper femminile o maschile")
    ap.add_argument("--no-kokoro", action="store_true", help="non scaricare Kokoro (usa solo Piper)")
    args = ap.parse_args()
    profile.download_voices(args.gender, lambda t: print(" ", t, flush=True), kokoro=not args.no_kokoro)
    print("Fatto!")


if __name__ == "__main__":
    main()
