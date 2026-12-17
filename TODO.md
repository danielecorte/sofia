# Cose da fare

## v0.2.0: scelta del "cervello"

Uscita come pre-release **v0.2.0-beta.1** (15 dicembre 2026): Claude, OpenAI o un modello locale
(Ollama, LM Studio, server compatibili con l'API di OpenAI).

Provata solo con un finto server locale e chiavi finte. Prima della v0.2.0 stabile:
- provare OpenAI con una chiave vera (elenco dei modelli, conversazione con strumenti, errori);
- provare almeno un modello in Ollama e uno in LM Studio (streaming delle chiamate agli strumenti,
  «Prova il modello», blocchi `<think>`);
- aprire la procedura guidata e passare tra le tre scelte.

Ricerca web per OpenAI e modelli locali: uscita in v0.2.0-beta.2, con strumenti nostri
(`backend/sofia/websearch.py`: DuckDuckGo senza chiave oppure SearXNG). Provata con ricerche vere.

Possibili passi successivi:
- impostare la lunghezza del contesto di Ollama dalla procedura guidata (API nativa, `num_ctx`);
- se DuckDuckGo inizia a bloccare le ricerche automatiche: aggiungere un motore con chiave (es. Brave Search API).

## Umore e persone di casa

Scritto il 17 dicembre 2026. Provato solo a pezzi:
- la voce con due voci sintetiche di Piper, ben distinte (somiglianza 0,63-0,80 per la stessa voce, sotto 0,25
  tra voci diverse);
- i volti con impronte finte;
- la webcam si apre, ma senza nessuno davanti.

Da provare davvero:
- conversazioni vere con voci vere di casa: la soglia `family.voice_threshold` (0,5) forse va ritoccata;
- la webcam con persone vere: la soglia `face_threshold` (0,4), le luci, gli occhiali;
- il pacchetto PyInstaller con OpenCV (`cv2` aggiunto allo spec), su Linux e Windows;
- quanto spesso saluta di sua iniziativa e se è piacevole o invadente.


Possibili passi successivi: carattere di base sceglibile (allegra, timida, sarcastica…) e un pulsante "azzera
umore" nella procedura guidata; voce un po' più lenta quando è stanca; persone di casa condivise con la rete di
sofIA.

## Chiosco (NUC) e Spotify

Scritto il 17 dicembre 2026, edizione a parte (pacchetto `sofia-chiosco`, tag `chiosco-v…`). Provato solo a
pezzi: gli strumenti del backend, Spotify con API finte (due account, chi parla, cambio di account, accesso
PKCE con un finto ritorno), l'avvio dei dispositivi con un finto spotifyd. La finestra del chiosco non è mai
stata vista e lo script non è mai stato eseguito.

Da provare sul NUC (Debian 13 senza desktop):
- `installa_chiosco.sh`: cage parte all'accensione, Electron sotto Wayland, il tocco, l'audio di PipeWire;
- il pannello: calendario, pagine web, la × e il tocco su di lei per chiudere;
- la musica da YouTube (mpv, yt-dlp, deno) e la barra del brano;
- Spotify: l'app su developer.spotify.com, «collega il mio Spotify» nel pannello, i dispositivi «sofIA (nome)»
  di spotifyd scelti dal telefono, due account con voci diverse, la musica abbassata mentre parla;
- l'aggiornamento notturno (`sofia-chiosco-aggiorna --aggiorna`);
- la cancellazione dell'eco di PipeWire (`60-sofia-eco.conf`): con un microfono USB vero e la musica alta,
  sofIA sente il suo nome? Se il microfono non viene preso o sente poco, provare `node.passive = false` o un
  volume di ingresso diverso (`wpctl set-volume`).
  Il microfono interno del NUC8 satura con il guadagno di Debian (Capture +30 dB e boost +12 dB): sul NUC il
  volume della sorgente ALSA è stato abbassato a mano a -12 dB (`pactl set-source-volume … -12dB`, circa +20 dB
  in Capture). Con un microfono USB va rifatta la misura.
Sul PC: Spotify con l'app desktop come dispositivo.

## Altro

- Provare le pre-release su un PC Windows vero (finora solo compilazione e controllo automatico
  del backend in CI).
- Firma digitale del setup per Windows (oggi SmartScreen avvisa).
- L'installazione dai sorgenti su questo PC è stata tolta il 15 dicembre 2026 (venv, node_modules,
  modelli, config e chiavi): per lavorare dai sorgenti serve rilanciare `./installa.sh`.
