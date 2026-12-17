package com.github.danielecorte.sofia

import org.json.JSONObject
import java.io.File

/** Lettura e salvataggio dell'aspetto dell'avatar, con gli stessi controlli di frontend/main.js (editor:save). */
object Look {
    private val COLOR = Regex("^#[0-9a-fA-F]{6}$")

    fun read(file: File): JSONObject? = runCatching { JSONObject(file.readText()) }.getOrNull()

    fun clean(look: JSONObject?): JSONObject {
        val out = JSONObject()
        val colors = JSONObject()
        look?.optJSONObject("colors")?.let { c ->
            for (k in c.keys()) {
                val v = c.optString(k)
                if (k.length <= 120 && COLOR.matches(v)) colors.put(k, v)
            }
        }
        fun num(key: String, lo: Double, hi: Double, def: Double): Double {
            val v = look?.optDouble(key, Double.NaN) ?: Double.NaN
            return if (v.isFinite()) v.coerceIn(lo, hi) else def
        }
        fun pick(key: String, allowed: List<String>) = look?.optString(key)?.takeIf { it in allowed } ?: ""
        out.put("colors", colors)
        out.put("head", num("head", 0.8, 1.3, 1.0))
        out.put("smile", num("smile", 0.0, 0.5, 0.0))
        out.put("ears", pick("ears", listOf("cat", "fox", "bunny", "bear")))
        out.put("tail", pick("tail", listOf("cat", "fox")))
        out.put("horns", pick("horns", listOf("devil")))
        out.put("extraColor", look?.optString("extraColor")?.takeIf { COLOR.matches(it) } ?: "#e8a05c")
        return out
    }
}
