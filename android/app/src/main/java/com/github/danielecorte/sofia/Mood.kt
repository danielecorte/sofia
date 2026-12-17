package com.github.danielecorte.sofia

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.util.Calendar
import kotlin.math.exp

/**
 * Umore, come backend/sofia/mood.py: energia (ora del giorno e stanchezza), buonumore e affetto per ogni persona.
 * Cambia con il tag di espressione che il modello sceglie già per ogni risposta e con poche regole sul testo:
 * nessuna chiamata in più. Lo stato è in umore.json nella cartella privata dell'app.
 */
class Mood(ctx: Context, gender: String) {
    private val female = gender != "male"
    private val file = File(ctx.filesDir, "umore.json")
    private var cheer = REST_CHEER
    private var fatigue = 0.0
    private var updated = System.currentTimeMillis()
    private val affection = HashMap<String, Double>()
    val lastTalk = HashMap<String, Long>()
    private val lastGreet = HashMap<String, Long>()

    init { load() }

    // ------------------------------------------------------------ salvataggio

    private fun load() {
        val o = runCatching { JSONObject(file.readText()) }.getOrNull() ?: return
        cheer = o.optDouble("cheer", REST_CHEER).coerceIn(-1.0, 1.0)
        fatigue = o.optDouble("fatigue", 0.0).coerceIn(0.0, 1.0)
        updated = o.optLong("updated", System.currentTimeMillis())
        o.optJSONObject("affection")?.let { a -> a.keys().forEach { affection[it] = a.getDouble(it).coerceIn(0.0, 1.0) } }
        o.optJSONObject("last_talk")?.let { a -> a.keys().forEach { lastTalk[it] = a.getLong(it) } }
        o.optJSONObject("last_greet")?.let { a -> a.keys().forEach { lastGreet[it] = a.getLong(it) } }
        advance()
    }

    private fun save() {
        val o = JSONObject().put("cheer", cheer).put("fatigue", fatigue).put("updated", updated)
            .put("affection", JSONObject(affection as Map<*, *>))
            .put("last_talk", JSONObject(lastTalk as Map<*, *>))
            .put("last_greet", JSONObject(lastGreet as Map<*, *>))
        runCatching {
            val tmp = File(file.path + ".tmp")
            tmp.writeText(o.toString())
            tmp.renameTo(file)
        }.onFailure { Log.w(TAG, "salvataggio", it) }
    }

    // ------------------------------------------------------------ tempo

    /** Fa passare il tempo dall'ultimo aggiornamento: tutto torna piano verso il riposo. */
    private fun advance() {
        val now = System.currentTimeMillis()
        val hours = ((now - updated) / 3_600_000.0).coerceAtLeast(0.0)
        updated = now
        if (hours <= 0) return
        cheer = REST_CHEER + (cheer - REST_CHEER) * exp(-hours / CHEER_HOURS)
        fatigue *= exp(-hours / FATIGUE_HOURS)
        val k = exp(-hours / (AFFECTION_DAYS * 24))
        for ((p, a) in affection) if (a > START_AFFECTION) affection[p] = START_AFFECTION + (a - START_AFFECTION) * k
    }

    private val energy: Double
        get() {
            val c = Calendar.getInstance()
            val h = c.get(Calendar.HOUR_OF_DAY) + c.get(Calendar.MINUTE) / 60.0
            var target = 0.5
            for (i in 0 until CURVE.size - 1) {
                val (h0, e0) = CURVE[i]
                val (h1, e1) = CURVE[i + 1]
                if (h in h0..h1) { target = e0 + (e1 - e0) * (h - h0) / (h1 - h0); break }
            }
            return (target - fatigue).coerceIn(0.05, 1.0)
        }

    // ------------------------------------------------------------ eventi

    @Synchronized fun onEmotion(emotion: String) {
        val (dc, de) = EFFECT[emotion] ?: return
        advance()
        cheer = (cheer + dc).coerceIn(-1.0, 1.0)
        fatigue = (fatigue - de).coerceIn(0.0, 0.6)
    }

    @Synchronized fun onUserText(text: String, person: String) {
        val words = " ${normalizeWords(text)} "
        advance()
        if (RUDE.any { " $it " in words }) {
            cheer = (cheer - 0.25).coerceIn(-1.0, 1.0); addAffection(person, -0.04)
        } else if (KIND.any { " $it " in words }) {
            cheer = (cheer + 0.08).coerceIn(-1.0, 1.0); addAffection(person, 0.015)
        }
    }

    @Synchronized fun onTurn(person: String, toolsUsed: Int, failed: Boolean) {
        advance()
        fatigue = (fatigue + 0.015 + 0.01 * minOf(toolsUsed, 4)).coerceIn(0.0, 0.6)
        if (failed) cheer = (cheer - 0.06).coerceIn(-1.0, 1.0)
        addAffection(person, 0.004)
        lastTalk[person] = System.currentTimeMillis()
        save()
    }

    @Synchronized fun onGreet(person: String) { lastGreet[person] = System.currentTimeMillis(); save() }

    @Synchronized fun forget(person: String) {
        affection.remove(person); lastTalk.remove(person); lastGreet.remove(person); save()
    }

    private fun addAffection(person: String, delta: Double) {
        affection[person] = ((affection[person] ?: START_AFFECTION) + delta).coerceIn(0.0, 1.0)
    }

    // ------------------------------------------------------------ lettura

    fun affectionFor(person: String) = affection[person] ?: START_AFFECTION

    /** Ore dall'ultima conversazione (o dall'ultimo saluto) con questa persona; null se mai. */
    @Synchronized fun hoursSince(person: String): Double? {
        val last = maxOf(lastTalk[person] ?: 0L, lastGreet[person] ?: 0L)
        return if (last == 0L) null else (System.currentTimeMillis() - last) / 3_600_000.0
    }

    @Synchronized fun uiState(person: String): JSONObject {
        advance()
        return JSONObject().put("type", "mood").put("energy", energy).put("cheer", cheer).put("affection", affectionFor(person))
    }

    private fun g(f: String, m: String) = if (female) f else m

    /** Una riga per il modello: come si sente adesso e quanto è affezionata a chi le parla. */
    @Synchronized fun describe(person: String, name: String): String {
        advance()
        val e = energy; val c = cheer; val a = affectionFor(person)
        val en = when { e < 0.3 -> g("stanca", "stanco"); e < 0.5 -> g("un po' stanca", "un po' stanco"); e < 0.75 -> ""; else -> "piena di energia" }
        val ch = when {
            c < -0.4 -> "di cattivo umore"; c < -0.1 -> "un po' giù"; c < 0.2 -> g("tranquilla", "tranquillo")
            c < 0.55 -> "di buonumore"; else -> g("molto allegra", "molto allegro")
        }
        var line = "Come ti senti adesso: ${listOf(en, ch).filter { it.isNotEmpty() }.joinToString(" e ")}."
        val who = name.ifBlank { "chi ti parla" }
        line += when {
            a < 0.2 -> " Con $who sei ancora un po' ${g("distaccata", "distaccato")}."
            a >= 0.7 -> " A $who sei molto ${g("affezionata", "affezionato")}."
            a >= 0.45 -> " A $who sei ${g("affezionata", "affezionato")}."
            else -> ""
        }
        return line
    }

    companion object {
        private const val TAG = "SofiaUmore"
        private const val REST_CHEER = 0.25
        private const val CHEER_HOURS = 2.0
        private const val FATIGUE_HOURS = 1.0
        private const val START_AFFECTION = 0.3
        private const val AFFECTION_DAYS = 60.0
        private val CURVE = listOf(0.0 to 0.2, 6.0 to 0.3, 9.0 to 0.8, 13.0 to 0.65, 16.0 to 0.8, 20.0 to 0.65, 23.0 to 0.35, 24.0 to 0.2)
        private val EFFECT = mapOf(
            "happy" to (0.08 to 0.03), "sad" to (-0.08 to -0.03), "angry" to (-0.12 to 0.02),
            "surprised" to (0.02 to 0.05), "relaxed" to (0.03 to -0.02), "neutral" to (0.0 to 0.0),
        )
        private val KIND = listOf(
            "grazie", "brava", "bravo", "bravissima", "bravissimo", "ti voglio bene", "sei fantastica", "sei fantastico",
            "sei forte", "sei simpatica", "sei simpatico", "ti adoro", "sei gentile", "sei carina", "sei carino",
            "sei la migliore", "sei il migliore", "ottimo lavoro", "perfetto",
        )
        private val RUDE = listOf(
            "stupida", "stupido", "idiota", "cretina", "cretino", "scema", "scemo", "deficiente", "inutile",
            "stai zitta", "stai zitto", "fai schifo", "vaffanculo", "cogliona", "coglione",
        )

        fun prompt(gender: String): String {
            val f = gender != "male"
            return "\n\nUmore e carattere:\n" +
                "- Hai un umore che cambia nel tempo: nel contesto di ogni turno trovi come ti senti adesso e quanto sei " +
                "${if (f) "affezionata" else "affezionato"} a chi ti parla.\n" +
                "- Lascia che si senta nel tono e nella scelta delle parole (più vivace o più pacata, più calorosa o più " +
                "riservata), senza nominarlo se non te lo chiedono.\n" +
                "- Anche ${if (f) "stanca" else "stanco"} o di cattivo umore aiuti sempre per bene: non rifiutare mai e non essere scortese.\n" +
                "- Scegli il tag dell'espressione con sincerità: fa parte del tuo umore."
        }
    }
}
