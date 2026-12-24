#!/bin/sh
# Trasforma un PC con Debian 13 senza interfaccia grafica in un chiosco di sofIA: all'accensione entra da solo
# e mostra solo lei, a tutto schermo (cage, un compositore Wayland che esegue un'unica app).
# Installa l'edizione chiosco (pacchetto sofia-chiosco, release chiosco-v…), non quella per il PC.
#
# Da root (su - oppure sudo):
#   sh installa_chiosco.sh                    installa (o reinstalla) tutto
#   sh installa_chiosco.sh --deb FILE.deb     usa un pacchetto sofia-chiosco già scaricato
#   sh installa_chiosco.sh --aggiorna         aggiorna sofIA, yt-dlp, deno e Soloist (lo fa da solo ogni notte)
#   sh installa_chiosco.sh --utente NOME      utente del chiosco (predefinito: sofia, creato se manca)
#   sh installa_chiosco.sh --servizi          solo il servizio degli aggiornamenti di Debian (vedi sotto)
# Una copia resta in /usr/local/sbin/sofia-chiosco-aggiorna (la usa l'aggiornamento notturno).
#
# Cosa fa:
#   - installa cage, l'audio (PipeWire), mpv, i caratteri e l'ultima sofIA chiosco (il .deb dalle Release);
#   - yt-dlp e deno dalle loro release ufficiali (quelli di Debian invecchiano e YouTube cambia spesso);
#   - Spotify Soloist: sofIA lo usa per comparire su Spotify come «sofIA (Anna)», uno per ogni persona che collega
#     il suo account (serve Premium; la prima volta ognuno sceglie il suo dal telefono);
#   - crea l'utente del chiosco, con accesso automatico sulla console 1, che avvia sofIA sotto cage;
#     se sofIA si chiude, riparte da sola;
#   - cancellazione dell'eco di PipeWire: dal microfono si toglie quello che esce dalle casse (musica e voce di
#     sofIA), così lei sente il suo nome anche con la musica alta, con un microfono USB qualsiasi;
#   - il PC non va mai in sospensione;
#   - avvio pulito: niente scritte di Debian, solo il logo di sofIA e una barra di caricamento (Plymouth) che
#     continua nell'app, dove lei dorme e si sveglia quando è pronta (per il menu di GRUB: tieni premuto Shift);
#   - un timer di systemd aggiorna tutto alle 4:30 e, se sofIA è cambiata, la riavvia;
#   - aggiornamenti di Debian: un servizio li cerca e li scarica (10 minuti dopo l'accensione e poi ogni 6 ore),
#     ma non li installa da solo: sofIA lo dice e li installa quando glielo chiedi (lei non è root: lascia una
#     richiesta in /var/lib/sofia-chiosco/richieste e il servizio la esegue). Lo stato è in sistema.json, lì accanto.
# Al primo avvio compare la procedura guidata di sofIA: serve una tastiera per la chiave.
set -eu

REPO="danielecorte/sofia"
UTENTE="sofia"
DEB=""
AGGIORNA=0
SERVIZI=0
# Non «sofia-chiosco»: è il nome dell'app (/usr/bin/sofia-chiosco).
SCRIPT_INSTALLATO=/usr/local/sbin/sofia-chiosco-aggiorna

while [ $# -gt 0 ]; do
  case "$1" in
    --aggiorna) AGGIORNA=1 ;;
    --servizi) SERVIZI=1 ;;
    --deb) DEB="$2"; shift ;;
    --utente) UTENTE="$2"; shift ;;
    -h|--help) sed -n '2,28p' "$0"; exit 0 ;;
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

installa_soloist() {
  # Spotify Soloist, il riproduttore ufficiale: il chiosco come dispositivo Spotify Connect. Ogni versione scade dopo
  # 90 giorni: si riscarica dal sito di Spotify quando quella installata ha più di due settimane.
  if [ -x /usr/local/bin/soloist ] && [ -z "$(find /usr/local/bin/soloist -mtime +14)" ]; then return 0; fi
  log "Scarico Spotify Soloist"
  mkdir -p "$TMP/soloist"
  curl -fL --retry 3 -o "$TMP/soloist.tar.gz" https://soloist-builds.spotifycdn.com/soloist_release_x86_64.tar.gz &&
    tar xzf "$TMP/soloist.tar.gz" -C "$TMP/soloist" --no-same-owner soloist &&
    "$TMP/soloist/soloist" --version || { echo "soloist: aggiornamento non riuscito, tengo la versione attuale."; return 0; }
  install -m 755 "$TMP/soloist/soloist" /usr/local/bin/soloist
  rm -f /usr/local/bin/spotifyd /usr/local/lib/spotifyd.versione   # usato fino alla 0.1.17
  # Quelli accesi hanno ancora la versione vecchia: sofIA li fa ripartire da sola entro mezzo minuto.
  pkill -u "$UTENTE" -x soloist || true
}

# La chiave di Soloist è personale: ognuno la crea su developer.spotify.com/dashboard/soloist e la salva così.
comando_chiave_soloist() {
  cat > /usr/local/bin/sofia-soloist-chiave <<FINE
#!/bin/bash
# Salva la chiave di Spotify Soloist di una persona, senza mostrarla: sofia-soloist-chiave daniele
UTENTE="$UTENTE"
FINE
  cat >> /usr/local/bin/sofia-soloist-chiave <<'FINE'
CASA=$(getent passwd "$UTENTE" | cut -d: -f6)
nome=$(printf '%s' "${1:-}" | tr 'A-Z' 'a-z')
[[ "$nome" =~ ^[a-z0-9-]+$ ]] || { echo "Uso: sofia-soloist-chiave NOME (es. daniele)"; exit 2; }
read -rsp "Incolla la chiave di Soloist di $nome (non si vede) e premi Invio: " chiave; echo
[ -n "$chiave" ] || { echo "Nessuna chiave: non ho cambiato niente."; exit 1; }
B="$CASA/.config/sofIA-chiosco/soloist"
install -d -o "$UTENTE" -g "$UTENTE" -m 700 "$B" "$B/$nome"
if printf '%s\n' "$chiave" | runuser -u "$UTENTE" -- env HOME="$CASA" soloist setup-api-key --data-dir "$B/$nome" >/dev/null 2>&1; then
  echo "Chiave salvata per $nome."
else
  echo "Soloist non ha accettato la chiave: controlla di averla copiata tutta."; exit 1
fi
FINE
  chmod 755 /usr/local/bin/sofia-soloist-chiave
}

# ------------------------------------------------------------------ sofIA (edizione chiosco)

# Stampa "versione url" del .deb più recente dell'edizione chiosco (tag chiosco-v…, comprese le beta).
ultima_release() {
  curl -fsSL --retry 3 -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/releases?per_page=30" | python3 -c '
import json, re, sys
# La versione più alta, non la prima dell elenco: GitHub non le ordina per data (chiosco-v0.1.10 finiva dopo 0.1.9).
best = None
for rel in json.load(sys.stdin):
    if rel.get("draft") or not rel["tag_name"].startswith("chiosco-v"):
        continue
    ver = rel["tag_name"][len("chiosco-v"):]
    key = tuple(int(n) for n in re.findall(r"\d+", ver))
    for a in rel.get("assets", []):
        if a["name"].startswith("sofIA-chiosco-") and a["name"].endswith("-linux-amd64.deb"):
            if best is None or key > best[0]:
                best = (key, ver, a["browser_download_url"])
            break
if not best:
    sys.exit(1)
print(best[1], best[2])'
}

versione_installata() {
  dpkg-query -W -f '${Version}' sofia-chiosco 2>/dev/null || true
}

# Avanzamento dell'aggiornamento di sofIA, per la barra sullo schermo (frontend/renderer/aggiornamenti.js).
# stato_sofia STATO PROGRESSO: scarico, installo, riavvio, fatto o errore; il progresso va da 0 a 100 in ogni fase.
stato_sofia() {
  [ -d "$STATO_DIR" ] || return 0
  printf '{"stato": "%s", "versione": "%s", "progresso": %d, "aggiornato": %d}\n' \
    "$1" "${nuova_sofia:-}" "$2" "$(date +%s)" > "$STATO_DIR/sofia.json.tmp" || return 0
  chmod 644 "$STATO_DIR/sofia.json.tmp"
  mv "$STATO_DIR/sofia.json.tmp" "$STATO_DIR/sofia.json"
}

scarica_sofia() {
  totale=$(curl -fsSIL --max-time 30 "$1" | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n + 0 }') || totale=0
  stato_sofia scarico 0
  curl -fsSL --retry 3 -o "$TMP/sofia.deb" "$1" &
  scarico=$!
  while kill -0 "$scarico" 2>/dev/null; do
    presi=$(stat -c %s "$TMP/sofia.deb" 2>/dev/null) || presi=0
    if [ "${totale:-0}" -gt 0 ]; then stato_sofia scarico $((presi * 100 / totale)); fi
    sleep 1
  done
  wait "$scarico"
}

# apt racconta l'avanzamento sul descrittore 3: «pmstatus:pacchetto:percentuale:descrizione».
installa_deb() {
  stato_sofia installo 0
  exec 4>&1
  { if apt-get install -y -o APT::Status-Fd=3 "$TMP/sofia.deb" 3>&1 >&4; then echo si > "$TMP/installata"; fi; } |
    while IFS=: read -r tipo _ pct _; do
      if [ "$tipo" = pmstatus ]; then stato_sofia installo "${pct%%[.,]*}"; fi
    done
  exec 4>&-
  [ -f "$TMP/installata" ]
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
    nuova_sofia=$nuova
    scarica_sofia "$url" || { echo "sofIA: scaricamento non riuscito."; stato_sofia errore 0; return 1; }
  fi
  installa_deb || { echo "sofIA: installazione non riuscita."; stato_sofia errore 0; return 1; }
  return 0
}

# Avvio senza scritte: GRUB nascosto, kernel e systemd zitti, e la schermata di Plymouth con il logo e la barra.
# Logo, nome e barra stanno negli stessi punti della schermata di avvio dell'app (frontend/renderer/kiosk.js):
# Plymouth riempie la prima metà della barra, l'app la seconda (il modello 3D e il backend che carica).
# Quando parte il login, Plymouth lascia l'ultima immagine sullo schermo (--retain-splash) finché non compare sofIA.
avvio_silenzioso() {
  log "Avvio senza scritte, con la barra di caricamento"
  apt-get install -y --no-install-recommends plymouth plymouth-label
  tema=/usr/share/plymouth/themes/sofia
  mkdir -p "$tema"
  # Il logo è l'icona di sofIA (512 px) del pacchetto; due pixel colorati, allargati dallo script, fanno la barra.
  if [ -f /opt/sofIA-chiosco/resources/icon.png ]; then
    cp /opt/sofIA-chiosco/resources/icon.png "$tema/logo.png"
  fi
  python3 - "$tema" <<'FINE'
import struct, sys, zlib
def png(path, rgba):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    raw = zlib.compress(b"\x00" + bytes(rgba))
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
                + chunk(b"IDAT", raw) + chunk(b"IEND", b""))
png(sys.argv[1] + "/bianco.png", (255, 255, 255, 255))
png(sys.argv[1] + "/rosa.png", (0xE2, 0x58, 0x8F, 255))
FINE
  cat > "$tema/sofia.plymouth" <<FINE
[Plymouth Theme]
Name=sofIA
Description=Avvio del chiosco di sofIA: logo e barra di caricamento
ModuleName=script

[script]
ImageDir=$tema
ScriptFile=$tema/sofia.script
FINE
  # Nello script del tema niente commenti (non tutte le versioni di Plymouth li accettano allo stesso modo).
  # Colori: #2b1c36 in alto, #1a0f21 in basso. Plymouth stima l'avanzamento dalle accensioni precedenti: la sua
  # metà della barra va da 0 a metà, il resto lo riempie l'app.
  cat > "$tema/sofia.script" <<'FINE'
Window.SetBackgroundTopColor(0.169, 0.110, 0.212);
Window.SetBackgroundBottomColor(0.102, 0.059, 0.129);
w = Window.GetWidth();
h = Window.GetHeight();
lato = Math.Min(w, h) * 0.22;
logo = Image("logo.png");
if (logo) {
  logo = logo.Scale(lato, lato);
  global.logo_s = Sprite(logo);
  global.logo_s.SetPosition(w / 2 - lato / 2, h * 0.42 - lato / 2, 1);
}
nome = Image.Text("sofIA", 1, 1, 1, 1, "Sans Light 26");
global.nome_s = Sprite(nome);
global.nome_s.SetPosition(w / 2 - nome.GetWidth() / 2, h * 0.42 + lato / 2 + 14, 1);

global.bar_w = Math.Int(w * 0.30);
global.bar_h = Math.Max(6, Math.Int(h * 0.008));
global.bar_x = Math.Int(w * 0.35);
global.bar_y = Math.Int(h * 0.75);
global.traccia = Sprite(Image("bianco.png").Scale(global.bar_w, global.bar_h));
global.traccia.SetPosition(global.bar_x, global.bar_y, 2);
global.traccia.SetOpacity(0.18);
global.rosa = Image("rosa.png");
global.pieno = Sprite();
global.pieno.SetPosition(global.bar_x, global.bar_y, 3);

fun avanza(durata, progresso) {
  larga = Math.Int(global.bar_w * 0.5 * Math.Min(1, progresso));
  if (larga >= 1) global.pieno.SetImage(global.rosa.Scale(larga, global.bar_h));
}
Plymouth.SetBootProgressFunction(avanza);
FINE
  plymouth-set-default-theme sofia

  # GRUB: niente menu né attesa (Shift tenuto premuto lo fa comparire), niente «Loading Linux…».
  imposta_grub GRUB_TIMEOUT 0
  imposta_grub GRUB_TIMEOUT_STYLE hidden
  imposta_grub GRUB_CMDLINE_LINUX_DEFAULT '"quiet splash loglevel=3 systemd.show_status=false rd.systemd.show_status=false udev.log_level=3 rd.udev.log_level=3 vt.global_cursor_default=0"'
  sed -i 's/^quiet_boot="0"/quiet_boot="1"/' /etc/grub.d/10_linux
  update-grub

  mkdir -p /etc/systemd/system/plymouth-quit.service.d
  cat > /etc/systemd/system/plymouth-quit.service.d/chiosco-sofia.conf <<FINE
[Service]
ExecStart=
ExecStart=-/usr/bin/plymouth quit --retain-splash
FINE
  update-initramfs -u
}

# imposta_grub CHIAVE VALORE: in /etc/default/grub, sostituendo la riga se c'è già.
imposta_grub() {
  if grep -q "^$1=" /etc/default/grub; then
    sed -i "s|^$1=.*|$1=$2|" /etc/default/grub
  else
    echo "$1=$2" >> /etc/default/grub
  fi
}

# Aggiornamenti di Debian: il programma che li cerca, li scarica e li installa (da root), e i servizi di systemd.
# sofIA legge lo stato da $STATO_DIR/sistema.json e chiede di installare (o riavviare) con un file in richieste/.
STATO_DIR=/var/lib/sofia-chiosco
servizi_sistema() {
  log "Aggiornamenti di Debian: li cerca da solo, li installa quando lo chiedi a sofIA"
  mkdir -p "$STATO_DIR/richieste" /usr/local/lib/sofia-chiosco
  chown "$UTENTE:" "$STATO_DIR/richieste"
  chmod 755 "$STATO_DIR" "$STATO_DIR/richieste"
  cat > /usr/local/lib/sofia-chiosco/sistema.py <<'FINE'
#!/usr/bin/env python3
"""Aggiornamenti di Debian per il chiosco di sofIA (da root; scritto da installa_chiosco.sh, non modificare).

  sistema.py controlla   apt update, scarica gli aggiornamenti (senza installarli) e scrive quanti sono
  sistema.py richieste   esegue le richieste di sofIA, file vuoti in richieste/: installa, controlla, riavvia, spegni

Lo stato per sofIA, che non è root, è in sistema.json: stato (nessuno, disponibili, scarico, installo, fatto,
errore), pacchetti (quanti ne restano), nomi, progresso (0-100) e pacchetto durante l'installazione, installati,
riavvio (serve riavviare il computer).
"""
import json
import os
import subprocess
import sys
import time

DIR = "/var/lib/sofia-chiosco"
STATO = DIR + "/sistema.json"
RICHIESTE = DIR + "/richieste"
REGISTRO = DIR + "/sistema.log"
ENV = dict(os.environ, DEBIAN_FRONTEND="noninteractive", LC_ALL="C.UTF-8", LANG="C.UTF-8")
APT = ["-o", "DPkg::Lock::Timeout=300", "-o", "Dpkg::Options::=--force-confdef",
       "-o", "Dpkg::Options::=--force-confold"]
# Debian non sempre crea /run/reboot-required: per questi pacchetti serve comunque un riavvio.
DA_RIAVVIO = ("linux-image", "libc6", "systemd", "dbus", "firmware-", "intel-microcode", "amd64-microcode")


def leggi():
    try:
        with open(STATO) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def avvio():
    try:
        with open("/proc/sys/kernel/random/boot_id") as f:
            return f.read().strip()
    except OSError:
        return ""


def scrivi(**valori):
    s = leggi()
    # «Serve riavviare» vale solo fino al prossimo avvio, comunque avvenga.
    if s.get("avvio") != avvio():
        s["riavvio"] = False
    s.update(valori)
    s["riavvio"] = bool(s.get("riavvio")) or os.path.exists("/run/reboot-required")
    s["avvio"] = avvio()
    s["aggiornato"] = time.time()
    tmp = STATO + ".tmp"
    with open(tmp, "w") as f:
        json.dump(s, f)
    os.chmod(tmp, 0o644)
    os.replace(tmp, STATO)


def registra(testo):
    with open(REGISTRO, "a") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + testo + "\n")


def in_attesa():
    r = subprocess.run(["apt-get", "-s", *APT, "upgrade"], capture_output=True, text=True, env=ENV)
    return [riga.split()[1] for riga in r.stdout.splitlines() if riga.startswith("Inst ")]


def controlla():
    if leggi().get("stato") in ("scarico", "installo"):
        return
    with open(REGISTRO, "a") as log:
        if subprocess.run(["apt-get", "-q", "update"], stdout=log, stderr=subprocess.STDOUT, env=ENV).returncode:
            registra("apt-get update non riuscito (rete?)")
            return
        pacchetti = in_attesa()
        if pacchetti:  # scaricati adesso: quando li installa ci mette meno
            subprocess.run(["apt-get", "-y", "-q", "-d", *APT, "upgrade"], stdout=log, stderr=subprocess.STDOUT,
                           env=ENV)
    stato = leggi().get("stato")
    if not pacchetti and stato in ("fatto", "errore"):
        scrivi(pacchetti=0, nomi=[], controllato=time.time())  # resta «fatto» finché sofIA non l'ha detto
    else:
        scrivi(stato="disponibili" if pacchetti else "nessuno", pacchetti=len(pacchetti), nomi=pacchetti[:60],
               controllato=time.time())
    registra(f"controllo: {len(pacchetti)} aggiornamenti")


def installa():
    pacchetti = in_attesa()
    if not pacchetti:
        scrivi(stato="nessuno", pacchetti=0, nomi=[])
        return
    registra(f"installo {len(pacchetti)} aggiornamenti: {' '.join(pacchetti)}")
    scrivi(stato="scarico", progresso=0, pacchetto="", pacchetti=len(pacchetti), nomi=pacchetti[:60])
    r, w = os.pipe()
    with open(REGISTRO, "a") as log:
        p = subprocess.Popen(["apt-get", "-y", "-q", *APT, "-o", f"APT::Status-Fd={w}", "upgrade"], pass_fds=(w,),
                             stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=ENV)
        os.close(w)
        ultimo = -1
        with os.fdopen(r) as stato:
            for riga in stato:  # «pmstatus:pacchetto:percentuale:descrizione» mentre dpkg installa
                parti = riga.split(":", 3)
                if parti[0] == "pmstatus" and len(parti) == 4:
                    pct = int(float(parti[2]))
                    if pct != ultimo:
                        ultimo = pct
                        scrivi(stato="installo", progresso=pct, pacchetto=parti[1])
        codice = p.wait()
    restano = in_attesa()
    riavvio = any(n.startswith(DA_RIAVVIO) for n in pacchetti)
    if codice == 0:
        scrivi(stato="fatto", progresso=100, pacchetto="", installati=len(pacchetti), pacchetti=len(restano),
               nomi=restano[:60], riavvio=riavvio or leggi().get("riavvio", False))
    else:
        scrivi(stato="errore", progresso=0, pacchetto="", pacchetti=len(restano), nomi=restano[:60])
    registra(f"installazione finita (codice {codice}), ne restano {len(restano)}")


def richieste():
    os.makedirs(RICHIESTE, exist_ok=True)
    while True:
        nomi = set(os.listdir(RICHIESTE))
        if not nomi:
            return
        for n in nomi:
            os.remove(os.path.join(RICHIESTE, n))
        if "installa" in nomi:
            installa()
        elif "controlla" in nomi:
            controlla()
        # sofIA non può spegnere da sola: senza polkit logind lo permette solo a root.
        if "spegni" in nomi:
            registra("spegnimento chiesto da sofIA")
            subprocess.run(["systemctl", "poweroff"])
            return
        if "riavvia" in nomi:
            registra("riavvio chiesto da sofIA")
            scrivi(riavvio=False)
            subprocess.run(["systemctl", "reboot"])
            return


if __name__ == "__main__":
    {"controlla": controlla, "richieste": richieste, "installa": installa}[sys.argv[1]]()
FINE
  # Un'installazione interrotta (spento a metà) non deve lasciare sofIA in «installo» per sempre.
  if [ -f "$STATO_DIR/sistema.json" ]; then
    sed -i 's/"stato": "\(scarico\|installo\)"/"stato": "errore"/' "$STATO_DIR/sistema.json"
  fi
  cat > /etc/systemd/system/sofia-chiosco-sistema.service <<EOF
[Unit]
Description=Esegue le richieste di sofIA sugli aggiornamenti di Debian

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/lib/sofia-chiosco/sistema.py richieste
EOF
  cat > /etc/systemd/system/sofia-chiosco-sistema.path <<EOF
[Unit]
Description=Richieste di sofIA sugli aggiornamenti di Debian

[Path]
DirectoryNotEmpty=$STATO_DIR/richieste

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/sofia-chiosco-controlla.service <<EOF
[Unit]
Description=Cerca e scarica gli aggiornamenti di Debian (li installa sofIA, quando glielo chiedi)
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/lib/sofia-chiosco/sistema.py controlla
EOF
  cat > /etc/systemd/system/sofia-chiosco-controlla.timer <<EOF
[Unit]
Description=Cerca gli aggiornamenti di Debian ogni 6 ore

[Timer]
OnBootSec=10min
OnUnitActiveSec=6h
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable -q --now sofia-chiosco-sistema.path sofia-chiosco-controlla.timer
}

# Lo script stesso arriva con il pacchetto: se è cambiato, la copia installata si aggiorna e rifà i servizi.
aggiorna_script() {
  nuovo=/opt/sofIA-chiosco/resources/installa_chiosco.sh
  if [ -f "$nuovo" ] && ! cmp -s "$nuovo" "$SCRIPT_INSTALLATO"; then
    log "Aggiorno lo script del chiosco"
    install -m 755 "$nuovo" "$SCRIPT_INSTALLATO"
    "$SCRIPT_INSTALLATO" --servizi --utente "$UTENTE" || true
  fi
}

riavvia_chiosco() {
  # L'accesso automatico sulla console 1 riparte, e con lui sofIA.
  if systemctl is-active -q getty@tty1.service; then
    systemctl restart getty@tty1.service
  fi
}

# ------------------------------------------------------------------ aggiornamento notturno

if [ "$SERVIZI" -eq 1 ]; then
  servizi_sistema
  exit 0
fi

if [ "$AGGIORNA" -eq 1 ]; then
  installa_ytdlp
  installa_deno
  installa_soloist
  comando_chiave_soloist
  if installa_sofia; then
    log "sofIA aggiornata: la riavvio"
    if [ -f "$TMP/installata" ]; then stato_sofia riavvio 100; fi
    riavvia_chiosco
    if [ -f "$TMP/installata" ]; then stato_sofia fatto 100; fi
  fi
  aggiorna_script
  exit 0
fi

# ------------------------------------------------------------------ installazione

log "Installo i pacchetti di Debian"
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl unzip python3 \
  avahi-daemon libnss-mdns iw \
  cage \
  pipewire pipewire-pulse pipewire-alsa wireplumber alsa-utils pulseaudio-utils libspa-0.2-modules \
  mpv \
  fonts-noto-core fonts-noto-color-emoji \
  libgl1-mesa-dri mesa-vulkan-drivers \
  dbus-user-session \
  libpulse0 libdbus-1-3 libssl3t64 libasound2t64 libportaudio2

# Wi-Fi sempre sveglio: col risparmio energetico la scheda (Intel sul NUC) perde i messaggi multicast e i nomi .local
# (homeassistant.local, sofia.local) si trovano solo a volte. Spento a ogni accensione dell'interfaccia (ifupdown).
cat > /etc/network/if-up.d/sofia-wifi-sveglio <<'FINE'
#!/bin/sh
# Scritto da installa_chiosco.sh: il Wi-Fi del chiosco senza risparmio energetico (mDNS affidabile).
case "$IFACE" in wl*) /usr/sbin/iw dev "$IFACE" set power_save off 2>/dev/null || true ;; esac
FINE
chmod 755 /etc/network/if-up.d/sofia-wifi-sveglio
for dev in /sys/class/net/wl*; do [ -e "$dev" ] && iw dev "${dev##*/}" set power_save off 2>/dev/null || true; done

installa_ytdlp
installa_deno
installa_soloist
comando_chiave_soloist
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
  # Niente commit atomici di DRM: con la grafica Intel del NUC cage ogni tanto riceveva «Atomic commit failed:
  # Device or resource busy» e lo schermo restava fermo mentre sofIA continuava a parlare.
  WLR_DRM_NO_ATOMIC=1 cage -d -s -- /usr/bin/sofia-chiosco >> "$HOME/.cache/sofia-chiosco.log" 2>&1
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
# Un microfono USB, se c'è, vince su quello interno: il filtro dell'eco prende la sorgente con la priorità più alta
# (l'interno del NUC ha 2009, uno USB 2000). Staccato il microfono USB, si torna da soli a quello interno.
mkdir -p "$CASA/.config/wireplumber/wireplumber.conf.d"
cat > "$CASA/.config/wireplumber/wireplumber.conf.d/60-sofia-microfono-usb.conf" <<FINE
monitor.alsa.rules = [
  {
    matches = [ { node.name = "~alsa_input.usb-.*" } ]
    actions = { update-props = { priority.session = 2500, priority.driver = 2500 } }
  }
]
FINE
chown -R "$UTENTE:" "$CASA/.config/wireplumber"
# mkdir -p da root crea anche .config: deve restare dell'utente, o sofIA non può salvare i suoi dati (userData).
chown "$UTENTE:" "$CASA/.config"
chown -R "$UTENTE:" "$CASA/.config/pipewire"

# Soloist lo avvia sofIA: un dispositivo «sofIA (nome)» per ogni persona che collega il suo Spotify.
# Un vecchio servizio fisso (prime versioni dello script) terrebbe occupato l'audio: via.
rm -f "$CASA/.config/systemd/user/spotifyd.service" "$CASA/.config/systemd/user/default.target.wants/spotifyd.service"

log "Accesso automatico sulla console 1"
mkdir -p /etc/systemd/system/getty@tty1.service.d
cat > /etc/systemd/system/getty@tty1.service.d/chiosco-sofia.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $UTENTE --noclear --noissue --nohostname %I \$TERM
EOF
# Niente messaggio del giorno né «ultimo accesso» sulla console.
touch "$CASA/.hushlogin" && chown "$UTENTE:" "$CASA/.hushlogin"

avvio_silenzioso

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

servizi_sistema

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
