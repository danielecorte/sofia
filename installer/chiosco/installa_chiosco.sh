#!/bin/sh
# Trasforma un PC con Debian 13 senza interfaccia grafica in un chiosco di sofIA: all'accensione entra da solo
# e mostra solo lei, a tutto schermo (cage, un compositore Wayland che esegue un'unica app).
# Installa l'edizione chiosco (pacchetto sofia-chiosco, release chiosco-v…), non quella per il PC.
#
# Da root (su - oppure sudo):
#   sh installa_chiosco.sh                    installa (o reinstalla) tutto
#   sh installa_chiosco.sh --deb FILE.deb     usa un pacchetto sofia-chiosco già scaricato
#   sh installa_chiosco.sh --aggiorna         aggiorna sofIA, yt-dlp, deno e spotifyd (lo fa da solo ogni notte)
#   sh installa_chiosco.sh --utente NOME      utente del chiosco (predefinito: sofia, creato se manca)
# Una copia resta in /usr/local/sbin/sofia-chiosco-aggiorna (la usa l'aggiornamento notturno).
#
# Cosa fa:
#   - installa cage, l'audio (PipeWire), mpv, i caratteri e l'ultima sofIA chiosco (il .deb dalle Release);
#   - yt-dlp e deno dalle loro release ufficiali (quelli di Debian invecchiano e YouTube cambia spesso);
#   - spotifyd: sofIA lo usa per comparire su Spotify come «sofIA (Anna)», uno per ogni persona che collega
#     il suo account (serve Premium; la prima volta ognuno sceglie il suo dal telefono);
#   - crea l'utente del chiosco, con accesso automatico sulla console 1, che avvia sofIA sotto cage;
#     se sofIA si chiude, riparte da sola;
#   - cancellazione dell'eco di PipeWire: dal microfono si toglie quello che esce dalle casse (musica e voce di
#     sofIA), così lei sente il suo nome anche con la musica alta, con un microfono USB qualsiasi;
#   - il PC non va mai in sospensione;
#   - un timer di systemd aggiorna tutto alle 4:30 e, se sofIA è cambiata, la riavvia.
# Al primo avvio compare la procedura guidata di sofIA: serve una tastiera per la chiave.
set -eu

REPO="danielecorte/sofia"
UTENTE="sofia"
DEB=""
AGGIORNA=0
# Non «sofia-chiosco»: è il nome dell'app (/usr/bin/sofia-chiosco).
SCRIPT_INSTALLATO=/usr/local/sbin/sofia-chiosco-aggiorna

while [ $# -gt 0 ]; do
  case "$1" in
    --aggiorna) AGGIORNA=1 ;;
    --deb) DEB="$2"; shift ;;
    --utente) UTENTE="$2"; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Opzione sconosciuta: $1 (vedi --help)"; exit 1 ;;
  esac
  shift
done

if [ "$(id -u)" -ne 0 ]; then
  echo "Va eseguito come root:  su -  e poi  sh $0 $*   (oppure con sudo)"
  exit 1
fi
if [ "$(dpkg --print-architecture)" != "amd64" ]; then
  echo "sofIA per Linux esiste solo per PC a 64 bit Intel/AMD (amd64)."
  exit 1
fi
. /etc/os-release
if [ "${ID:-}" != "debian" ] || [ "${VERSION_ID:-}" != "13" ]; then
  echo "Attenzione: lo script è pensato per Debian 13 (trovato ${PRETTY_NAME:-sconosciuto}). Continuo."
fi

log() { printf '\n==> %s\n' "$*"; }
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export DEBIAN_FRONTEND=noninteractive

# ------------------------------------------------------------------ programmi di supporto

installa_ytdlp() {
  # Il binario ufficiale si aggiorna da sé con -U; la prima volta va scaricato.
  if [ -x /usr/local/bin/yt-dlp ]; then
    /usr/local/bin/yt-dlp -U || echo "yt-dlp: aggiornamento non riuscito, tengo la versione attuale."
  else
    log "Scarico yt-dlp"
    curl -fL --retry 3 -o "$TMP/yt-dlp" "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    install -m 755 "$TMP/yt-dlp" /usr/local/bin/yt-dlp
  fi
}

installa_deno() {
  # yt-dlp usa un runtime JavaScript per leggere YouTube.
  if [ -x /usr/local/bin/deno ]; then
    /usr/local/bin/deno upgrade -q || echo "deno: aggiornamento non riuscito, tengo la versione attuale."
  else
    log "Scarico deno"
    curl -fL --retry 3 -o "$TMP/deno.zip" \
      "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip"
    unzip -o -q "$TMP/deno.zip" -d "$TMP"
    install -m 755 "$TMP/deno" /usr/local/bin/deno
  fi
}

installa_spotifyd() {
  # Il chiosco come dispositivo Spotify Connect. Si aggiorna solo se GitHub ha una versione nuova.
  nuova=$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/Spotifyd/spotifyd/releases/latest) || return 0
  nuova=${nuova##*/}
  if [ -x /usr/local/bin/spotifyd ] && [ "$(cat /usr/local/lib/spotifyd.versione 2>/dev/null)" = "$nuova" ]; then
    return 0
  fi
  log "Scarico spotifyd $nuova"
  base="https://github.com/Spotifyd/spotifyd/releases/download/$nuova/spotifyd-linux-x86_64-default"
  curl -fL --retry 3 -o "$TMP/spotifyd.tar.gz" "$base.tar.gz"
  curl -fL --retry 3 -o "$TMP/spotifyd.sha512" "$base.sha512"
  ( cd "$TMP" && echo "$(cut -d' ' -f1 spotifyd.sha512)  spotifyd.tar.gz" | sha512sum -c --quiet ) || {
    echo "spotifyd: il file scaricato non corrisponde alla firma, non lo installo."; return 0; }
  tar xzf "$TMP/spotifyd.tar.gz" -C "$TMP" spotifyd
  install -m 755 "$TMP/spotifyd" /usr/local/bin/spotifyd
  mkdir -p /usr/local/lib && echo "$nuova" > /usr/local/lib/spotifyd.versione
  RIAVVIA_SPOTIFYD=1
}

# ------------------------------------------------------------------ sofIA (edizione chiosco)

# Stampa "versione url" del .deb più recente dell'edizione chiosco (tag chiosco-v…, comprese le beta).
ultima_release() {
  curl -fsSL --retry 3 -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/releases?per_page=30" | python3 -c '
import json, sys
for rel in json.load(sys.stdin):
    if rel.get("draft") or not rel["tag_name"].startswith("chiosco-v"):
        continue
    for a in rel.get("assets", []):
        if a["name"].startswith("sofIA-chiosco-") and a["name"].endswith("-linux-amd64.deb"):
            print(rel["tag_name"][len("chiosco-v"):], a["browser_download_url"])
            sys.exit(0)
sys.exit(1)'
}

versione_installata() {
  dpkg-query -W -f '${Version}' sofia-chiosco 2>/dev/null || true
}

# Restituisce 0 se ha installato una versione nuova.
installa_sofia() {
  if [ -n "$DEB" ]; then
    log "Installo sofIA da $DEB"
    cp "$DEB" "$TMP/sofia.deb"
  else
    info=$(ultima_release) || { echo "Non trovo l'edizione chiosco di sofIA nelle Release di GitHub (tag chiosco-v…)."; return 1; }
    nuova=${info%% *}
    url=${info#* }
    # Le versioni dei .deb usano ~ per le beta (0.2.0~beta.5): confronta solo le cifre e il resto alla buona.
    attuale=$(versione_installata)
    if [ -n "$attuale" ] && [ "$(echo "$attuale" | tr '~' '-')" = "$nuova" ]; then
      echo "sofIA è già alla versione più recente ($nuova)."
      return 1
    fi
    log "Scarico sofIA $nuova"
    curl -fL --retry 3 -o "$TMP/sofia.deb" "$url"
  fi
  apt-get install -y "$TMP/sofia.deb"
  return 0
}

riavvia_chiosco() {
  # L'accesso automatico sulla console 1 riparte, e con lui sofIA.
  if systemctl is-active -q getty@tty1.service; then
    systemctl restart getty@tty1.service
  fi
}

# ------------------------------------------------------------------ aggiornamento notturno

RIAVVIA_SPOTIFYD=0
if [ "$AGGIORNA" -eq 1 ]; then
  installa_ytdlp
  installa_deno
  installa_spotifyd
  if installa_sofia || [ "$RIAVVIA_SPOTIFYD" -eq 1 ]; then
    log "sofIA (o spotifyd) aggiornata: la riavvio"
    riavvia_chiosco
  fi
  exit 0
fi

# ------------------------------------------------------------------ installazione

log "Installo i pacchetti di Debian"
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl unzip python3 \
  avahi-daemon libnss-mdns \
  cage \
  pipewire pipewire-pulse pipewire-alsa wireplumber alsa-utils pulseaudio-utils libspa-0.2-modules \
  mpv \
  fonts-noto-core fonts-noto-color-emoji \
  libgl1-mesa-dri mesa-vulkan-drivers \
  dbus-user-session \
  libpulse0 libdbus-1-3 libssl3t64 libasound2t64 libportaudio2

installa_ytdlp
installa_deno
installa_spotifyd
installa_sofia || true
if ! command -v sofia-chiosco >/dev/null; then
  echo "sofIA non risulta installata: controlla gli errori qui sopra."
  exit 1
fi

log "Preparo l'utente $UTENTE"
if ! id "$UTENTE" >/dev/null 2>&1; then
  adduser --disabled-password --comment "sofIA" "$UTENTE"
fi
# Schermo, scheda video, tocco, audio e webcam.
for g in video render input audio plugdev; do
  getent group "$g" >/dev/null && usermod -aG "$g" "$UTENTE"
done
CASA=$(getent passwd "$UTENTE" | cut -d: -f6)

# Al login sulla console 1 parte cage con sofIA; quando si chiude, la shell esce e getty la fa ripartire.
# Il blocco sta in un file a parte, riscritto a ogni esecuzione dello script: .bash_profile lo richiama soltanto.
AVVIO="$CASA/.sofia-chiosco.sh"
cat > "$AVVIO" <<'FINE'
# Avvio del chiosco di sofIA (scritto da installa_chiosco.sh: le modifiche si perdono alla prossima esecuzione).
if [ "$(tty)" = /dev/tty1 ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  mkdir -p "$HOME/.cache"
  # sofIA ascolta dal microfono senza eco (pipewire.conf.d/60-sofia-eco.conf), appena PipeWire è pronto.
  for i in 1 2 3 4 5 6 7 8 9 10; do pactl set-default-source sofia-microfono 2>/dev/null && break; sleep 1; done
  cage -d -s -- /usr/bin/sofia-chiosco >> "$HOME/.cache/sofia-chiosco.log" 2>&1
  sleep 3
  exit
fi
FINE
MARK="# --- chiosco sofIA ---"
PROFILE="$CASA/.bash_profile"
touch "$PROFILE"
if ! grep -q "$MARK" "$PROFILE"; then
  printf '%s\n. "$HOME/.sofia-chiosco.sh"\n' "$MARK" >> "$PROFILE"
fi
chown "$UTENTE:" "$PROFILE" "$AVVIO"

# Cancellazione dell'eco (PipeWire, algoritmo WebRTC). In «monitor.mode» il riferimento è tutto quello che va
# alle casse predefinite: la musica e la voce di sofIA si tolgono dal microfono senza instradare niente a mano.
# sofIA registra dalla sorgente «sofia-microfono» (la predefinita): il microfono ripulito.
# Il controllo automatico del guadagno resta spento: alzerebbe e abbasserebbe il volume sotto i piedi al VAD.
# Anche la riduzione del rumore: per lei la musica nella stanza è «rumore» e la toglierebbe, e sofIA non ballerebbe
# più (lo stereo lo sente solo dal microfono). Whisper capisce lo stesso.
mkdir -p "$CASA/.config/pipewire/pipewire.conf.d"
cat > "$CASA/.config/pipewire/pipewire.conf.d/60-sofia-eco.conf" <<FINE
context.modules = [
  { name = libpipewire-module-echo-cancel
    args = {
      library.name = aec/libspa-aec-webrtc
      monitor.mode = true
      aec.args = {
        webrtc.high_pass_filter = true
        webrtc.noise_suppression = false
        webrtc.gain_control = false
        webrtc.voice_detection = false
        webrtc.transient_suppression = false
      }
      capture.props = {
        node.name = "sofia-microfono-grezzo"
        node.passive = true
      }
      source.props = {
        node.name = "sofia-microfono"
        node.description = "Microfono di sofIA (senza eco)"
        priority.session = 3000
      }
    }
  }
]
FINE
# mkdir -p da root crea anche .config: deve restare dell'utente, o sofIA non può salvare i suoi dati (userData).
chown "$UTENTE:" "$CASA/.config"
chown -R "$UTENTE:" "$CASA/.config/pipewire"

# spotifyd lo avvia sofIA: un dispositivo «sofIA (nome)» per ogni persona che collega il suo Spotify.
# Un vecchio servizio fisso (prime versioni dello script) terrebbe occupato l'audio: via.
rm -f "$CASA/.config/systemd/user/spotifyd.service" "$CASA/.config/systemd/user/default.target.wants/spotifyd.service"

log "Accesso automatico sulla console 1"
mkdir -p /etc/systemd/system/getty@tty1.service.d
cat > /etc/systemd/system/getty@tty1.service.d/chiosco-sofia.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $UTENTE --noclear %I \$TERM
EOF

log "Niente sospensione"
systemctl mask -q sleep.target suspend.target hibernate.target hybrid-sleep.target
mkdir -p /etc/systemd/logind.conf.d
cat > /etc/systemd/logind.conf.d/chiosco-sofia.conf <<EOF
[Login]
HandleLidSwitch=ignore
IdleAction=ignore
EOF

log "Aggiornamento automatico alle 4:30"
# Le prime versioni si installavano come /usr/local/sbin/sofia-chiosco, lo stesso nome dell'app: via.
if grep -q "chiosco di sofIA" /usr/local/sbin/sofia-chiosco 2>/dev/null; then
  rm -f /usr/local/sbin/sofia-chiosco
fi
install -m 755 "$0" "$SCRIPT_INSTALLATO"
cat > /etc/systemd/system/sofia-chiosco-aggiorna.service <<EOF
[Unit]
Description=Aggiorna il chiosco di sofIA
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=$SCRIPT_INSTALLATO --aggiorna --utente $UTENTE
EOF
cat > /etc/systemd/system/sofia-chiosco-aggiorna.timer <<EOF
[Unit]
Description=Aggiorna il chiosco di sofIA ogni notte

[Timer]
OnCalendar=*-*-* 04:30
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable -q --now sofia-chiosco-aggiorna.timer

log "Fatto"
cat <<EOF
Riavvia il PC (reboot, da root): entrerà da solo come «$UTENTE» e aprirà sofIA a tutto schermo.
Al primo avvio compare la procedura guidata: collega una tastiera per inserire la chiave.
Spotify: ognuno dice a sofIA «collega il mio Spotify» (serve il Client ID in config.yaml, vedi il README),
poi dal suo telefono sceglie una volta il dispositivo «sofIA (il suo nome)».
  - registro di sofIA:      $CASA/.cache/sofia-chiosco.log
  - microfono senza eco:    sorgente «sofia-microfono» (pactl list short sources)
  - per riavviare sofIA:    systemctl restart getty@tty1   (da root)
  - per tornare al terminale: Ctrl+Alt+F2
  - per aggiornare adesso:  $SCRIPT_INSTALLATO --aggiorna   (da root)
EOF
