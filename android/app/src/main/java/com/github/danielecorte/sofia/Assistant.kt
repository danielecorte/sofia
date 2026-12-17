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
    private var wakeRequested = false
    @Volatile private var running = true
    @Volatile private var wakeListening = false
    @Volatile var micEnabled = true
    private var state = "idle"

    val voice = Voice(ctx, settings.gender == "male")
    private val toolbox = ToolBox(ctx, settings, ui)
    private var brain: Brain? = null
    private var brainError: String? = null
    private val thread = Thread({ run() }, "sofia-assistente")

    init {
        try {
            brain = Brain.create(settings, toolbox)
        } catch (e: Exception) {
            brainError = e.message
        }
        thread.start()
    }

    fun shutdown() {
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
                }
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
                send(JSONObject().put("type", "emotion").put("name", EMOTIONS[m.groupValues[1].lowercase()]))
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

    private fun converse(text: String) {
        stopRequested.set(false)
        Log.i(TAG, "[tu] $text")
        send(JSONObject().put("type", "user_text").put("text", text))
        setState("thinking")
        val pipeline = SpeechPipeline()
        val b = brain
        try {
            if (b == null) {
                pipeline.feed("[triste] Non posso ancora risponderti: ${brainError ?: "manca la configurazione"}.")
            } else {
                try {
                    b.reply(
                        text,
                        onText = pipeline::feed,
                        ask = { q -> pipeline.drain(); askConfirmation(q) },
                        onTool = { name -> send(JSONObject().put("type", "tool").put("name", name)) },
                        shouldStop = { drainInbox(); stopRequested.get() },
                    )
                } catch (e: Exception) {
                    Log.w(TAG, "cervello", e)
                    pipeline.feed(b.spokenError(e) ?: "[triste] Qualcosa è andato storto: ${e.message ?: e.javaClass.simpleName}.")
                }
            }
        } finally {
            pipeline.flush()
            send(JSONObject().put("type", "assistant_done"))
        }
        waitPlayback()
    }

    /** Una conversazione: la prima frase, poi eventuali seguiti senza dire il nome. */
    private fun conversation(firstText: String? = null) {
        var text = firstText ?: listen(15_000)
        val followUp = settings.followUpSeconds
        while (text != null && running) {
            converse(text)
            if (stopRequested.get() || followUp <= 0 || !micEnabled) break
            text = listen(followUp * 1000L + 4000L)
        }
        setState("idle")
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
