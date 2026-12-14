# sofIA: il tuo assistente vocale 3D per il PC

Un assistente vocale con l'aspetto di un personaggio anime 3D (modello **VRM**): ragazza, ragazzo
o il modello che preferisci, sempre presente in un angolo dello schermo. Si chiama *Sofia*, ma
puoi dargli il nome che vuoi. Si attiva quando lo chiami per nome, ti ascolta, risponde a voce
con il labiale sincronizzato e può **agire sul PC**: aprire app e siti, leggere le email,
controllare volume e musica, impostare timer, spegnere o bloccare il computer.

Funziona su **Linux** e **Windows**.

| Parte | Tecnologia | Dove gira |
|---|---|---|
| Avatar | Electron + three.js + three-vrm, finestra trasparente sempre in primo piano | locale |
| Wake word | VAD + Whisper `base` che riconosce il nome (oppure openWakeWord) | locale |
| Trascrizione | faster-whisper `base` (o più grande se hai una GPU), italiano | locale |
| Cervello | Claude (`claude-opus-5-5`) con tool use | cloud (API Anthropic) |
| Voce | Kokoro `if_sara` / `im_nicola` (oppure Piper `paola` / `riccardo`, più veloce) | locale |

Solo il testo della conversazione va all'API di Claude; l'audio resta sul PC.

## Installazione

### Pacchetto pronto (consigliato)

Scarica il file per il tuo sistema dalle [Release](https://github.com/danielecorte/sofia/releases):
non serve installare Python né Node.js.

| Sistema | File | Come si installa |
|---|---|---|
| Windows 10/11 | `sofIA-…-win-x64.exe` | doppio clic e segui l'installazione |
| Linux (qualsiasi) | `sofIA-…-linux-x86_64.AppImage` | `chmod +x sofIA-*.AppImage` e doppio clic |
| Debian / Ubuntu | `sofIA-…-linux-amd64.deb` | `sudo apt install ./sofIA-*.deb` |

Su Windows il setup non è firmato digitalmente: se SmartScreen avvisa, *Ulteriori informazioni →
Esegui comunque*.

Al **primo avvio** si apre la procedura guidata:
1. la tua **API key di Claude** (resta sul PC), verificata con Anthropic;
2. l'**avatar**: femmina, maschio oppure **un tuo modello `.vrm`**; la **voce** cambia di conseguenza
   (Sara femminile / Nicola maschile; con un modello tuo scegli tu quale);
3. il **nome** dell'assistente, che è anche la parola per attivarlo (predefinito: *Sofia*);
4. se **avviarlo all'avvio del sistema operativo**.

Poi scarica voce, riconoscimento vocale e modello 3D (circa 500 MB, una volta sola).
Per cambiare le scelte: **tasto destro sull'avatar → Impostazioni…**

I dati (configurazione, chiave, modelli) stanno nella cartella dati dell'utente:
`%APPDATA%\sofIA` su Windows, `~/.config/sofIA` su Linux.

Su Linux la trasparenza della finestra richiede un compositor (GNOME, KDE, Picom, ecc.). Su Wayland
puro alcune funzioni (posizione e "sempre in primo piano") dipendono dal compositor: se qualcosa
non va, avvia la sessione X11 o lancia l'app con `--ozone-platform=x11`.

### Dai sorgenti

Per chi sviluppa. **Requisiti:** Python 3.10+, Node.js 20+, un microfono.

- **Linux:** `sudo apt install libportaudio2 python3-tk python3-venv` (Fedora: `portaudio python3-tkinter`,
  Arch: `portaudio tk`), poi `./installa.sh`.
- **Windows:** installa [Python](https://www.python.org/downloads/windows/) (spunta *Add python.exe to PATH*)
  e [Node.js](https://nodejs.org/it/download), poi doppio clic su `installa.bat`.

L'installer grafico controlla i requisiti, installa le dipendenze e avvia l'app, che al primo avvio
apre la stessa procedura guidata. Dai sorgenti i dati stanno nella cartella del progetto
(`config.yaml`, `.env`, `backend/models/`, `frontend/models/`).

### Compilare i pacchetti

La GitHub Action [`pacchetti.yml`](.github/workflows/pacchetti.yml) compila setup `.exe`, AppImage e
`.deb`: avviala a mano da *Actions*, oppure crea un tag `v…` per pubblicarli in una Release.
In locale (un sistema alla volta):
```bash
cd backend && .venv/bin/python -m pip install pyinstaller && .venv/bin/python -m PyInstaller --noconfirm sofia-backend.spec
cd ../frontend && npm run dist          # risultato in dist/
```

### Accesso a Claude
Il modo più semplice, sul tuo PC, è accedere dal browser con il tuo account Claude Console
(in questo caso lascia vuota la chiave nella procedura guidata):
```bash
ant auth login
```
In alternativa crea una API key su <https://platform.claude.com> (*Settings → API keys*) e
inseriscila nella procedura guidata. Se la variabile d'ambiente `ANTHROPIC_API_KEY` è già impostata sul
sistema, ha la precedenza sulla chiave salvata in `.env`.

> Nota per chi usa Claude Code: se Claude Code ti avvisa che il suo `/login` sta per scadere o è
> scaduto, rifai `/login` prima di proseguire. Altrimenti Claude Code potrebbe passare a questo
> accesso della Console senza chiedertelo, e la conversazione verrebbe fatturata all'organizzazione Console.

### Il modello dell'avatar
Gli avatar femmina (*Sendagaya Shino*) e maschio (*Sakurada Fumiriya*) sono i modelli d'esempio
di VRoid Studio, liberamente utilizzabili ([raccolta su OpenGameArt](https://opengameart.org/content/vroid-studio-cc0-models)):
la procedura guidata li scarica da lì. Per usarne un altro:
- crealo gratis con **VRoid Studio** (<https://vroid.com/studio>): *Esporta → VRM*;
- oppure scaricane uno da **VRoid Hub** (<https://hub.vroid.com>), rispettando la licenza dell'autore.

Sceglilo nella procedura guidata (*Un mio modello*) oppure **trascinalo sulla finestra** dell'avatar.

## Uso

Dal menu delle applicazioni (o, dai sorgenti, `./avvia.sh` / `avvia.bat`).

- **Chiamala per nome** all'inizio o alla fine della frase: *"Sofia, che ore sono?"* oppure
  *"Sofia!"* e poi la richiesta. Dopo una risposta resta in ascolto qualche secondo per i seguiti.
- **Clic** sull'avatar: parla senza wake word (o interrompila mentre parla).
- **Doppio clic**: scrivi un messaggio invece di parlare.
- **Trascina**: sposta l'avatar. **Maniglia nell'angolo in basso a destra** (compare passandoci sopra)
  o **Ctrl + rotellina**: ridimensiona; *Dimensione originale* nel menu la ripristina.
- Resta **sempre in primo piano**. **Tasto destro → Nascondi** per toglierlo di mezzo; torna con un clic
  sull'icona nella tray (o *Mostra* nel suo menu).
- **Tasto destro** o icona nella tray: menu (microfono on/off, impostazioni, esci...).

Esempi: *"apri Firefox"*, *"leggimi le ultime email"*, *"metti il volume al 30"*,
*"metti un timer di 10 minuti per la pasta"*, *"quanta RAM sto usando?"*,
*"che tempo fa domani a Torino?"*, *"spegni il computer"*.

## Lavorare sui file

**Trascina una cartella sulla finestra di Sofia**: diventa la sua cartella di lavoro (il nome compare
sotto l'avatar e viene ricordato al riavvio). Dentro quella cartella può:

- **programmare**: leggere, scrivere e modificare file, ed eseguire comandi (es. provare un programma);
- **scrivere testi e documenti**: PDF, Word (`.docx`), HTML, Markdown;
- **creare presentazioni**: PowerPoint (`.pptx`, 16:9, temi chiaro/scuro/blu/verde), anche in PDF.

Esempi: *"Sofia, scrivi uno script Python che rinomina le foto per data"*, *"fammi un PDF con il
riassunto di appunti.txt"*, *"crea una presentazione di cinque slide sul progetto, anche in PDF"*.

Sicurezza:
- lavora **solo** dentro la cartella trascinata: percorsi che escono (anche con `..` o collegamenti
  simbolici) vengono rifiutati; non accetta l'intero disco o l'intera home;
- prima di sovrascrivere, modificare o cancellare un file ne salva una copia in `.sofia-backup/`
  dentro la cartella (cancellare = spostare lì): niente va perso;
- **eseguire comandi chiede sempre conferma** (a voce o con i pulsanti nel fumetto);
- i PDF vengono creati da Chromium senza JavaScript e senza accesso a internet.

Per disattivare tutto: `tools.workspace: false` in `config.yaml`.

## Configurazione (`config.yaml`)

- `assistant.name` e `wake_word.words`: **il nome dell'assistente**. Scegli un nome italiano
  comune di 2-3 sillabe (es. "Sofia", "Giulia", "Matilde"): il modello Whisper piccolo li trascrive
  bene, mentre nomi stranieri come "Aiko" spesso li storpia ("ai cochiere sono?") e non la attivano. `wake_word.threshold`
  (0.9 di default) regola quanto deve somigliare: abbassalo se non ti sente, alzalo se si attiva da sola.
- `assistant.persona`: il carattere. `assistant.gender` (`female`/`male`) regola le concordanze ("arrabbiata" o "arrabbiato"); voce in `tts.kokoro_voice` (`if_sara`, `im_nicola`).
- `stt.model`: `base` è veloce sulla CPU di un portatile; `small` è più preciso ma qui impiega ~4 s a frase. Con una GPU NVIDIA prova `small` o `medium`.
- `tts.engine`: `kokoro` (voce più naturale, ma su una CPU da portatile ci mette 1-3 s in più a iniziare a parlare) oppure `piper` (quasi istantanea, voce più piatta). Se i file di Kokoro mancano usa Piper.
- `tts.voice`: altre voci Piper italiane con `backend/.venv/bin/python backend/scripts/download_models.py --voice it_IT-riccardo-x_low`.
- `llm.effort`: `low` per risposte rapide (consigliato a voce), `medium` o `high` per richieste più complesse.
- `tools`: quali azioni può fare sul PC e quali app conosce (`tools.apps`).

### Azioni sul PC e sicurezza
- **Spegnere, riavviare e sospendere** chiedono sempre conferma, a voce ("sì"/"no") o con i pulsanti nel fumetto.
  L'operazione parte dopo 10 secondi e la puoi annullare ("annulla lo spegnimento").
- **Email** (sola lettura, non le segna come lette): imposta `tools.email: true`, compila la sezione
  `email` e metti la password nella variabile `WAIFU_EMAIL_PASSWORD`. Per Gmail serve una
  *password per le app* (Account Google → Sicurezza → Verifica in due passaggi → Password per le app).
  Il testo delle email viene mandato a Claude per riassumerlo.
- **Comandi di shell arbitrari** (`tools.run_command`) sono disattivati di default. Se li attivi,
  ogni comando chiede conferma, ma valuta bene il rischio.
- Musica su Linux: installa `playerctl`.

### Wake word addestrata (facoltativo)
Il riconoscimento predefinito usa Whisper e funziona subito con qualsiasi nome, ma usa un po'
di CPU quando nella stanza si parla. Per un rilevatore dedicato, più leggero:
1. addestra un modello col tuo nome usando il notebook di **openWakeWord**
   (<https://github.com/dscripka/openWakeWord>, sezione *Training New Models*: va su Google Colab);
2. `backend/.venv/bin/pip install openwakeword`;
3. in `config.yaml`: `wake_word.engine: "openwakeword"` e `openwakeword_model: "models/tuonome.onnx"`.

## Struttura

```
installer/
  installa_gui.py  installer grafico dai sorgenti
backend/
  sofia-backend.spec  pacchetto PyInstaller del backend
backend/waifu/   (il pacchetto Python conserva il nome storico)
  profile.py     nome, avatar, voce e chiave (procedura guidata)
  setup_cli.py   comandi profile / setup / verify-key / selftest
  assistant.py   ciclo principale: attesa → ascolto → risposta → voce
  wakeword.py    rilevamento del nome (Whisper o openWakeWord)
  audio.py       microfono e fine frase (VAD)
  stt.py         trascrizione (faster-whisper)
  llm.py         conversazione con Claude, streaming e ciclo dei tool
  tools.py       azioni sul PC
  tts.py         voce (Kokoro o Piper)
  workspace.py   cartella di lavoro: file, comandi, documenti, presentazioni
  server.py      WebSocket verso l'avatar
frontend/
  main.js        finestra trasparente, tray, avvio del backend, procedura guidata
  renderer/      scena 3D, animazioni, labiale, fumetto; setup.* = procedura guidata
```

Per avviare il backend da solo (utile per vedere i log): `cd backend && .venv/bin/python -m waifu`,
poi l'avatar con `WAIFU_NO_BACKEND=1 ./avvia.sh`.
