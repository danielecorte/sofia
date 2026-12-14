#!/usr/bin/env bash
# Avvia avatar + backend (il backend parte in automatico da Electron).
# Usa direttamente il binario di Electron: funziona anche all'avvio del sistema, quando
# node/npx (per esempio installati con nvm) non sono nel PATH della sessione grafica.
cd "$(dirname "$0")/frontend" || exit 1
ELECTRON=node_modules/electron/dist/electron
if [ -x "$ELECTRON" ]; then
  exec "$ELECTRON" . "$@"
fi
exec npx electron . "$@"
