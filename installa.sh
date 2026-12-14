#!/usr/bin/env bash
# Installazione su Linux: apre l'installer grafico. Uso: ./installa.sh  (oppure ./installa.sh --impostazioni)
cd "$(dirname "$0")"

if ! command -v python3 >/dev/null; then
  echo "Serve Python 3.10 o più recente:  sudo apt install python3 python3-venv python3-tk"
  exit 1
fi
if ! python3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)"; then
  echo "Serve Python 3.10 o più recente (trovato $(python3 --version))."
  exit 1
fi
missing=""
python3 -c "import tkinter" 2>/dev/null || missing="$missing python3-tk"
python3 -c "import ensurepip, venv" 2>/dev/null || missing="$missing python3-venv"
if [ -n "$missing" ]; then
  echo "Mancano alcuni pacchetti di Python. Installali con:"
  echo "  sudo apt install$missing          # Debian/Ubuntu"
  echo "  sudo dnf install python3-tkinter  # Fedora"
  echo "  sudo pacman -S tk                 # Arch"
  exit 1
fi
exec python3 installer/installa_gui.py "$@"
