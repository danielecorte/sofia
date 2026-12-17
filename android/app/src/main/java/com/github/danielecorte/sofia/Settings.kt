package com.github.danielecorte.sofia

import android.content.Context
import java.io.File

/** Le scelte dell'utente (l'equivalente di config.yaml e .env sul desktop), nelle preferenze private dell'app. */
class Settings(context: Context) {
    private val p = context.getSharedPreferences("sofia", Context.MODE_PRIVATE)
    private val filesDir = context.filesDir

    private fun str(key: String, def: String = "") = p.getString(key, def) ?: def
    private fun put(key: String, value: String) = p.edit().putString(key, value).apply()

    var name: String get() = str("name", "Sofia").ifBlank { "Sofia" }; set(v) = put("name", v.trim())
    var userName: String get() = str("user_name"); set(v) = put("user_name", v.trim())
    var gender: String get() = str("gender", "female"); set(v) = put("gender", v)
    var persona: String
        get() = str("persona", DEFAULT_PERSONA).ifBlank { DEFAULT_PERSONA }
        set(v) = put("persona", v.trim())

    /** "claude", "openai" o "local". */
    var provider: String get() = str("provider", "claude"); set(v) = put("provider", v)
    var claudeKey: String get() = str("claude_key"); set(v) = put("claude_key", v.trim())
    var claudeModel: String get() = str("claude_model", "claude-opus-5-5").ifBlank { "claude-opus-5-5" }; set(v) = put("claude_model", v.trim())
    var effort: String get() = str("effort", "low"); set(v) = put("effort", v)
    var openaiKey: String get() = str("openai_key"); set(v) = put("openai_key", v.trim())
    var openaiModel: String get() = str("openai_model"); set(v) = put("openai_model", v.trim())
    var localUrl: String get() = str("local_url", "http://192.168.1.10:11434/v1"); set(v) = put("local_url", v.trim())
    var localModel: String get() = str("local_model"); set(v) = put("local_model", v.trim())
    var localKey: String get() = str("local_key"); set(v) = put("local_key", v.trim())
    var webSearch: Boolean get() = p.getBoolean("web_search", true); set(v) = p.edit().putBoolean("web_search", v).apply()

    var haUrl: String get() = str("ha_url"); set(v) = put("ha_url", v.trim())
    var haToken: String get() = str("ha_token"); set(v) = put("ha_token", v.trim())

    /** Ascolto continuo: si attiva quando la chiami per nome, senza toccare lo schermo. */
    var wakeWord: Boolean get() = p.getBoolean("wake_word", false); set(v) = p.edit().putBoolean("wake_word", v).apply()
    var followUpSeconds: Int get() = p.getInt("follow_up", 6); set(v) = p.edit().putInt("follow_up", v).apply()

    /** Modalità chiosco (vale solo se sofIA è proprietaria del dispositivo): attiva finché non la si toglie col PIN. */
    var kiosk: Boolean get() = p.getBoolean("kiosk", true); set(v) = p.edit().putBoolean("kiosk", v).apply()
    var kioskPin: String get() = str("kiosk_pin"); set(v) = put("kiosk_pin", v.trim())

    /** Letture programmate degli impegni (JSON, vedi Agenda) e minuti di preavviso prima di ogni impegno (0 = no). */
    var agendaPlans: String get() = str("agenda_plans", "[]"); set(v) = put("agenda_plans", v)
    var reminderMinutes: Int get() = p.getInt("reminder_minutes", 0); set(v) = p.edit().putInt("reminder_minutes", v).apply()

    /** Standby: fotocamera per accorgersi se c'è qualcuno, e dopo quanti minuti senza nessuno. */
    var presenceEnabled: Boolean get() = p.getBoolean("presence", true); set(v) = p.edit().putBoolean("presence", v).apply()
    var standbyMinutes: Int get() = p.getInt("standby_minutes", 10); set(v) = p.edit().putInt("standby_minutes", v).apply()

    /** Persone di casa: riconosce i volti con la stessa fotocamera dello standby e chiede il nome a chi non conosce. */
    var familyEnabled: Boolean get() = p.getBoolean("family", true); set(v) = p.edit().putBoolean("family", v).apply()
    /** Umore che cambia nel tempo, e saluti di sua iniziativa a chi torna dopo qualche ora. */
    var moodEnabled: Boolean get() = p.getBoolean("mood", true); set(v) = p.edit().putBoolean("mood", v).apply()
    var proactive: Boolean get() = p.getBoolean("proactive", true); set(v) = p.edit().putBoolean("proactive", v).apply()

    /** Rete di sofIA: stesso codice della casa su tutte (vedi Network). */
    var networkEnabled: Boolean get() = p.getBoolean("network_enabled", false); set(v) = p.edit().putBoolean("network_enabled", v).apply()
    var networkName: String get() = str("network_name", "Tablet").ifBlank { "Tablet" }; set(v) = put("network_name", v.trim())
    var networkCode: String get() = str("network_code"); set(v) = put("network_code", v.trim().uppercase())
    val networkId: String
        get() = str("network_id").ifBlank { java.util.UUID.randomUUID().toString().replace("-", "").also { put("network_id", it) } }

    val resetAfterMinutes = 30
    val maxHistoryTurns = 30

    /** Cartella degli avatar: i modelli .vrm e, accanto a ciascuno, il suo aspetto (<modello>.vrm.look.json). */
    val modelsDir: File get() = File(filesDir, "models").apply { mkdirs() }

    fun installedModels(): List<File> =
        modelsDir.listFiles { f -> f.isFile && f.name.lowercase().endsWith(".vrm") }.orEmpty().sortedBy { it.name.lowercase() }

    /** Il modello in uso (quello scelto, altrimenti il primo installato). */
    var modelFile: File
        get() {
            val chosen = str("model").takeIf { it.isNotBlank() }?.let { File(modelsDir, it) }
            return chosen?.takeIf { it.exists() } ?: installedModels().firstOrNull() ?: File(modelsDir, "avatar.vrm")
        }
        set(v) = put("model", v.name)

    /** Aspetto personalizzato con l'editor, come sul desktop: il .vrm non viene toccato. */
    fun lookFile(model: File) = File(model.path + ".look.json")

    companion object {
        const val DEFAULT_PERSONA =
            "Sei una ragazza anime allegra, gentile e un po' scherzosa che vive sul telefono dell'utente " +
                "e lo aiuta. Parli in modo naturale e affettuoso, ma senza esagerare."
        const val DEFAULT_PERSONA_MALE =
            "Sei un ragazzo anime allegro, gentile e un po' scherzoso che vive sul telefono dell'utente " +
                "e lo aiuta. Parli in modo naturale e cordiale, ma senza esagerare."
    }
}
