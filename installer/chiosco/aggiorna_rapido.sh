#!/bin/sh
# Prova veloce sul chiosco: manda al NUC solo quello che è cambiato, senza passare dalle Release.
# Si lancia da questo PC (dalla cartella del progetto):
#   sh installer/chiosco/aggiorna_rapido.sh             manda frontend e/o backend, se sono cambiati
#   sh installer/chiosco/aggiorna_rapido.sh --frontend  solo il frontend (app.asar)
#   sh installer/chiosco/aggiorna_rapido.sh --backend   solo il backend (ricompilato qui con PyInstaller)
#   ... --forza                                         rimanda anche se sembra uguale
# Variabili: NUC (default root@192.168.17.76), CHIAVE (default ~/.ssh/sofia_nuc).
#
# Come funziona:
#   - frontend: l'app.asar del NUC (copia in cache) viene estratta, ci si copiano sopra i sorgenti di
#     frontend/ e si reimpacchetta; rsync manda solo i pezzi cambiati (di solito pochi kB);
#   - backend: PyInstaller in un ambiente Python in cache (la prima volta ci vuole qualche minuto e il
#     backend viaggia quasi tutto, poi solo i file cambiati). È lo stesso Debian del NUC, ma con il Python
#     di questo PC: la Release resta quella di riferimento;
#   - sul NUC resta un'impronta di cosa è stato mandato (resources/.rapido); poi sofIA si riavvia.
# Il pacchetto installato resta lo stesso: alla prossima Release l'aggiornamento notturno sovrascrive tutto.
set -eu

NUC=${NUC:-root@192.168.17.76}
CHIAVE=${CHIAVE:-$HOME/.ssh/sofia_nuc}
RADICE=$(cd "$(dirname "$0")/../.." && pwd)
CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/sofia-chiosco-rapido
RISORSE=/opt/sofIA-chiosco/resources
FRONTEND=0; BACKEND=0; FORZA=0
for a in "$@"; do
  case "$a" in
    --frontend) FRONTEND=1 ;;
    --backend) BACKEND=1 ;;
    --forza) FORZA=1 ;;
    *) echo "Opzione sconosciuta: $a" >&2; exit 2 ;;
  esac
done
[ $FRONTEND -eq 0 ] && [ $BACKEND -eq 0 ] && { FRONTEND=auto; BACKEND=auto; }

SSH="ssh -i $CHIAVE -o BatchMode=yes -o ConnectTimeout=10"
log() { printf '==> %s\n' "$*"; }
nuc() { $SSH "$NUC" "$@"; }
mkdir -p "$CACHE"

# Impronta dei sorgenti (anche le modifiche non salvate in git).
impronta() {
  (cd "$RADICE" && git ls-files -co --exclude-standard -z -- "$@" | xargs -0 sha256sum 2>/dev/null | sha256sum | cut -c1-16)
}
IMP_FE=$(impronta frontend/main.js frontend/updates.js frontend/telefono.js 'frontend/preload*.js' frontend/renderer frontend/assets)
IMP_BE=$(impronta backend/sofia backend/sofia-backend.spec backend/requirements.txt 'backend/*.py' config.example.yaml)

nuc 'command -v rsync >/dev/null || (export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq rsync >/dev/null 2>&1)'
SUL_NUC=$(nuc "cat $RISORSE/.rapido 2>/dev/null || true")
VERSIONE=$(nuc "dpkg-query -W -f '\${Version}' sofia-chiosco")
# L'impronta vale solo per il pacchetto su cui è stata fatta: una Release nuova sovrascrive tutto.
[ "$(printf '%s\n' "$SUL_NUC" | sed -n 's/^v=//p')" = "$VERSIONE" ] || SUL_NUC=
# Senza impronta il NUC ha la Release installata: è cambiato quello che differisce dal suo tag.
cambiato() {  # $1 = fe|be, $2 = impronta locale, $3.. = percorsi
  parte=$1; imp=$2; shift 2
  vecchia=$(printf '%s\n' "$SUL_NUC" | sed -n "s/^$parte=//p")
  if [ -n "$vecchia" ]; then [ "$vecchia" != "$imp" ]; return; fi
  ! (cd "$RADICE" && git diff --quiet "chiosco-v$VERSIONE" -- "$@" && [ -z "$(git status --porcelain -- "$@")" ])
}
if [ "$FRONTEND" = auto ]; then
  if [ $FORZA -eq 1 ] || cambiato fe "$IMP_FE" frontend; then FRONTEND=1; else FRONTEND=0; fi
fi
if [ "$BACKEND" = auto ]; then
  if [ $FORZA -eq 1 ] || cambiato be "$IMP_BE" backend config.example.yaml; then BACKEND=1; else BACKEND=0; fi
fi
if [ $FRONTEND -eq 0 ] && [ $BACKEND -eq 0 ]; then
  log "Sul NUC c'è già tutto (sofia-chiosco $VERSIONE). --forza per rimandare comunque."
  exit 0
fi

# ------------------------------------------------------------------ frontend
if [ $FRONTEND -eq 1 ]; then
  log "Frontend: reimpacchetto app.asar"
  ASAR="$RADICE/frontend/node_modules/.bin/asar"
  rsync -a -e "$SSH" "$NUC:$RISORSE/app.asar" "$CACHE/app.asar.nuc"
  rm -rf "$CACHE/app"
  "$ASAR" extract "$CACHE/app.asar.nuc" "$CACHE/app"
  cd "$RADICE/frontend"
  for f in main.js updates.js telefono.js preload*.js; do cp "$f" "$CACHE/app/$f"; done
  rm -rf "$CACHE/app/renderer" "$CACHE/app/assets"
  cp -r renderer assets "$CACHE/app/"
  # Le dipendenze e il package.json (nome, edizione, versione) restano quelli del pacchetto installato.
  "$ASAR" pack "$CACHE/app" "$CACHE/app.asar"
  log "Frontend: mando i pezzi cambiati"
  rsync -a --no-whole-file --stats -e "$SSH" "$CACHE/app.asar" "$NUC:$RISORSE/app.asar" | grep -E 'Total bytes sent'
fi

# ------------------------------------------------------------------ backend
if [ $BACKEND -eq 1 ]; then
  VENV="$CACHE/venv"
  if [ ! -x "$VENV/bin/python" ] || ! cmp -s "$RADICE/backend/requirements.txt" "$CACHE/requirements.txt"; then
    log "Backend: preparo l'ambiente Python (la prima volta ci vuole un po')"
    python3 -m venv "$VENV"
    "$VENV/bin/python" -m pip install -q --upgrade pip
    "$VENV/bin/python" -m pip install -q -r "$RADICE/backend/requirements.txt" pyinstaller
    cp "$RADICE/backend/requirements.txt" "$CACHE/requirements.txt"
  fi
  log "Backend: PyInstaller"
  cd "$RADICE/backend"
  "$VENV/bin/python" -m PyInstaller --noconfirm --log-level WARN \
    --distpath "$CACHE/dist" --workpath "$CACHE/build" sofia-backend.spec
  SOFIA_DATA_DIR="$CACHE/selftest" "$CACHE/dist/sofia-backend/sofia-backend" selftest >/dev/null
  log "Backend: mando i file cambiati"
  rsync -a --delete --checksum --stats -e "$SSH" "$CACHE/dist/sofia-backend/" "$NUC:$RISORSE/backend/" \
    | grep -E 'Number of regular files transferred|Total bytes sent'
fi

# ------------------------------------------------------------------ riavvio
NUOVO_FE=$(printf '%s\n' "$SUL_NUC" | sed -n 's/^fe=//p'); NUOVO_BE=$(printf '%s\n' "$SUL_NUC" | sed -n 's/^be=//p')
[ $FRONTEND -eq 1 ] && NUOVO_FE=$IMP_FE
[ $BACKEND -eq 1 ] && NUOVO_BE=$IMP_BE
nuc "printf 'v=%s\nfe=%s\nbe=%s\n' '$VERSIONE' '$NUOVO_FE' '$NUOVO_BE' > $RISORSE/.rapido; systemctl restart getty@tty1.service"
log "Fatto: sofIA si riavvia sul NUC ($(git -C "$RADICE" log -1 --format=%h)$(git -C "$RADICE" diff --quiet || echo ' + modifiche non salvate'))"
