package com.github.danielecorte.sofia

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Persone di casa, come backend/sofia/family.py ma solo dal volto: sul tablet ascolta il riconoscimento vocale di
 * Android, che non dà l'audio, quindi l'impronta della voce non c'è. Chi parla è la persona davanti alla fotocamera.
 * In famiglia.json (cartella privata dell'app) ci sono solo nomi e impronte numeriche dei volti, niente foto.
 */
class Family(private val ctx: Context, settings: Settings, private val events: (JSONObject) -> Unit) {
    class Person(val id: String, var name: String, val since: Long, val face: MutableList<FloatArray>, var lastFaceAdd: Long = 0)
    class Stranger(val id: String, val faces: MutableList<FloatArray>, val first: Long, var last: Long,
                   var frames: Int = 1, var nearKnown: Float = 0f, var announced: Boolean = false)

    private val file = File(ctx.filesDir, "famiglia.json")
    private val people = ArrayList<Person>()
    private val seen = HashMap<String, Long>()
    private val strangers = ArrayList<Stranger>()
    @Volatile private var faceId: FaceId? = null
    @Volatile private var closed = false
    /** Tiene insieme l'uso del modello (thread della fotocamera) e la sua chiusura: mai `look` su un modello chiuso. */
    private val faceLock = Any()
    private var preparer: Thread? = null
    @Volatile private var downloadCall: okhttp3.Call? = null
    private var lastFrame = 0L
    private var lastSave = 0L
    val owner = cleanName(settings.userName)

    var current: Person? = null; private set
    var currentNew = false; private set
    private var currentStranger: Stranger? = null
    private var currentAt = 0L
    private var askedAt = 0L

    init {
        load()
        preparer = Thread({ prepare() }, "sofia-volti").apply { isDaemon = true; start() }
    }

    /** Scarica (la prima volta) il modello SFace e prepara il riconoscimento. */
    private fun prepare() {
        val dest = File(ctx.filesDir, "ml/face_recognition_sface_2021dec.onnx")
        // Con una rete lenta o che si blocca il download riprende da dove era arrivato, e riprova finché sofIA è accesa.
        var wait = 30_000L
        while (!closed) {
            try {
                if (!dest.exists()) download(dest)
                val id = FaceId(ctx, dest)
                synchronized(faceLock) { if (closed) id.close() else faceId = id }
                Log.i(TAG, "riconoscimento dei volti pronto")
                return
            } catch (e: Exception) {
                if (closed) return
                Log.w(TAG, "modello dei volti non ancora disponibile, riprovo tra ${wait / 1000} s", e)
                if (dest.exists() && e !is java.io.IOException) dest.delete()   // file rovinato: si riscarica
            }
            try { Thread.sleep(wait) } catch (_: InterruptedException) { return }
            wait = (wait * 2).coerceAtMost(15 * 60_000L)
        }
    }

    private fun download(dest: File) {
        dest.parentFile?.mkdirs()
        val tmp = File(dest.path + ".part")
        val from = tmp.length()
        Log.i(TAG, "scarico il modello dei volti" + if (from > 0) " (riprendo da ${from / 1024} KB)" else "")
        val http = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.MINUTES)
            .build()
        val req = Request.Builder().url(FaceId.SFACE_URL).apply { if (from > 0) header("Range", "bytes=$from-") }.build()
        val call = http.newCall(req).also { downloadCall = it }
        if (closed) call.cancel()
        call.execute().use { r ->
            if (r.code == 416) { tmp.delete(); throw java.io.IOException("download da rifare da capo") }
            if (!r.isSuccessful) throw java.io.IOException("HTTP ${r.code}")
            val append = from > 0 && r.code == 206
            r.body!!.byteStream().use { input -> java.io.FileOutputStream(tmp, append).use { input.copyTo(it) } }
        }
        if (!tmp.renameTo(dest)) throw java.io.IOException("non riesco a salvare ${dest.name}")
    }

    fun close() {
        closed = true
        downloadCall?.cancel()
        preparer?.interrupt()
        synchronized(faceLock) { faceId?.close(); faceId = null }
        synchronized(this) { save() }
    }

    // ------------------------------------------------------------ salvataggio

    private fun load() {
        val arr = runCatching { JSONObject(file.readText()).getJSONArray("people") }.getOrNull() ?: return
        for (i in 0 until arr.length()) runCatching {
            val p = arr.getJSONObject(i)
            val faces = p.getJSONArray("face")
            people += Person(p.getString("id"), p.getString("name"), p.optLong("since"),
                MutableList(faces.length()) { j -> faces.getJSONArray(j).let { a -> FloatArray(a.length()) { a.getDouble(it).toFloat() } } })
        }
    }

    private fun save() {
        val arr = JSONArray()
        for (p in people) arr.put(JSONObject().put("id", p.id).put("name", p.name).put("since", p.since)
            .put("face", JSONArray().apply { p.face.forEach { f -> put(JSONArray().apply { f.forEach { put(it.toDouble()) } }) } }))
        runCatching {
            val tmp = File(file.path + ".tmp")
            tmp.writeText(JSONObject().put("people", arr).toString())
            tmp.renameTo(file)
        }.onFailure { Log.w(TAG, "salvataggio", it) }
        lastSave = System.currentTimeMillis()
    }

    // ------------------------------------------------------------ fotocamera

    /** Un fotogramma con una persona (thread della fotocamera): al massimo uno al secondo. */
    fun onFrame(frame: () -> Bitmap) {
        val now = System.currentTimeMillis()
        if (faceId == null || now - lastFrame < 1000) return
        lastFrame = now
        val faces = synchronized(faceLock) { faceId?.look(frame()) } ?: return
        onFaces(faces)
    }

    @Synchronized private fun onFaces(faces: List<FloatArray>) {
        val now = System.currentTimeMillis()
        var changed = false
        for (emb in faces) {
            val (p, score) = best(emb)
            if (p != null && score >= THRESHOLD) {
                if (now - (seen[p.id] ?: 0L) > AWAY_MS) events(JSONObject().put("type", "person_arrived").put("id", p.id))
                seen[p.id] = now
                val wait = if (p.face.size < 5) 60_000L else 600_000L // impara il volto in luci e pose diverse
                if (score < 0.75f && now - p.lastFaceAdd > wait) {
                    p.face += emb
                    while (p.face.size > MAX_FACE) p.face.removeAt(0)
                    p.lastFaceAdd = now
                    changed = true
                }
                continue
            }
            var s = strangers.maxByOrNull { score(emb, it.faces) }
            if (s == null || score(emb, s.faces) < THRESHOLD) {
                s = Stranger(UUID.randomUUID().toString().take(8), mutableListOf(emb), now, now)
                strangers += s
            } else {
                s.frames++
                s.last = now
                if (s.faces.size < 10 && s.faces.maxOf { dot(it, emb) } < 0.85f) s.faces += emb
            }
            s.nearKnown = maxOf(s.nearKnown, score)
            // Un volto nuovo, visto bene per qualche secondo e diverso da tutti: chiede chi è.
            if (!s.announced && s.frames >= 3 && now - s.first >= 2000 && s.nearKnown < THRESHOLD - 0.08f) {
                s.announced = true
                events(JSONObject().put("type", "stranger").put("id", s.id))
            }
        }
        strangers.removeAll { now - it.last > 600_000 }
        if (changed && now - lastSave > 300_000) save()
    }

    private fun dot(a: FloatArray, b: FloatArray): Float { var s = 0f; for (i in a.indices) s += a[i] * b[i]; return s }

    /** Somiglianza con una persona: media delle 3 impronte più vicine. */
    private fun score(emb: FloatArray, samples: List<FloatArray>): Float =
        if (samples.isEmpty()) -1f else samples.map { dot(it, emb) }.sortedDescending().take(3).average().toFloat()

    private fun best(emb: FloatArray): Pair<Person?, Float> =
        people.map { it to score(emb, it.face) }.maxByOrNull { it.second } ?: (null to -1f)

    private fun visible(): Pair<List<Person>, List<Stranger>> {
        val now = System.currentTimeMillis()
        return people.filter { now - (seen[it.id] ?: 0L) < VISIBLE_MS } to strangers.filter { now - it.last < VISIBLE_MS }
    }

    @Synchronized fun strangerVisible(id: String) = visible().second.any { it.id == id }

    // ------------------------------------------------------------ chi parla

    /** Chi ha appena parlato: la persona davanti alla fotocamera, se è una sola; se no chi parlava poco fa. */
    @Synchronized fun identify() {
        val now = System.currentTimeMillis()
        val (ps, ss) = visible()
        val sameTalk = now - currentAt < SAME_TALK_MS
        when {
            ps.size == 1 && ss.isEmpty() -> set(ps[0], false, null)
            ss.size == 1 && ps.isEmpty() -> set(null, true, ss[0])
            sameTalk && (current != null || currentNew) -> set(current, currentNew, currentStranger)
            else -> set(null, false, null)
        }
    }

    private fun set(p: Person?, new: Boolean, s: Stranger?) {
        current = p; currentNew = new; currentStranger = s; currentAt = System.currentTimeMillis()
    }

    @Synchronized fun setCurrent(personId: String = "", strangerId: String = "") {
        val p = people.firstOrNull { it.id == personId }
        val s = strangers.firstOrNull { it.id == strangerId }
        set(p, p == null && s != null, s)
    }

    val personKey: String get() = current?.id ?: ""
    val personName: String get() = current?.name ?: ""
    @Synchronized fun nameOf(id: String) = people.firstOrNull { it.id == id }?.name ?: ""
    @Synchronized fun find(name: String) = cleanName(name).lowercase().let { k -> people.firstOrNull { it.name.lowercase() == k } }
    fun ownerUnknown() = owner.isNotBlank() && find(owner) == null

    // ------------------------------------------------------------ strumenti

    @Synchronized fun remember(rawName: String): String {
        val name = cleanName(rawName)
        if (name.isBlank() || name.split(" ").size > 4) return "Nome non valido: serve il nome della persona (es. «Marco»)."
        var p = find(name)
        val created = p == null
        if (p == null) p = Person(UUID.randomUUID().toString().take(8), name, System.currentTimeMillis(), mutableListOf()).also { people += it }
        val s = currentStranger ?: visible().second.singleOrNull()
        val faces = s?.faces?.size ?: 0
        if (s != null) {
            p.face += s.faces
            while (p.face.size > MAX_FACE) p.face.removeAt(0)
            strangers.remove(s)
            seen[p.id] = System.currentTimeMillis()
        }
        set(p, false, null)
        save()
        return when {
            created && p.face.isEmpty() -> "Ho segnato $name, ma non ho visto il suo volto: imparerò a riconoscere $name quando sarà davanti alla fotocamera."
            created -> "Ho conosciuto $name: da ora so riconoscere $name dal volto."
            faces > 0 -> "Ok, era $name: ho aggiornato l'impronta del volto di $name."
            else -> "Ok, era $name."
        }
    }

    @Synchronized fun forget(name: String): Pair<String, String?> {
        val p = find(name) ?: return "Non conosco nessuno che si chiama ${cleanName(name)}." to null
        people.remove(p); seen.remove(p.id)
        if (current === p) set(null, false, null)
        save()
        return "Ho dimenticato ${p.name}: impronte del volto cancellate." to p.id
    }

    // ------------------------------------------------------------ per il modello

    @Synchronized fun describe(): String {
        val lines = ArrayList<String>()
        val p = current
        if (p != null) lines += "Chi ti parla: ${p.name}."
        else if (currentNew) {
            var line = "Chi ti parla: una persona che non conosci ancora."
            line += when {
                ownerUnknown() -> " Potrebbe essere $owner, che ti ha installata: chiediglielo, e se è lui o lei usa remember_person."
                System.currentTimeMillis() - askedAt > ASK_AGAIN_MS -> {
                    askedAt = System.currentTimeMillis()
                    " Dopo averle risposto chiedile come si chiama; quando te lo dice usa remember_person."
                }
                else -> " Le hai già chiesto il nome: non insistere."
            }
            lines += line
        }
        if (faceId != null) {
            val (ps, ss) = visible()
            val names = ps.map { it.name }.toMutableList()
            if (ss.isNotEmpty()) names += if (ss.size == 1) "una persona che non conosci" else "${ss.size} persone che non conosci"
            lines += "Davanti alla fotocamera: ${names.joinToString(", ").ifEmpty { "nessuno" }}."
        }
        lines += "Persone di casa che conosci: ${people.joinToString(", ") { it.name }.ifEmpty { "nessuna, per ora" }}."
        return lines.joinToString(" ")
    }

    companion object {
        private const val TAG = "SofiaFamiglia"
        private const val THRESHOLD = 0.4f
        private const val MAX_FACE = 15
        private const val VISIBLE_MS = 4_000L
        private const val AWAY_MS = 300_000L
        private const val SAME_TALK_MS = 90_000L
        private const val ASK_AGAIN_MS = 1_800_000L

        fun cleanName(name: String): String = name.replace(Regex("[^\\p{L}\\p{N}' -]"), " ").trim()
            .split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ") { it.replaceFirstChar(Char::uppercase) }.take(40)

        const val PROMPT = "\n\nPersone di casa (riconosci i volti dalla fotocamera, tutto sul tablet):\n" +
            "- Nel contesto di ogni turno trovi chi ti parla, chi vedi dalla fotocamera e chi conosci. Chiama le persone per " +
            "nome ogni tanto, con naturalezza.\n" +
            "- Se il contesto dice che chi ti parla non lo conosci, fai come indica (di solito: rispondi e poi chiedi il nome). " +
            "Appena ti dice come si chiama usa remember_person.\n" +
            "- Se qualcuno ti corregge («non sono Marco, sono Luca») usa remember_person col nome giusto.\n" +
            "- Se nel contesto non c'è scritto chi parla, non tirare a indovinare il nome.\n" +
            "- Usa forget_person solo se te lo chiedono."
    }
}
