package com.github.danielecorte.sofia

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.speech.SpeechRecognizer
import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.text.Normalizer
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private val EMOTIONS = mapOf(
    "felice" to "happy", "triste" to "sad", "arrabbiata" to "angry", "arrabbiato" to "angry",
    "sorpresa" to "surprised", "sorpreso" to "surprised", "rilassata" to "relaxed", "rilassato" to "relaxed",
    "neutra" to "neutral", "neutro" to "neutral",
)
private val TAG_RE = Regex("\\[(" + EMOTIONS.keys.joinToString("|") + ")\\]", RegexOption.IGNORE_CASE)
private val SENTENCE_END = Regex("(?<=[.!?…:;])\\s+|\\n+")
private val YES = setOf("si", "certo", "conferma", "confermo", "ok", "okay", "vai", "procedi", "esatto", "sicuro", "assolutamente")
private val NO = setOf("no", "annulla", "aspetta", "fermo")

fun normalizeWords(s: String): String = Normalizer.normalize(s.lowercase(), Normalizer.Form.NFD)
    .replace(Regex("\\p{M}+"), "").replace(Regex("[^a-z0-9 ]"), " ").trim().replace(Regex("\\s+"), " ")

private fun cleanForSpeech(text: String): String = TAG_RE.replace(text, "")
    .replace(Regex("[*_#`>|]"), "")
    .replace(Regex("(?m)^\\s*[-•]\\s+"), "")
    .replace(Regex("https?://\\S+"), "il link")
    .split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")

/**
 * Ciclo principale, come backend/sofia/assistant.py: tocco o nome → ascolto → cervello → voce.
 * Gira in un thread suo; parla con la scena 3D tramite [Ui] con gli stessi messaggi del WebSocket desktop.
 */
class Assistant(ctx: Context, private val settings: Settings, private val ui: Ui) {
    private val audio = ctx.getSystemService(AudioManager::class.java)
    private val duckRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener { }
        .build()

    /** Mentre si parla con sofIA la musica (Spotify ecc.) si abbassa, poi torna com'era. */
    private fun <T> ducked(block: () -> T): T {
        audio.requestAudioFocus(duckRequest)
        try { return block() } finally { audio.abandonAudioFocusRequest(duckRequest) }
    }

    interface Ui {
        fun send(msg: JSONObject)
        /** Si riduce a bolla (per lasciar vedere un'altra app). */
        fun minimize()
        fun expand()
        fun onState(state: String)
        /** Apre il fumetto per scegliere la rete Wi-Fi. */
        fun openWifi() {}
        /** Mette lo schermo in standby (schermo nero finché non torna qualcuno). */
        fun standby() {}
        /** Qualcuno l'ha chiamata (nome o tocco): se lo schermo è in standby si riaccende. */
        fun awake() {}
    }

    private val inbox = LinkedBlockingDeque<JSONObject>()
    private val stopRequested = AtomicBoolean(false)
    private val pendingAudio = ConcurrentHashMap<String, Long>() // id -> scadenza di sicurezza
    private val confirmAnswers = ConcurrentHashMap<String, Boolean>()
    private val texts = ArrayDeque<String>()
    private val announcements = ArrayDeque<String>()
    private val spontaneous = ArrayDeque<JSONObject>() // cose che fa di sua iniziativa: saluti, chiedere il nome
    private var wakeRequested = false
    @Volatile private var running = true
    @Volatile private var wakeListening = false
    @Volatile var micEnabled = true
    private var state = "idle"

    val voice = Voice(ctx, settings.gender == "male")
    private val mood: Mood? = if (settings.moodEnabled) Mood(ctx, settings.gender) else null
    /** Persone di casa: serve la fotocamera dello standby. */
    val family: Family? = if (settings.familyEnabled && settings.presenceEnabled) Family(ctx, settings, ::handleMessage) else null
    private var moodSentAt = 0L
    private val toolbox = ToolBox(ctx, settings, ui)
    private var brain: Brain? = null
    private var brainError: String? = null
    private val thread = Thread({ run() }, "sofia-assistente")

    init {
        family?.let { addFamilyTools(it) }
        try {
            brain = Brain.create(settings, toolbox).also { it.extraContext = ::extraContext }
        } catch (e: Exception) {
            brainError = e.message
        }
        thread.start()
    }

    fun shutdown() {
        family?.close()
        running = false
        stopRequested.set(true)
        voice.cancel()
        thread.interrupt()
        voice.shutdown()
    }

    // -------------------------------------------------------------- messaggi dalla scena 3D

    /** Fa dire a sofIA una frase di sua iniziativa (letture degli impegni, avvisi), senza passare dal cervello. */
    fun announce(text: String) = handleMessage(JSONObject().put("type", "announce").put("text", text))

    fun handleMessage(msg: JSONObject) {
        val kind = msg.optString("type")
        // Se sta aspettando il nome, un tocco o un messaggio scritto devono passare subito.
        if (wakeListening && kind in setOf("wake", "text_input", "stop", "announce")) voice.cancel()
        inbox.put(msg)
    }

    private fun drainInbox() {
        while (true) {
            val msg = inbox.poll() ?: return
            when (msg.optString("type")) {
                "playback_done" -> pendingAudio.remove(msg.optString("id"))
                "stop" -> { stopRequested.set(true); pendingAudio.clear(); voice.cancel() }
                "wake" -> wakeRequested = true
                "text_input" -> msg.optString("text").trim().takeIf { it.isNotEmpty() }?.let { texts.addLast(it) }
                "announce" -> msg.optString("text").trim().takeIf { it.isNotEmpty() }?.let { announcements.addLast(it) }
                "confirm_reply" -> confirmAnswers[msg.optString("id")] = msg.optBoolean("ok")
                "hello" -> {
                    send(JSONObject().put("type", "state").put("state", state))
                    send(JSONObject().put("type", "info").put("name", settings.name))
                    brainError?.let { send(JSONObject().put("type", "error").put("message", it)) }
                    sendMood()
                }
                "person_arrived", "stranger" -> if (spontaneous.size < 5) spontaneous.addLast(msg)
            }
        }
    }

    private fun send(msg: JSONObject) = ui.send(msg)

    private fun setState(s: String) {
        state = s
        send(JSONObject().put("type", "state").put("state", s))
        ui.onState(s)
    }

    // -------------------------------------------------------------- voce

    /** Sintetizza una frase e la manda alla scena, che la riproduce (con il labiale). */
    private fun say(text: String) {
        Log.i(TAG, "[lei] $text")
        val wav = voice.synthesize(text) ?: return
        val id = UUID.randomUUID().toString()
        // Durata stimata dal WAV (16 bit mono): serve solo come scadenza di sicurezza.
        val seconds = wav.size / 2 / 22050.0
        pendingAudio[id] = System.currentTimeMillis() + ((seconds + 30) * 1000).toLong()
        if (state != "speaking") setState("speaking")
        send(JSONObject().put("type", "audio").put("id", id).put("text", text)
            .put("wav", Base64.encodeToString(wav, Base64.NO_WRAP)))
    }

    /** Aspetta che la scena abbia finito di riprodurre tutto l'audio. */
    private fun waitPlayback() {
        while (running) {
            drainInbox()
            val now = System.currentTimeMillis()
            pendingAudio.entries.removeIf { it.value < now } // scena scollegata: non bloccarti
            if (pendingAudio.isEmpty()) return
            Thread.sleep(50)
        }
    }

    /** Spezza il testo in streaming in frasi e le sintetizza in un thread separato. */
    private inner class SpeechPipeline {
        private var buffer = ""
        private var first = true
        private val jobs = LinkedBlockingQueue<Any>()
        private val END = Any()
        private val idle = Object()
        @Volatile private var busy = 0
        private val worker = Thread({
            while (true) {
                val job = jobs.take()
                if (job === END) break
                try {
                    if (!stopRequested.get()) say(job as String)
                } catch (e: Exception) {
                    Log.w(TAG, "voce", e)
                } finally {
                    synchronized(idle) { busy--; idle.notifyAll() }
                }
            }
        }, "sofia-voce").also { it.start() }

        fun feed(delta: String) {
            buffer += delta
            TAG_RE.findAll(buffer).forEach { m ->
                val name = EMOTIONS[m.groupValues[1].lowercase()] ?: "neutral"
                send(JSONObject().put("type", "emotion").put("name", name))
                mood?.onEmotion(name)
            }
            buffer = TAG_RE.replace(buffer, "")
            // Non spezzare un tag ancora incompleto ("[feli").
            val open = buffer.lastIndexOf('[')
            val cut = if (open >= 0 && ']' !in buffer.substring(open)) open else buffer.length
            val parts = buffer.substring(0, cut).split(SENTENCE_END)
            if (parts.size <= 1) return
            val rest = parts.last() + buffer.substring(cut)
            var sentence = ""
            for (p in parts.dropLast(1)) {
                sentence = "$sentence $p".trim()
                // La prima frase parte subito; le altre si accorpano se cortissime.
                if (first || sentence.length >= 25) { enqueue(sentence); sentence = "" }
            }
            buffer = if (sentence.isNotEmpty()) "$sentence $rest".trim() else rest
        }

        private fun enqueue(text: String) {
            val clean = cleanForSpeech(text)
            if (clean.isEmpty()) return
            first = false
            synchronized(idle) { busy++ }
            jobs.put(clean)
        }

        /** Pronuncia il testo rimasto e aspetta che tutte le frasi siano state sintetizzate. */
        fun drain() {
            if (buffer.isNotBlank()) enqueue(buffer)
            buffer = ""
            synchronized(idle) { while (busy > 0) idle.wait(200) }
        }

        fun flush() {
            drain()
            jobs.put(END)
            worker.join()
        }
    }

    // -------------------------------------------------------------- conferme

    private fun askConfirmation(question: String): Boolean {
        val id = UUID.randomUUID().toString()
        send(JSONObject().put("type", "confirm").put("id", id).put("question", question))
        say(question)
        waitPlayback()
        setState("listening")
        val result = voice.listen(12_000) { drainInbox(); confirmAnswers.containsKey(id) }
        val ok = confirmAnswers.remove(id) ?: result.text?.let { t ->
            val words = normalizeWords(t).split(" ").toSet()
            words.any { it in YES } && words.none { it in NO }
        } ?: false
        send(JSONObject().put("type", "confirm_done").put("id", id).put("ok", ok))
        setState("thinking")
        return ok
    }

    // -------------------------------------------------------------- conversazione

    private fun listen(timeoutMs: Long): String? {
        setState("listening")
        val r = voice.listen(timeoutMs) { drainInbox(); stopRequested.get() }
        if (r.error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
            send(JSONObject().put("type", "error").put("message", "Non ho il permesso del microfono: aprimi dall'icona sofIA e concedilo."))
        } else if (r.error == SpeechRecognizer.ERROR_NETWORK || r.error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) {
            send(JSONObject().put("type", "error").put("message", "Il riconoscimento vocale non raggiunge internet."))
        }
        return r.text
    }

    /** Un turno: la frase dell'utente oppure, se [spontaneous], un evento a cui reagire di sua iniziativa. */
    private fun converse(text: String, spontaneous: Boolean = false) {
        stopRequested.set(false)
        if (spontaneous) {
            Log.i(TAG, "[iniziativa] $text")
        } else {
            family?.identify()
            Log.i(TAG, "[tu] $text")
            send(JSONObject().put("type", "user_text").put("text", text))
            mood?.onUserText(text, family?.personKey ?: "")
        }
        setState("thinking")
        val pipeline = SpeechPipeline()
        val b = brain
        var toolsUsed = 0
        var failed = false
        try {
            if (b == null) {
                pipeline.feed("[triste] Non posso ancora risponderti: ${brainError ?: "manca la configurazione"}.")
            } else {
                try {
                    b.reply(
                        text,
                        onText = pipeline::feed,
                        ask = { q -> pipeline.drain(); askConfirmation(q) },
                        onTool = { name -> toolsUsed++; send(JSONObject().put("type", "tool").put("name", name)) },
                        shouldStop = { drainInbox(); stopRequested.get() },
                    )
                } catch (e: Exception) {
                    Log.w(TAG, "cervello", e)
                    failed = true
                    pipeline.feed(b.spokenError(e) ?: "[triste] Qualcosa è andato storto: ${e.message ?: e.javaClass.simpleName}.")
                }
            }
        } finally {
            pipeline.flush()
            send(JSONObject().put("type", "assistant_done"))
            // remember_person può aver appena dato un nome a chi parlava: l'affetto va a lui o lei.
            mood?.onTurn(family?.personKey ?: "", toolsUsed, failed)
            sendMood()
        }
        waitPlayback()
    }

    /** Una conversazione: la prima frase (o un evento a cui reagire), poi eventuali seguiti senza dire il nome. */
    private fun conversation(firstText: String? = null, event: String? = null) {
        val followUp = settings.followUpSeconds
        var text = when {
            event != null -> {
                converse(event, spontaneous = true)
                // Dopo un saluto o una domanda lascia il tempo di rispondere, anche se i seguiti sono spenti.
                if (stopRequested.get() || !micEnabled) null else listen(maxOf(followUp, 7) * 1000L + 4000L)
            }
            else -> firstText ?: listen(15_000)
        }
        while (text != null && running) {
            converse(text)
            if (stopRequested.get() || followUp <= 0 || !micEnabled) break
            text = listen(followUp * 1000L + 4000L)
        }
        setState("idle")
    }

    // -------------------------------------------------------------- personalità e persone di casa

    private fun extraContext(): String = listOfNotNull(
        family?.describe(),
        mood?.describe(family?.personKey ?: "", family?.personName ?: ""),
    ).filter { it.isNotBlank() }.joinToString(" ")

    private fun sendMood() {
        val m = mood ?: return
        send(m.uiState(family?.personKey ?: ""))
        moodSentAt = System.currentTimeMillis()
    }

    private fun addFamilyTools(f: Family) {
        val name = JSONObject().put("name", JSONObject().put("type", "string").put("description", "Il nome della persona, es. «Marco»"))
        toolbox.register(Tool(
            "remember_person",
            "Ricorda una persona di casa: associa il nome al volto di chi è davanti alla fotocamera. Usalo quando una " +
                "persona nuova ti dice come si chiama, o quando qualcuno ti corregge sul suo nome.",
            name, listOf("name"),
        ) { a -> f.remember(a.getString("name")) })
        toolbox.register(Tool(
            "forget_person",
            "Dimentica una persona di casa: cancella il nome e le impronte del volto. Solo se te lo chiedono.",
            name, listOf("name"),
            confirm = { a -> "Vuoi davvero che dimentichi ${a.optString("name")}?" },
        ) { a ->
            val (text, id) = f.forget(a.getString("name"))
            if (id != null) mood?.forget(id)
            text
        })
    }

    private fun quietNow(): Boolean {
        val h = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
        return h >= 23 || h < 7
    }

    /** Il prossimo evento a cui reagire di sua iniziativa, già scritto per il modello (o null). */
    private fun nextSpontaneous(): String? {
        val msg = spontaneous.removeFirst()
        val f = family ?: return null
        if (!micEnabled || quietNow()) return null
        val id = msg.optString("id")
        if (msg.optString("type") == "stranger") {
            if (!f.strangerVisible(id)) return null
            f.setCurrent(strangerId = id)
            val hint = if (f.ownerUnknown()) " Potrebbe essere ${f.owner}, che ti ha installata: chiediglielo."
                else " Salutala e chiedile come si chiama, in una frase breve."
            return "(Evento, non è l'utente che scrive: davanti alla fotocamera è comparsa una persona che non hai mai " +
                "visto.$hint Quando ti dice il nome usa remember_person.)"
        }
        val m = mood ?: return null
        if (!settings.proactive) return null
        val hours = m.hoursSince(id) ?: return null
        if (hours < 3) return null
        m.onGreet(id) // anche se poi non saluta: non ritentare a ogni passaggio
        if (Math.random() > 0.35 + m.affectionFor(id)) return null // più affetto, più spesso
        f.setCurrent(personId = id)
        val away = when { hours < 20 -> "da circa ${Math.round(hours)} ore"; hours < 40 -> "da ieri"; else -> "da ${Math.round(hours / 24)} giorni" }
        val who = f.nameOf(id).ifBlank { "L'utente" }
        return "(Evento, non è l'utente che scrive: $who è di nuovo davanti a te e non vi sentite $away. Salutalo di tua " +
            "iniziativa con una frase breve e naturale, come ti senti adesso; non chiedere se ha bisogno di aiuto.)"
    }

    /** Il nome detto all'inizio o alla fine della frase: (trovato, richiesta che resta). */
    private fun matchName(heard: String): Pair<Boolean, String?> {
        val name = normalizeWords(settings.name)
        val words = normalizeWords(heard).split(" ").filter { it.isNotEmpty() }
        fun similar(w: String) = w == name || (name.length >= 4 && levenshtein(w, name) <= 1)
        return when {
            words.isEmpty() -> false to null
            similar(words.first()) -> true to heard.trim().split(Regex("\\s+")).drop(1).joinToString(" ").trim(' ', ',', '.', '!').ifBlank { null }
            similar(words.last()) -> true to heard.trim().split(Regex("\\s+")).dropLast(1).joinToString(" ").trim(' ', ',', '.', '!').ifBlank { null }
            else -> false to null
        }
    }

    private fun levenshtein(a: String, b: String): Int {
        val d = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            var prev = d[0]; d[0] = i
            for (j in 1..b.length) {
                val tmp = d[j]
                d[j] = minOf(d[j] + 1, d[j - 1] + 1, prev + if (a[i - 1] == b[j - 1]) 0 else 1)
                prev = tmp
            }
        }
        return d[b.length]
    }

    private fun run() {
        setState("idle")
        if (!voice.recognitionAvailable) {
            send(JSONObject().put("type", "error").put("message",
                "Su questo telefono non c'è il riconoscimento vocale: puoi scrivermi con un doppio tocco."))
        }
        while (running) {
            try {
                drainInbox()
                if (mood != null && System.currentTimeMillis() - moodSentAt > 60_000) sendMood() // l'energia cambia con l'ora
                when {
                    announcements.isNotEmpty() -> {
                        ui.expand() // se era una bolla torna a tutto schermo per leggere
                        stopRequested.set(false)
                        send(JSONObject().put("type", "emotion").put("name", "happy"))
                        ducked { say(announcements.removeFirst()); waitPlayback() }
                        setState("idle")
                    }
                    texts.isNotEmpty() -> { ducked { converse(texts.removeFirst()) }; setState("idle") }
                    wakeRequested -> { wakeRequested = false; ui.awake(); ducked { conversation() } }
                    spontaneous.isNotEmpty() -> nextSpontaneous()?.let { event ->
                        ui.expand() // se era una bolla torna a tutto schermo
                        ducked { conversation(event = event) }
                    }
                    settings.wakeWord && micEnabled && voice.recognitionAvailable -> {
                        // Ascolto continuo: aspetta il nome ("Sofia, che ore sono?" oppure "Sofia!" e poi la richiesta).
                        // Appena sente il suo nome (anche a metà frase) abbassa musica, podcast e video:
                        // così sente meglio il resto della richiesta e capisce quando hai finito di parlare.
                        wakeListening = true
                        var duckedEarly = false
                        val r = try {
                            voice.listen(60_000, abort = { inbox.isNotEmpty() }) { partial ->
                                if (!duckedEarly && matchName(partial).first) { duckedEarly = true; audio.requestAudioFocus(duckRequest) }
                            }
                        } finally { wakeListening = false }
                        val heard = r.text
                        val found = heard != null && matchName(heard).first
                        if (duckedEarly && !found) audio.abandonAudioFocusRequest(duckRequest)
                        if (heard != null) {
                            val (_, command) = matchName(heard)
                            if (found) {
                                ui.awake()
                                if (command == null) send(JSONObject().put("type", "emotion").put("name", "happy"))
                                ducked { conversation(command) }
                            }
                        } else if (r.error != null && r.error != SpeechRecognizer.ERROR_NO_MATCH &&
                            r.error != SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                            Thread.sleep(1500) // errore vero (rete, occupato): non martellare il riconoscitore
                        }
                    }
                    else -> inbox.poll(200, TimeUnit.MILLISECONDS)?.let { inbox.putFirst(it) }
                }
            } catch (e: InterruptedException) {
                return
            } catch (e: Exception) {
                Log.e(TAG, "ciclo principale", e)
                setState("idle")
                Thread.sleep(500)
            }
        }
    }

    companion object { private const val TAG = "sofia" }
}
