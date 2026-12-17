package com.github.danielecorte.sofia

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Orecchie e voce del telefono.
 * - Ascolto: il riconoscimento vocale di Android (deve girare sul thread principale).
 * - Voce: la sintesi di Android, salvata in WAV e riprodotta dalla scena 3D come sul desktop
 *   (così il labiale segue il volume reale della voce).
 */
class Voice(private val ctx: Context, male: Boolean) {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    @Volatile private var current: CompletableFuture<Result>? = null

    /** Esito di un ascolto: il testo, oppure niente (silenzio, annullato) con l'eventuale errore. */
    data class Result(val text: String?, val error: Int? = null)

    val recognitionAvailable: Boolean get() = SpeechRecognizer.isRecognitionAvailable(ctx)

    // ------------------------------------------------------------------ ascolto

    private fun recognizerIntent(partial: Boolean) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, partial)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "it-IT")
        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
        .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)

    /**
     * Ascolta una frase. Blocca il thread che chiama (mai il principale) finché non c'è un risultato,
     * scade [timeoutMs] o [abort] diventa vero. [onPartial], se c'è, riceve (sul thread principale)
     * il testo riconosciuto fin lì, mentre l'utente sta ancora parlando.
     */
    fun listen(timeoutMs: Long, abort: () -> Boolean = { false }, onPartial: ((String) -> Unit)? = null): Result {
        val fut = CompletableFuture<Result>()
        current = fut
        main.post { start(fut, onPartial) }
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!fut.isDone) {
            if (abort() || System.currentTimeMillis() > deadline) {
                cancel()
                break
            }
            try { fut.get(100, TimeUnit.MILLISECONDS) } catch (_: TimeoutException) {}
        }
        current = null
        return if (fut.isDone) fut.get() else Result(null)
    }

    fun cancel() {
        val fut = current
        main.post {
            recognizer?.cancel()
            fut?.complete(Result(null))
        }
    }

    private fun start(fut: CompletableFuture<Result>, onPartial: ((String) -> Unit)?) {
        if (fut.isDone) return
        val rec = recognizer ?: SpeechRecognizer.createSpeechRecognizer(ctx).also { recognizer = it }
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle?) {
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                fut.complete(Result(text?.ifBlank { null }))
            }
            override fun onError(error: Int) {
                if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_CLIENT) {
                    // Si è incastrato: alla prossima volta se ne crea uno nuovo.
                    recognizer?.destroy(); recognizer = null
                }
                fut.complete(Result(null, error))
            }
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onPartialResults(partialResults: Bundle?) {
                val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!fut.isDone && !text.isNullOrBlank()) onPartial?.invoke(text)
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        try {
            rec.startListening(recognizerIntent(onPartial != null))
        } catch (e: Exception) {
            Log.w(TAG, "startListening", e)
            fut.complete(Result(null, SpeechRecognizer.ERROR_CLIENT))
        }
    }

    // ------------------------------------------------------------------ voce

    private val ttsReady = CompletableFuture<Boolean>()
    private val pending = ConcurrentHashMap<String, CompletableFuture<Boolean>>()
    private val tts: TextToSpeech = TextToSpeech(ctx) { status -> ttsReady.complete(status == TextToSpeech.SUCCESS) }

    init {
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String) {}
            override fun onDone(utteranceId: String) { pending.remove(utteranceId)?.complete(true) }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String) { pending.remove(utteranceId)?.complete(false) }
            override fun onError(utteranceId: String, errorCode: Int) { pending.remove(utteranceId)?.complete(false) }
        })
        ttsReady.thenAccept { ok ->
            if (!ok) return@thenAccept
            tts.language = Locale.ITALIAN
            // Una voce italiana del genere giusto, se il motore lo dice nel nome (es. Google "it-it-x-...").
            val voices = runCatching { tts.voices }.getOrNull().orEmpty().filter { it.locale.language == "it" && !it.isNetworkConnectionRequired }
            val wanted = voices.firstOrNull { v ->
                val n = v.name.lowercase()
                if (male) "male" in n && "female" !in n else "female" in n
            }
            if (wanted != null) tts.voice = wanted
            tts.setPitch(if (male) 0.95f else 1.08f)
        }
    }

    /** Sintetizza [text] in un file WAV e ne restituisce i byte (null se la sintesi non è riuscita). */
    fun synthesize(text: String): ByteArray? {
        if (ttsReady.get(10, TimeUnit.SECONDS) != true) return null
        val id = UUID.randomUUID().toString()
        val file = File(ctx.cacheDir, "tts-$id.wav")
        val done = CompletableFuture<Boolean>()
        pending[id] = done
        val params = Bundle().apply { putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, id) }
        if (tts.synthesizeToFile(text, params, file, id) != TextToSpeech.SUCCESS) { pending.remove(id); return null }
        return try {
            if (done.get(30, TimeUnit.SECONDS)) file.readBytes() else null
        } catch (e: Exception) {
            Log.w(TAG, "sintesi vocale", e); null
        } finally {
            file.delete()
        }
    }

    fun shutdown() {
        main.post { recognizer?.destroy(); recognizer = null }
        tts.shutdown()
    }

    companion object { private const val TAG = "sofia.voice" }
}
