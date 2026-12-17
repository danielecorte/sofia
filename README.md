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
| Cervello | a scelta: Claude (`claude-opus-5-5`), OpenAI o un modello locale (Ollama, LM Studio) con tool use | cloud o locale |
| Voce | Kokoro `if_sara` / `im_nicola` (oppure Piper `paola` / `riccardo`, più veloce) | locale |

Al cervello va solo il testo della conversazione; l'audio resta sul PC. Con un modello locale escono
solo le ricerche sul web.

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
1. il **cervello**: Claude (API key di Anthropic), OpenAI (API key di OpenAI) o un **modello locale**
   (vedi [Scegliere il cervello](#scegliere-il-cervello)); le chiavi restano sul PC;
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
L'edizione chiosco ha la sua Action, [`chiosco.yml`](.github/workflows/chiosco.yml), e i suoi tag
(`chiosco-v0.1.0`): compila solo il `.deb` `sofia-chiosco` (`npx electron-builder --config chiosco.config.js`)
e la sua Release non diventa mai «latest», così l'app per il PC non la vede. Con un tag
la versione dei pacchetti viene dal tag (`v0.2.0` → 0.2.0) e la Release contiene anche `latest.yml` e
`latest-linux.yml`, che servono agli aggiornamenti automatici.
In locale (un sistema alla volta):
```bash
cd backend && .venv/bin/python -m pip install pyinstaller && .venv/bin/python -m PyInstaller --noconfirm sofia-backend.spec
cd ../frontend && npm run dist          # risultato in dist/
```

### Aggiornamenti

sofIA controlla da sola le [Release](https://github.com/danielecorte/sofia/releases) mezzo minuto dopo
l'avvio e poi ogni 6 ore; si può anche chiedere con *tasto destro → Controlla aggiornamenti…*. Se c'è
una versione nuova chiede se aggiornare (*Aggiorna*, *Più tardi*, *Salta questa versione*):

- **Windows** (setup `.exe`) e **AppImage**: scarica, installa e riapre sofIA;
- **.deb**: scarica il pacchetto e lo installa chiedendo la password del computer;
- **dai sorgenti**: se la cartella è un clone git senza modifiche fa `git pull` e apre l'installer per
  aggiornare le librerie; altrimenti spiega come farlo a mano.

Chi usa una beta riceve anche le beta; gli altri solo le versioni stabili. Le impostazioni, la chiave e
gli avatar restano. Per disattivare il controllo: variabile d'ambiente `SOFIA_NO_UPDATES=1`.

### Scegliere il cervello

| | Claude | OpenAI | Modello locale |
|---|---|---|---|
| Serve | API key di Anthropic (o `ant auth login`) | API key di OpenAI | Ollama o LM Studio |
| Costo | a consumo | a consumo | gratis |
| Ricerca web | sì, dai server di Anthropic | sì, dal tuo PC | sì, dal tuo PC |
| Privacy | il testo va ad Anthropic | il testo va a OpenAI | escono solo le ricerche web |

Azioni sul PC, file, documenti, Home Assistant e conferme funzionano con tutti e tre. Si cambia quando
vuoi: *tasto destro sull'avatar → Impostazioni…*. Con OpenAI e i modelli locali l'elenco dei modelli
arriva dal servizio.

**Modello locale.** Installa [Ollama](https://ollama.com) (poi ad esempio `ollama pull qwen3:8b`)
oppure [LM Studio](https://lmstudio.ai) (scarica un modello e avvia il server dalla scheda *Developer*).
Nella procedura guidata *Cerca* trova da solo il server sulle porte standard (Ollama 11434, LM Studio
1234); per altri server compatibili con l'API di OpenAI scrivi l'indirizzo (es. `http://pc-di-casa:8080/v1`).
Poi **Prova il modello**: deve saper usare gli strumenti, altrimenti l'assistente non può agire sul PC
(vanno bene ad esempio Qwen, Llama 3.1 o successivi, Mistral). Due consigli:
- senza una scheda video dedicata i modelli sono lenti: meglio quelli piccoli (7-8 miliardi di parametri);
- imposta una lunghezza del contesto di almeno 16 000 token (Ollama: variabile `OLLAMA_CONTEXT_LENGTH`;
  LM Studio: impostazioni del modello), altrimenti istruzioni e strumenti vengono tagliati.

Se il server vuole una chiave, mettila nel file `.env` come `LOCAL_LLM_API_KEY=...`.

**Ricerca web con OpenAI e modelli locali.** La fa il tuo PC: l'assistente cerca su DuckDuckGo (senza
chiave) e, se gli estratti non bastano, legge una delle pagine trovate. Per sicurezza legge solo
pagine uscite dai risultati e mai indirizzi della rete di casa. Se preferisci un motore tuo, usa
un'istanza [SearXNG](https://docs.searxng.org) con il formato JSON attivo:
`llm.web_search_engine: "searxng"` e `llm.searxng_url` in `config.yaml`. Per disattivarla:
`llm.web_search: false`.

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
Vanno bene anche personaggi animali (furry, kemono) in formato VRM: serve uno scheletro umanoide, quindi
creature a quattro zampe non si possono animare.

**Personalizzarlo**: *tasto destro → Personalizza avatar…* apre l'editor con l'anteprima 3D (trascina per
girarlo). Si cambiano i colori di capelli, sopracciglia, occhi, pelle e vestiti, si aggiungono orecchie
(gatto, volpe, coniglio, orsetto), coda (gatto, volpe) e corna, e si regolano la grandezza della testa e il
sorriso a riposo. Il modello `.vrm` non viene modificato: le scelte stanno in `<modello>.vrm.look.json`
accanto al modello e si annullano con *Ripristina tutto*.

## Uso

Dal menu delle applicazioni: *sofIA* è l'app installata, *sofIA (sorgenti)* quella dai sorgenti (o `./avvia.sh` / `avvia.bat`).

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

Puoi anche trascinare **un singolo file** (l'etichetta diventa 📄 nome): Sofia lavora su quello
(*"correggi gli errori"*, *"fanne un PDF"*) e può creare file nuovi accanto, ma non vede né tocca gli
altri file della cartella.

Sicurezza:
- lavora **solo** dentro la cartella trascinata: percorsi che escono (anche con `..` o collegamenti
  simbolici) vengono rifiutati; non accetta l'intero disco o l'intera home;
- prima di sovrascrivere, modificare o cancellare un file ne salva una copia in `.sofia-backup/`
  dentro la cartella (cancellare = spostare lì): niente va perso;
- **eseguire comandi chiede sempre conferma** (a voce o con i pulsanti nel fumetto);
- i PDF vengono creati da Chromium senza JavaScript e senza accesso a internet.

Per disattivare tutto: `tools.workspace: false` in `config.yaml`.

## Home Assistant

sofIA può comandare la casa tramite [Home Assistant](https://www.home-assistant.io/): luci, prese,
termostati, tapparelle, media player, scene e script, e rispondere a domande sui sensori.

Si attiva nella procedura guidata (al primo avvio o da *tasto destro → Impostazioni…*, pagina
*Opzioni*): spunta **Home Assistant**, scrivi l'indirizzo (es. `http://homeassistant.local:8123`) e
incolla un **token di accesso a lunga durata** (in Home Assistant: clic sul tuo nome in basso a
sinistra → *Sicurezza* → *Token di accesso a lungo termine* → *Crea token*). Il pulsante *Verifica la
connessione* controlla subito indirizzo e token.

L'indirizzo finisce in `config.yaml` (`tools.home_assistant` e sezione `home_assistant`), il token nel
file `.env` (`HOME_ASSISTANT_TOKEN`). Con `https` e un certificato autofirmato imposta
`home_assistant.verify_ssl: false`.

Esempi: *"accendi la luce della cucina al 50%"*, *"che temperatura c'è in sala?"*, *"metti il
termostato a 20 gradi"*, *"attiva la scena cinema"*. Serrature, allarmi, tapparelle e ogni servizio
fuori dai dispositivi comuni (luci, prese, clima, media player, scene...) **chiedono conferma** prima
di agire. Nomi e stati delle entità vengono mandati al cervello per rispondere.

## Calendari e letture degli impegni

Nella procedura guidata (*Opzioni → Calendari*) aggiungi un calendario per persona, con il suo indirizzo iCal.
Su Google Calendar dal computer: *Impostazioni* → il calendario → *Indirizzo segreto in formato iCal*. Se usi
Home Assistant, anche i suoi calendari sono letti. Gli indirizzi stanno in `calendari.json` nella cartella dei dati
(sono segreti: chi li ha può leggere il calendario).

- *"Cosa ho domani?"*, *"cosa fa Mario sabato?"*: legge gli impegni.
- *"Ogni mattina alle 8 leggimi gli impegni di oggi"*, *"la sera alle 21 dimmi cosa ha Anna domani"*: all'orario
  scelto li legge da sola (se non ce ne sono, sta zitta). *"Quali letture hai programmato?"*, *"cancella la seconda"*.
- *"Avvisami 15 minuti prima di ogni impegno"*: *"Mario, tra 15 minuti: dentista"*.

Le letture programmate stanno in `agenda.json`. Su Android le stesse cose valgono per i calendari del telefono
(uno o più account Google), e si programmano anche dalle impostazioni dell'app.

## Umore e persone di casa

**Umore.** sofIA ha un umore che cambia nel tempo:
- **Energia:** è più vivace a metà mattina e nel pomeriggio, più stanca la sera e dopo tante richieste di fila.
- **Buonumore:** sale con i ringraziamenti e le risposte allegre, scende con gli errori e le offese, e col tempo
  torna normale.
- **Affetto:** ce n'è uno per ogni persona e cresce piano parlando insieme nei giorni.

L'umore si sente nel tono delle risposte (non rifiuta mai di aiutare) e si vede sull'avatar: un filo di sorriso o
di tristezza, gli occhi stanchi e il respiro più lento. Non costa chiamate in più al modello. Se torni al PC dopo
qualche ora a volte ti saluta per prima, più spesso se ti è affezionata (mai dalle 23 alle 7). Lo stato è in
`umore.json` nella cartella dei dati.

**Persone di casa.** Riconosce chi le parla:
- **dalla voce:** sempre, se `family.voice` è attivo;
- **dal volto:** se accendi *Webcam: riconosci le persone* nel menu dell'avatar.

Quando sente una voce nuova, o vede un volto nuovo davanti alla webcam, chiede *"come ti chiami?"* e da lì in
poi chiama per nome chi le parla. *"Non sono Marco, sono Luca"* corregge l'errore; *"dimentica Luca"* cancella
quella persona (chiede conferma). La prima volta, se nella procedura guidata hai scritto il tuo nome, ti chiede se
sei tu.

Tutto avviene su questo PC. In `famiglia/persone.json`, nella cartella dei dati, ci sono solo i nomi e le
impronte numeriche di voce e volto: niente registrazioni né foto. Al modello arrivano solo i nomi. La webcam
guarda un fotogramma al secondo e la sua spia resta accesa finché il riconoscimento è attivo. I modelli
(WeSpeaker per la voce, YuNet e SFace di OpenCV per il volto, ~65 MB) si scaricano la prima volta in
`models/famiglia/`. Le impostazioni sono nelle sezioni `personality:` e `family:` di `config.yaml`.

## Rete di sofIA (più dispositivi)

Le sofIA di casa (PC Windows o Linux, tablet Android) si trovano da sole nella stessa rete e si parlano. Si attiva
nella procedura guidata (*Opzioni → Rete di sofIA*) e sul tablet nelle impostazioni dell'app, con lo **stesso
codice della casa** su tutte: chi non lo conosce non le vede.

- I documenti che creano si copiano sugli altri dispositivi: *"pianificami in un PDF un giro a Venezia per
  domenica"* al tablet, poi al PC *"aprimi il PDF di Venezia che ho chiesto al tablet"* (funziona anche se il
  tablet nel frattempo è spento, se il PC l'ha già copiato).
- *"Di' alla sofia del tablet che la cena è pronta"*: lo legge a voce l'altra.

Usa le porte 8766 (TCP) e 8767 (UDP broadcast). Annunci e richieste sono firmati con il codice, ma non cifrati:
pensato per la rete di casa. Le copie arrivano in `documenti_rete/` nella cartella dei dati.

## Android

C'è anche una versione per il telefono (Android 8 o successivo), nella cartella `android/`. È un'app a sé:
non serve il PC (tranne per un modello locale), e usa la stessa scena 3D del desktop.

- **Sta sopra tutte le app** e copre lo schermo, finché non le chiedi di **mostrarti il calendario**,
  **Home Assistant** o un'altra app: allora la apre e si riduce a una **bolla** trascinabile. Toccala e torna a
  tutto schermo. Si riduce anche se glielo chiedi («fammi usare il telefono») o dal menu.
- **Tocca** l'avatar per parlarle, **doppio tocco** per scrivere, **tieni premuto** per il menu (bolla,
  microfono, impostazioni, chiudi). Con l'*ascolto continuo* si attiva chiamandola per nome.
- **Lo schermo resta sempre acceso.** Va in standby (schermo nero) se glielo dici («vai in standby») o se la
  fotocamera frontale non vede nessuno per 10 minuti (regolabile); si riaccende appena vede qualcuno, con il suo
  nome o con un tocco. Riconosce le persone e ignora gli animali (modello EfficientDet-Lite0, tutto sul tablet:
  le immagini non si salvano né escono).
- **Umore e persone di casa**: anche qui ha l'umore che cambia nel tempo (vedi sopra). Riconosce chi ha
  davanti dal volto, con la stessa fotocamera dello standby, e a chi non conosce chiede il nome. Dalla voce no:
  il riconoscimento vocale di Android non dà l'audio. La prima volta scarica il modello dei volti (~37 MB).
- Sa leggere gli impegni del calendario («cosa ho domani?»), impostare timer, aprire app e comandare la casa
  con Home Assistant (stesse conferme del desktop per serrature, allarmi, tapparelle...).
- **Cervello**: Claude, OpenAI o un modello locale sul PC di casa (indirizzo raggiungibile dal telefono,
  es. `http://192.168.1.10:11434/v1`). La ricerca web c'è solo con Claude.
- Ascolto e voce sono quelli di Android (riconoscimento vocale e sintesi vocale del telefono).
- Le chiavi e il token restano nelle preferenze private dell'app.
- **Avatar**: gli stessi del PC (Sendagaya Shino, Sakurada Fumiriya o un tuo `.vrm`), con lo stesso **editor**
  (colori, orecchie, coda, corna, testa, sorriso): dall'app sofIA → *Personalizza avatar…*, oppure dal menu
  dell'avatar. Puoi tenerne più d'uno e passare dall'uno all'altro; ognuno ricorda il suo aspetto.

Al primo avvio: **Concedi i permessi** (comparire sopra le altre app, microfono, calendario, notifiche),
scegli il cervello, scarica un avatar (o scegli un tuo `.vrm`), poi **Avvia sofIA**.

Compilare l'APK (serve l'SDK di Android e Java 17):
```bash
cd frontend && npm ci --omit=dev          # three.js e three-vrm per la scena 3D
cd ../android && ./gradlew assembleRelease  # risultato in app/build/outputs/apk/release/
```
L'APK pronto è anche tra i file di ogni Release (solo per tablet e telefoni ARM, cioè quasi tutti). L'APK è firmato
con la chiave di debug: va bene per installarlo sul proprio telefono
(*installa app da origini sconosciute*), non per il Play Store.

## Musica e Spotify

«Metti Vasco Rossi», «la mia playlist della corsa», «le canzoni che mi piacciono»: la musica la fa partire lei.
Pausa, avanti, stop e volume si comandano a voce. Mentre ti ascolta o parla, abbassa la musica.

- **Spotify**, con **un account per ogni persona di casa** (ognuno Premium: il piano Family va bene).
  sofIA comanda un dispositivo Spotify Connect: sul PC l'app di Spotify (o quella già attiva), sul chiosco il
  dispositivo «sofIA (nome)» di quella persona. Usa l'account di chi le parla (lo riconosce dalla voce o dal
  volto, vedi *Umore e persone di casa*): «metti la mia playlist» suona la tua, «la playlist di Anna» quella di
  Anna. Se non sa chi parla usa l'account di chi ha installato sofIA. Una musica alla volta: se parte quella di
  un altro, la prima si ferma. Per collegarlo:
  1. una volta sola: su <https://developer.spotify.com/dashboard> crea un'app (*Web API*), con *Redirect URI*
     `http://127.0.0.1:8768/callback`, e copia il *Client ID* in `config.yaml` (`spotify.client_id`).
     Finché l'app è «in sviluppo» accetta pochi utenti: in *User Management* aggiungi l'email Spotify di
     ognuno;
  2. ognuno dice «collega il mio Spotify»: si apre la pagina di Spotify (nel browser, o nel pannello sul
     chiosco). Accede con **il suo** account e dà il permesso. Gli accessi restano in `spotify/`, nella
     cartella dei dati. «Quali Spotify sono collegati?» e «scollega il mio Spotify» fanno quello che dicono.
- **YouTube**, se ci sono `mpv` e `yt-dlp` (il chiosco li installa): suona solo l'audio, con una scaletta di
  brani simili. Si usa se lo chiedi («da YouTube») o se Spotify non è configurato.

## Chiosco (un mini PC tutto per sofIA)

Un PC con schermo touch e Debian 13 **senza interfaccia grafica** diventa un dispositivo dedicato: all'accensione
mostra solo sofIA, a tutto schermo, e non serve altro.

```sh
sudo sh installer/chiosco/installa_chiosco.sh
sudo reboot
```

Il chiosco è un'**edizione a parte**: il pacchetto `sofia-chiosco`, con le sue release (tag `chiosco-v…`),
separate da quelle per il PC (`v…`). Parte sempre a tutto schermo e non si aggiorna da sola. Lo script
installa cage (mostra un'unica app, senza desktop), l'audio, mpv, yt-dlp, deno, spotifyd e l'ultima sofIA
chiosco. Poi crea l'utente `sofia` con accesso automatico e impedisce la sospensione. Ogni notte alle 4:30
aggiorna tutto. Al primo avvio compare la procedura guidata: collega una tastiera per inserire la chiave.

Nel chiosco sofIA non apre browser né altre app:
- «fammi vedere il calendario» o «apri il meteo» aprono un **pannello accanto a lei**, da usare col dito.
  Si chiude con la × o toccando lei. «Mostrami la casa» apre la dashboard di Home Assistant
  (oppure la pagina in `kiosk.dashboard`);
- la **musica** suona dal chiosco, con una barra in basso (titolo, di chi è l'account, pausa, avanti,
  stop). Per Spotify sofIA avvia un spotifyd per ogni account collegato, «sofIA (Anna)»: un dispositivo
  Spotify è collegato a un solo account alla volta. Dopo «collega il mio Spotify», ognuno sceglie una volta il
  suo dal telefono (Spotify → icona dei dispositivi → sofIA (Anna)). Da lì in poi si può anche far partire la
  musica dal telefono, e sofIA la comanda lo stesso.

Per provarlo dai sorgenti: `./avvia.sh --kiosk`. Il registro del chiosco è in `~/.cache/sofia-chiosco.log`
dell'utente `sofia`. Per riavviarla: `sudo systemctl restart getty@tty1`.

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
  `email` e metti la password nella variabile `SOFIA_EMAIL_PASSWORD`. Per Gmail serve una
  *password per le app* (Account Google → Sicurezza → Verifica in due passaggi → Password per le app).
  Il testo delle email viene mandato al cervello per riassumerlo.
- **Comandi di shell arbitrari** (`tools.run_command`) sono disattivati di default. Se li attivi,
  ogni comando chiede conferma, ma valuta bene il rischio.
- Musica su Linux: installa `playerctl`.

### Non mi sente (Linux)
Se il microfono smette di mandare audio, l'avatar lo dice in un fumetto. La causa più comune, dopo un
aggiornamento del sistema (es. Debian 12 → 13), è avere **PulseAudio e PipeWire attivi insieme** senza
`pipewire-pulse`: i due si contendono la scheda audio. L'installer dai sorgenti (`./installa.sh`) lo
controlla e, se lo trova, lo sistema: installa `pipewire-pulse` (chiede la password) e spegne PulseAudio
per il tuo utente. Se non inserisci la password, tiene PulseAudio e spegne WirePlumber
(si annulla con `systemctl --user unmask wireplumber.service`). A mano, su Debian/Ubuntu:

```bash
sudo apt install pipewire-pulse
systemctl --user --now disable pulseaudio.service pulseaudio.socket
systemctl --user mask pulseaudio.service pulseaudio.socket
systemctl --user --now enable pipewire.socket pipewire-pulse.socket wireplumber.service
```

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
  chiosco/         installa_chiosco.sh: Debian 13 senza desktop → dispositivo dedicato a sofIA
backend/
  sofia-backend.spec  pacchetto PyInstaller del backend
backend/sofia/
  profile.py     nome, avatar, voce, cervello e chiavi (procedura guidata)
  setup_cli.py   comandi profile / setup / verify-key / selftest
  assistant.py   ciclo principale: attesa → ascolto → risposta → voce
  wakeword.py    rilevamento del nome (Whisper o openWakeWord)
  audio.py       microfono e fine frase (VAD)
  stt.py         trascrizione (faster-whisper)
  llm.py         il cervello (Claude, OpenAI, locale): streaming e ciclo dei tool
  websearch.py   ricerca web per OpenAI e modelli locali (DuckDuckGo o SearXNG)
  tools.py       azioni sul PC
  player.py      musica da YouTube (mpv + yt-dlp)
  spotify.py     Spotify: accesso (PKCE) e comandi a un dispositivo Spotify Connect
  mood.py        umore: energia, buonumore, affetto per persona
  family.py      persone di casa: chi parla, nomi, impronte
  voiceid.py     impronta della voce (WeSpeaker, ONNX)
  faces.py       webcam: volti (OpenCV YuNet + SFace)
  tts.py         voce (Kokoro o Piper)
  workspace.py   cartella di lavoro: file, comandi, documenti, presentazioni
  server.py      WebSocket verso l'avatar
frontend/
  main.js        finestra trasparente, tray, avvio del backend, procedura guidata
  renderer/      scena 3D, animazioni, labiale, fumetto; setup.* = procedura guidata; kiosk.js = pannelli del chiosco
android/         app per il telefono (Kotlin): la stessa scena 3D in una WebView
  app/src/main/java/.../
    OverlayService.kt  finestra sopra le altre app, bolla, menu
    Assistant.kt       ciclo ascolto → cervello → voce (come assistant.py)
    Brain.kt           Claude, OpenAI, modello locale
    Tools.kt           calendario, app, timer, Home Assistant
    MainActivity.kt    impostazioni, permessi, avatar
    EditorActivity.kt  l'editor dell'avatar del desktop (renderer/editor.*)
  app/src/main/web/    pagina e ponte verso app.js
```

Per avviare il backend da solo (utile per vedere i log): `cd backend && .venv/bin/python -m sofia`,
poi l'avatar con `SOFIA_NO_BACKEND=1 ./avvia.sh`.

## Licenza

sofIA è di ProgettiSpicci ed è rilasciata con licenza **GNU GPL versione 3 o successiva** (file `LICENSE`):
puoi usarla, studiarla, modificarla e ridistribuirla, purché chi la ridistribuisce dia anche il codice sorgente
con la stessa licenza. Nessuna garanzia. Versione e termini anche dal menu dell'icona: *Informazioni su sofIA…*.
