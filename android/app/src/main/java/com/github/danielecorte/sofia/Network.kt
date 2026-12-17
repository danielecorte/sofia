package com.github.danielecorte.sofia

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Log
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.math.abs

/** Un documento condiviso con le altre sofIA: creato qui o copiato da un'altra. */
data class SharedDoc(
    val id: String, val name: String, val path: String, val created: Long, val size: Long,
    val origin: String, val originName: String,
) {
    val file get() = File(path)
    fun toJson(withPath: Boolean = true) = JSONObject().put("id", id).put("name", name).put("created", created)
        .put("size", size).put("origin", origin).put("origin_name", originName).apply { if (withPath) put("path", path) }
}

/** Una sofIA sentita in rete. */
data class Peer(val id: String, val name: String, val device: String, val host: String, val port: Int, val seen: Long)

/**
 * Rete di sofIA: le sofIA di casa (questo tablet, i PC) si trovano con un annuncio UDP, si scambiano i documenti che
 * creano e si mandano messaggi da leggere a voce. Stesso protocollo del desktop (backend/sofia/network.py): annunci e
 * richieste firmati con HMAC-SHA256 da una chiave ricavata dal «codice della casa», che non viaggia mai.
 */
class Network(private val ctx: Context, private val settings: Settings, private val announce: (String) -> Unit) {
    val id: String = settings.networkId
    val name: String = settings.networkName
    private val key = deriveKey(settings.networkCode)
    private val peers = ConcurrentHashMap<String, Peer>()
    private val http = OkHttpClient.Builder().connectTimeout(5, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
    private val pool = Executors.newCachedThreadPool()
    private val docsFile = File(ctx.filesDir, "condivisi.json")
    private val receivedDir = File(ctx.filesDir, "documenti_rete")
    private val docsLock = Any()
    private val syncNow = Object()
    @Volatile private var running = false
    private var server: ServerSocket? = null
    private var beaconSocket: DatagramSocket? = null
    private var multicastLock: WifiManager.MulticastLock? = null

    fun start() {
        running = true
        // Senza questo molti tablet scartano i pacchetti broadcast quando lo schermo è spento.
        multicastLock = (ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
            .createMulticastLock("sofia-rete").apply { setReferenceCounted(false); acquire() }
        thread("rete-http") { serve() }
        thread("rete-annunci") { beaconOut() }
        thread("rete-ascolto") { beaconIn() }
        thread("rete-copie") { syncLoop() }
        current = this
        Log.i(TAG, "«$name» in rete")
    }

    fun stop() {
        running = false
        if (current === this) current = null
        runCatching { server?.close() }
        runCatching { beaconSocket?.close() }
        runCatching { multicastLock?.release() }
        pool.shutdownNow()
    }

    private fun thread(name: String, body: () -> Unit) = Thread({
        try { body() } catch (e: Exception) { if (running) Log.w(TAG, name, e) }
    }, name).apply { isDaemon = true; start() }

    // -------------------------------------------------------------- annunci

    private fun beaconOut() {
        DatagramSocket().use { s ->
            s.broadcast = true
            val target = InetAddress.getByName("255.255.255.255")
            while (running) {
                val ts = (System.currentTimeMillis() / 1000).toString()
                val b = JSONObject().put("sofia", 1).put("id", id).put("name", name).put("device", "tablet")
                    .put("port", HTTP_PORT).put("ts", ts).put("sig", sign("beacon|$id|$name|$HTTP_PORT|$ts"))
                    .toString().toByteArray()
                runCatching { s.send(DatagramPacket(b, b.size, target, BEACON_PORT)) }
                    .onFailure { Log.d(TAG, "annuncio non inviato: ${it.message}") }
                try { Thread.sleep(20_000) } catch (e: InterruptedException) { return }
            }
        }
    }

    private fun beaconIn() {
        val s = DatagramSocket(null).apply { reuseAddress = true; bind(InetSocketAddress(BEACON_PORT)) }
        beaconSocket = s
        val buf = ByteArray(4096)
        while (running) {
            val p = DatagramPacket(buf, buf.size)
            try { s.receive(p) } catch (e: Exception) { if (!running) return else continue }
            runCatching { onBeacon(JSONObject(String(p.data, 0, p.length)), p.address.hostAddress ?: return@runCatching) }
        }
    }

    private fun onBeacon(b: JSONObject, host: String) {
        val pid = b.optString("id")
        if (b.optInt("sofia") != 1 || pid == id || pid.isBlank()) return
        val ts = b.optString("ts")
        val expected = sign("beacon|$pid|${b.optString("name")}|${b.optInt("port")}|$ts")
        val fresh = ts.toLongOrNull()?.let { abs(System.currentTimeMillis() / 1000 - it) <= SKEW_S } ?: false
        if (!MessageDigest.isEqual(expected.toByteArray(), b.optString("sig").toByteArray()) || !fresh) return
        val isNew = !peers.containsKey(pid)
        peers[pid] = Peer(pid, b.optString("name"), b.optString("device"), host, b.optInt("port", HTTP_PORT), System.currentTimeMillis())
        if (isNew) {
            Log.i(TAG, "trovata «${b.optString("name")}» ($host)")
            synchronized(syncNow) { syncNow.notifyAll() }
        }
    }

    /** Le sofIA sentite negli ultimi 90 secondi. */
    fun peers(): List<Peer> = peers.values.filter { System.currentTimeMillis() - it.seen < 90_000 }

    fun findPeer(who: String): Peer? {
        val w = who.trim().lowercase()
        val all = peers()
        return all.firstOrNull { it.name.lowercase() == w }
            ?: all.firstOrNull { w.isNotEmpty() && (w in it.name.lowercase() || w in it.device.lowercase() || it.name.lowercase() in w) }
    }

    // -------------------------------------------------------------- richieste verso le altre

    private fun call(peer: Peer, method: String, path: String, body: ByteArray = ByteArray(0)): ByteArray {
        val ts = (System.currentTimeMillis() / 1000).toString()
        val req = Request.Builder().url("http://${peer.host}:${peer.port}$path")
            .header("X-Sofia-Id", id).header("X-Sofia-Ts", ts)
            .header("X-Sofia-Sig", requestSig(method, path, ts, body))
            .method(method, if (method == "POST") body.toRequestBody("application/json".toMediaType()) else null)
            .build()
        http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw IllegalStateException("«${peer.name}» ha risposto ${r.code}")
            return r.body?.bytes() ?: ByteArray(0)
        }
    }

    fun sendMessage(peer: Peer, text: String) {
        call(peer, "POST", "/v1/announce", JSONObject().put("from", name).put("text", text).toString().toByteArray())
    }

    // -------------------------------------------------------------- documenti

    fun documents(): List<SharedDoc> = synchronized(docsLock) { load() }.filter { it.file.isFile }.sortedByDescending { it.created }

    private fun load(): MutableList<SharedDoc> = runCatching {
        val a = JSONArray(docsFile.readText())
        MutableList(a.length()) { i ->
            val o = a.getJSONObject(i)
            SharedDoc(o.getString("id"), o.getString("name"), o.getString("path"), o.optLong("created"), o.optLong("size"),
                o.optString("origin"), o.optString("origin_name"))
        }
    }.getOrElse { mutableListOf() }

    /** Aggiunge un documento all'elenco dei condivisi (o lo aggiorna, se c'è già lo stesso file). */
    fun addDocument(file: File, docId: String? = null, origin: String? = null, originName: String? = null, created: Long? = null): SharedDoc =
        synchronized(docsLock) {
            val docs = load().filterNot { it.path == file.absolutePath || it.id == docId }.toMutableList()
            val d = SharedDoc(docId ?: UUID.randomUUID().toString().replace("-", ""), file.name, file.absolutePath,
                created ?: System.currentTimeMillis(), file.length(), origin ?: id, originName ?: name)
            docs += d
            docsFile.writeText(JSONArray(docs.map { it.toJson() }).toString())
            d
        }

    private fun syncLoop() {
        while (running) {
            try {
                synchronized(syncNow) { syncNow.wait(120_000) }
                sync()
            } catch (e: InterruptedException) {
                return
            } catch (e: Exception) {
                Log.w(TAG, "copie", e)
            }
        }
    }

    /** Copia qui i documenti delle altre sofIA accese che ancora non ci sono. */
    @Synchronized
    fun sync(): Int {
        val have = documents().map { it.id }.toMutableSet()
        var copied = 0
        for (peer in peers()) {
            val list = try {
                JSONObject(String(call(peer, "GET", "/v1/documents"))).optJSONArray("documents") ?: continue
            } catch (e: Exception) {
                Log.d(TAG, "«${peer.name}» non risponde: ${e.message}")
                continue
            }
            for (i in 0 until list.length()) {
                val d = list.getJSONObject(i)
                val did = d.optString("id")
                if (did.isBlank() || did in have || d.optString("origin") == id || d.optLong("size") > MAX_DOC) continue
                val data = try { call(peer, "GET", "/v1/documents/$did") } catch (e: Exception) { continue }
                val folder = File(receivedDir, safe(d.optString("origin_name").ifBlank { peer.name })).apply { mkdirs() }
                var dest = File(folder, safe(d.optString("name", "documento")))
                if (dest.exists()) dest = File(folder, "${dest.nameWithoutExtension}-${did.take(6)}.${dest.extension}")
                dest.writeBytes(data)
                addDocument(dest, did, d.optString("origin"), d.optString("origin_name"), d.optLong("created").takeIf { it > 0 })
                have += did
                copied++
                Log.i(TAG, "copiato «${dest.name}» da «${peer.name}»")
            }
        }
        return copied
    }

    // -------------------------------------------------------------- server HTTP (minimo)

    private fun serve() {
        val s = ServerSocket()
        s.reuseAddress = true
        s.bind(InetSocketAddress(HTTP_PORT))
        server = s
        while (running) {
            val c = try { s.accept() } catch (e: Exception) { if (!running) return else continue }
            pool.execute { c.use { runCatching { handle(it) }.onFailure { e -> Log.d(TAG, "richiesta: ${e.message}") } } }
        }
    }

    private fun handle(c: Socket) {
        c.soTimeout = 15_000
        val inp = BufferedInputStream(c.getInputStream())
        val requestLine = readLine(inp)
        val parts = requestLine.split(" ")
        if (parts.size < 2) return
        val method = parts[0]
        val path = parts[1]
        val headers = HashMap<String, String>()
        while (true) {
            val l = readLine(inp)
            if (l.isEmpty()) break
            val i = l.indexOf(':')
            if (i > 0) headers[l.substring(0, i).trim().lowercase()] = l.substring(i + 1).trim()
        }
        val length = (headers["content-length"]?.toIntOrNull() ?: 0).coerceIn(0, 1024 * 1024)
        val body = ByteArray(length)
        var read = 0
        while (read < length) {
            val n = inp.read(body, read, length - read)
            if (n < 0) break
            read += n
        }
        val out = c.getOutputStream()
        fun reply(code: Int, data: ByteArray, type: String = "application/json") {
            val status = mapOf(200 to "OK", 403 to "Forbidden", 404 to "Not Found")[code] ?: "Error"
            out.write("HTTP/1.1 $code $status\r\nContent-Type: $type\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n".toByteArray())
            out.write(data)
            out.flush()
        }
        fun json(code: Int, o: JSONObject) = reply(code, o.toString().toByteArray())

        val ts = headers["x-sofia-ts"].orEmpty()
        val fresh = ts.toLongOrNull()?.let { abs(System.currentTimeMillis() / 1000 - it) <= SKEW_S } ?: false
        val expected = requestSig(method, path, ts, body)
        if (!fresh || !MessageDigest.isEqual(expected.toByteArray(), headers["x-sofia-sig"].orEmpty().toByteArray())) {
            return json(403, JSONObject().put("error", "codice della casa diverso"))
        }
        val docMatch = Regex("/v1/documents/([0-9a-f]{8,64})").matchEntire(path)
        when {
            method == "GET" && path == "/v1/info" -> json(200, JSONObject().put("id", id).put("name", name).put("device", "tablet"))
            method == "GET" && path == "/v1/documents" ->
                json(200, JSONObject().put("documents", JSONArray(documents().map { it.toJson(withPath = false) })))
            method == "GET" && docMatch != null -> {
                val d = documents().firstOrNull { it.id == docMatch.groupValues[1] }
                    ?: return json(404, JSONObject().put("error", "documento non trovato"))
                reply(200, d.file.readBytes(), "application/octet-stream")
            }
            method == "POST" && path == "/v1/announce" -> {
                val m = runCatching { JSONObject(String(body)) }.getOrElse { JSONObject() }
                val text = m.optString("text").split(Regex("\\s+")).joinToString(" ").trim().take(500)
                if (text.isNotEmpty()) announce("Messaggio da ${m.optString("from", "un altro dispositivo").take(40)}: $text")
                json(200, JSONObject().put("ok", true))
            }
            else -> json(404, JSONObject().put("error", "non trovato"))
        }
    }

    private fun readLine(inp: BufferedInputStream): String {
        val sb = StringBuilder()
        while (sb.length < 8192) {
            val b = inp.read()
            if (b < 0 || b == '\n'.code) break
            if (b != '\r'.code) sb.append(b.toChar())
        }
        return sb.toString()
    }

    // -------------------------------------------------------------- firme

    private fun sign(text: String): String = hmac(key, text)

    private fun requestSig(method: String, path: String, ts: String, body: ByteArray) =
        sign("$method\n$path\n$ts\n${hex(MessageDigest.getInstance("SHA-256").digest(body))}")

    companion object {
        private const val TAG = "SofiaRete"
        const val HTTP_PORT = 8766
        const val BEACON_PORT = 8767
        private const val SKEW_S = 300
        private const val MAX_DOC = 25L * 1024 * 1024

        /** La rete in funzione (la avvia il servizio), per gli strumenti. */
        @Volatile var current: Network? = null
            private set

        fun normalizeCode(code: String) = code.replace(Regex("[\\s\\-_]"), "").lowercase()

        fun deriveKey(code: String): ByteArray =
            MessageDigest.getInstance("SHA-256").digest(("sofia-rete|" + normalizeCode(code)).toByteArray())

        fun hmac(key: ByteArray, text: String): String {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(key, "HmacSHA256"))
            return hex(mac.doFinal(text.toByteArray()))
        }

        fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

        fun newCode(): String {
            val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
            val r = java.security.SecureRandom()
            return (0 until 3).joinToString("-") { (0 until 4).map { alphabet[r.nextInt(alphabet.length)] }.joinToString("") }
        }

        fun safe(name: String) = name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]"), "_").trim(' ', '.').take(120).ifBlank { "documento" }
    }
}
