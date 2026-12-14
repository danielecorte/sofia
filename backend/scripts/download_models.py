"""Scarica le voci: Kokoro (if_sara, ~120 MB) e Piper italiana (~60 MB). I modelli Whisper
(wake word e trascrizione) vengono scaricati automaticamente al primo avvio.

Uso:  python scripts/download_models.py [--voice it_IT-paola-medium] [--no-kokoro]
"""
from __future__ import annotations

import argparse
import urllib.request
from pathlib import Path

MODELS = Path(__file__).resolve().parent.parent / "models"
PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/it/it_IT"
KOKORO_BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"


def download(url: str, dest: Path):
    if dest.exists():
        print(f"  già presente: {dest.name}")
        return
    print(f"  scarico {url}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length", 0))
        done = 0
        while chunk := r.read(1 << 16):
            f.write(chunk)
            done += len(chunk)
            if total:
                print(f"\r  {done * 100 // total}%", end="", flush=True)
    print()
    tmp.rename(dest)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default="it_IT-paola-medium", help="es. it_IT-paola-medium, it_IT-riccardo-x_low")
    ap.add_argument("--no-kokoro", action="store_true", help="non scaricare Kokoro (usa solo Piper)")
    args = ap.parse_args()
    MODELS.mkdir(exist_ok=True)

    print(f"Voce Piper ({args.voice}):")
    lang, speaker, quality = args.voice.split("-", 2)
    piper_dir = MODELS / "piper"
    piper_dir.mkdir(exist_ok=True)
    for ext in (".onnx", ".onnx.json"):
        download(f"{PIPER_BASE}/{speaker}/{quality}/{args.voice}{ext}?download=true", piper_dir / f"{args.voice}{ext}")

    if not args.no_kokoro:
        print("\nVoce Kokoro:")
        kokoro_dir = MODELS / "kokoro"
        kokoro_dir.mkdir(exist_ok=True)
        for name in ("kokoro-v1.0.int8.onnx", "voices-v1.0.bin"):
            download(f"{KOKORO_BASE}/{name}", kokoro_dir / name)

    print("\nFatto! Whisper verrà scaricato al primo avvio.")


if __name__ == "__main__":
    main()
