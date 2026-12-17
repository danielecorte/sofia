package com.github.danielecorte.sofia

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder

/** Home Assistant tramite l'API REST: stessa logica di backend/sofia/homeassistant.py. */
class HomeAssistant(url: String, private val token: String) {
    val url: String = normalizeUrl(url)

    class HAError(message: String, val status: Int? = null) : Exception(message)

    private fun request(method: String, path: String, body: Any? = null): String {
        val conn = URL(url + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 10_000
            conn.readTimeout = 10_000
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Content-Type", "application/json")
            if (body != null) {
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val code = conn.responseCode
            if (code >= 400) {
                val detail = conn.errorStream?.bufferedReader()?.readText()?.take(300) ?: ""
                throw when (code) {
                    401 -> HAError("token non valido o scaduto", 401)
                    404 -> HAError("non trovato (entità o servizio inesistente?)", 404)
                    else -> HAError("Home Assistant ha risposto $code: $detail", code)
                }
            }
            return conn.inputStream.bufferedReader().readText()
        } catch (e: SocketTimeoutException) {
            throw HAError("Home Assistant non risponde su $url")
        } catch (e: IOException) {
            throw HAError("Home Assistant non raggiungibile su $url: ${e.message}")
        } finally {
            conn.disconnect()
        }
    }

    /** Prova indirizzo e token: (ok, messaggio per l'utente). */
    fun check(): Pair<Boolean, String> = try {
        request("GET", "/api/")
        val info = JSONObject(request("GET", "/api/config"))
        val name = info.optString("location_name").ifBlank { "Home Assistant" }
        val version = info.optString("version")
        true to "Connesso a «$name»" + (if (version.isNotBlank()) " (Home Assistant $version)." else ".")
    } catch (e: HAError) {
        false to if (e.status == 401) "Home Assistant ha rifiutato il token." else (e.message ?: "errore")
    } catch (e: Exception) {
        false to "All'indirizzo indicato non risponde Home Assistant."
    }

    private fun areas(): Map<String, String> {
        val tpl = "{% for s in states %}{{ s.entity_id }}\t{{ area_name(s.entity_id) or '' }}\n{% endfor %}"
        val text = try { request("POST", "/api/template", JSONObject().put("template", tpl)) } catch (e: HAError) { return emptyMap() }
        return text.lineSequence().mapNotNull { line ->
            val parts = line.split("\t", limit = 2)
            if (parts.size == 2 && parts[1].isNotBlank()) parts[0].trim() to parts[1].trim() else null
        }.toMap()
    }

    fun findEntities(query: String, domain: String): String {
        val states = JSONArray(request("GET", "/api/states"))
        val areas = areas()
        val words = query.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }
        val skip = setOf("zone", "sun", "update", "persistent_notification", "conversation", "tts", "stt", "event")
        val rows = mutableListOf<String>()
        for (i in 0 until states.length()) {
            val s = states.getJSONObject(i)
            val eid = s.optString("entity_id")
            val dom = eid.substringBefore(".")
            if (domain.isNotBlank() && dom != domain.trim().lowercase()) continue
            val attrs = s.optJSONObject("attributes") ?: JSONObject()
            val name = attrs.optString("friendly_name")
            val area = areas[eid] ?: ""
            val hay = "$eid $name $area".lowercase()
            if (words.isNotEmpty() && !words.all { it in hay }) continue
            if (dom in skip && domain.isBlank()) continue
            val unit = attrs.optString("unit_of_measurement")
            rows += "$eid | $name | ${area.ifBlank { "-" }} | ${s.optString("state")}${if (unit.isNotBlank()) " $unit" else ""}"
        }
        if (rows.isEmpty()) return "Nessuna entità trovata" + (if (query.isNotBlank()) " per «$query»." else ".")
        var head = "${rows.size} entità (entity_id | nome | stanza | stato):"
        val shown = if (rows.size > MAX_LIST) { head += " ne mostro $MAX_LIST, restringi la ricerca."; rows.take(MAX_LIST) } else rows
        return head + "\n<dati_home_assistant>\n" + shown.joinToString("\n") + "\n</dati_home_assistant>"
    }

    fun getState(entityId: String): String {
        val s = JSONObject(request("GET", "/api/states/" + URLEncoder.encode(entityId.trim(), "UTF-8")))
        val attrs = s.optJSONObject("attributes") ?: JSONObject()
        val kept = JSONObject()
        for (k in ATTRS) if (attrs.has(k)) kept.put(k, attrs.get(k))
        return "${s.optString("entity_id")}: stato «${s.optString("state")}», ultima modifica ${s.optString("last_changed", "?")}\n" +
            "<dati_home_assistant>$kept</dati_home_assistant>"
    }

    fun callService(domain: String, service: String, entityId: String, data: JSONObject?): String {
        val d = domain.trim().lowercase()
        val sv = service.trim().lowercase()
        if (!validName(d) || !validName(sv)) return "Nome di dominio o servizio non valido."
        val body = JSONObject(data?.toString() ?: "{}")
        if (entityId.isNotBlank()) body.put("entity_id", entityId.trim())
        val text = request("POST", "/api/services/$d/$sv", body)
        val changed = runCatching { JSONArray(text) }.getOrNull() ?: JSONArray()
        if (changed.length() == 0) return "Fatto: $d.$sv."
        val summary = (0 until minOf(10, changed.length())).mapNotNull { changed.optJSONObject(it) }
            .joinToString(", ") { "${it.optString("entity_id")}=${it.optString("state")}" }
        return "Fatto: $d.$sv. Stato ora: $summary"
    }

    companion object {
        /** Domini comandati senza chiedere: tutto il resto (serrature, allarmi, tapparelle, ...) chiede conferma. */
        val SAFE_DOMAINS = setOf(
            "light", "switch", "fan", "climate", "media_player", "scene", "vacuum", "humidifier",
            "water_heater", "input_boolean", "input_number", "input_select", "input_button", "button",
            "number", "select", "timer", "counter", "remote", "todo",
        )
        val ATTRS = listOf(
            "friendly_name", "unit_of_measurement", "device_class", "brightness", "color_temp_kelvin",
            "rgb_color", "current_temperature", "temperature", "target_temp_low", "target_temp_high",
            "hvac_action", "hvac_modes", "preset_mode", "fan_mode", "humidity", "current_position",
            "percentage", "volume_level", "is_volume_muted", "media_title", "media_artist", "source",
            "source_list", "options", "min", "max", "step", "battery_level",
        )
        const val MAX_LIST = 80

        fun validName(s: String) = s.isNotEmpty() && s.replace("_", "").all { it.isLetterOrDigit() }

        fun normalizeUrl(raw: String): String {
            var u = raw.trim().trimEnd('/')
            if (u.isNotEmpty() && "://" !in u) u = "http://$u"
            if (u.endsWith("/api")) u = u.dropLast(4)
            return u
        }

        fun needsConfirmation(args: JSONObject): String? {
            val domain = args.optString("domain").trim().lowercase()
            if (domain in SAFE_DOMAINS || !validName(domain)) return null
            val target = args.optString("entity_id").ifBlank { "Home Assistant" }
            return "Vuoi davvero che esegua $domain.${args.optString("service")} su $target?"
        }
    }
}
