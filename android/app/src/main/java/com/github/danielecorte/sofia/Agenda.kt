package com.github.danielecorte.sofia

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale

/**
 * Letture programmate degli impegni («ogni mattina alle 8 leggimi gli impegni di oggi») e avvisi poco prima
 * di ogni impegno («Daniele, tra 15 minuti: dentista»). Se non ci sono impegni sofIA non dice niente.
 * Le letture sono salvate nelle preferenze; il controllo dell'orario lo fa OverlayService ogni 30 secondi.
 */
class Agenda(ctx: Context, private val settings: Settings) {
    private val calendar = CalendarReader(ctx)

    /** Una lettura: a [time] (HH:mm) nei giorni [days] (1 = lunedì … 7 = domenica), gli impegni di oggi o domani. */
    data class Plan(val time: String, val days: Set<Int>, val tomorrow: Boolean, val who: String) {
        fun toJson(): JSONObject = JSONObject().put("time", time).put("days", JSONArray(days.sorted()))
            .put("tomorrow", tomorrow).put("who", who)

        fun describe(): String {
            val d = when (days) {
                ALL_DAYS -> "ogni giorno"
                WEEKDAYS -> "dal lunedì al venerdì"
                WEEKEND -> "il sabato e la domenica"
                else -> days.sorted().joinToString(", ") { DAY_NAMES[it - 1] }
            }
            return "$d alle $time: impegni di ${if (tomorrow) "domani" else "oggi"}, " +
                (if (who.isBlank()) "di tutti" else "di $who")
        }

        companion object {
            fun fromJson(o: JSONObject) = Plan(
                o.optString("time"),
                (0 until (o.optJSONArray("days")?.length() ?: 0)).map { o.getJSONArray("days").getInt(it) }.toSet(),
                o.optBoolean("tomorrow"),
                o.optString("who"),
            )
        }
    }

    // ------------------------------------------------------------------ letture salvate

    fun plans(): List<Plan> = runCatching {
        val a = JSONArray(settings.agendaPlans)
        (0 until a.length()).map { Plan.fromJson(a.getJSONObject(it)) }
    }.getOrDefault(emptyList())

    private fun save(list: List<Plan>) {
        settings.agendaPlans = JSONArray().apply { list.forEach { put(it.toJson()) } }.toString()
    }

    fun add(plan: Plan) = save(plans().filterNot { it.time == plan.time && it.days == plan.days && it.who == plan.who } + plan)

    /** Toglie la lettura numero [n] (da 1), o tutte se [n] è 0. */
    fun remove(n: Int): Boolean {
        val list = plans()
        if (n == 0) { save(emptyList()); return list.isNotEmpty() }
        if (n !in 1..list.size) return false
        save(list.filterIndexed { i, _ -> i != n - 1 })
        return true
    }

    // ------------------------------------------------------------------ controllo dell'orario

    private val fired = mutableSetOf<String>()
    private val warned = mutableSetOf<String>()

    /** Le frasi da dire adesso (letture in programma e avvisi), chiamato ogni 30 secondi circa. */
    fun due(now: Calendar = Calendar.getInstance()): List<String> {
        val out = mutableListOf<String>()
        val hhmm = String.format(Locale.ROOT, "%02d:%02d", now.get(Calendar.HOUR_OF_DAY), now.get(Calendar.MINUTE))
        val today = String.format(Locale.ROOT, "%04d%02d%02d", now.get(Calendar.YEAR), now.get(Calendar.MONTH) + 1, now.get(Calendar.DAY_OF_MONTH))
        val weekday = (now.get(Calendar.DAY_OF_WEEK) + 5) % 7 + 1 // Calendar: 1 = domenica
        plans().forEach { p ->
            val key = "$today|${p.time}|${p.days}|${p.tomorrow}|${p.who}"
            if (p.time == hhmm && weekday in p.days && fired.add(key)) compose(p, now)?.let { out += it }
        }
        if (fired.size > 200) fired.clear()
        out += reminders(now)
        return out
    }

    private fun reminders(now: Calendar): List<String> {
        val minutes = settings.reminderMinutes
        if (minutes <= 0 || !calendar.canRead) return emptyList()
        val t = now.timeInMillis
        val out = mutableListOf<String>()
        for (e in calendar.events(t, t + minutes * 60_000L + 30_000)) {
            if (e.allDay || e.begin <= t) continue
            if (!warned.add("${e.begin}|${e.title}|${e.calendarId}")) continue
            val left = ((e.begin - t + 30_000) / 60_000).toInt().coerceAtLeast(1)
            val who = CalendarReader.personName(e.account).takeIf { manyAccounts() }?.let { "$it, " } ?: ""
            out += "${who.replaceFirstChar { it.uppercase() }}tra ${if (left == 1) "un minuto" else "$left minuti"}: ${e.title}."
        }
        if (warned.size > 500) warned.clear()
        return out
    }

    private fun manyAccounts() = calendar.calendars().map { it.account }.distinct().size > 1

    // ------------------------------------------------------------------ il testo da leggere

    /** Il testo della lettura, o null se non ci sono impegni (allora sofIA sta zitta). */
    fun compose(p: Plan, now: Calendar = Calendar.getInstance()): String? {
        if (!calendar.canRead) return null
        val cals = calendar.calendars()
        val chosen = calendar.calendarsFor(p.who, cals) ?: return null
        val start = (now.clone() as Calendar).apply {
            if (p.tomorrow) add(Calendar.DAY_OF_MONTH, 1)
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        val end = (start.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, 1) }
        val events = calendar.events(start.timeInMillis, end.timeInMillis, chosen.map { it.id }.toSet())
            .filter { p.tomorrow || it.allDay || it.end > now.timeInMillis } // oggi: solo quelli non ancora finiti
        if (events.isEmpty()) return null
        val label: (CalendarReader.Event) -> String =
            if (p.who.isNotBlank() && chosen.size < cals.size) { _ -> p.who.trim().replaceFirstChar { it.uppercase() } }
            else { e -> CalendarReader.personName(e.account) }
        val groups = events.groupBy(label)
        val day = if (p.tomorrow) "domani" else "oggi"
        val hour = now.get(Calendar.HOUR_OF_DAY)
        val greeting = when { hour < 12 -> "Buongiorno"; hour < 18 -> "Buon pomeriggio"; else -> "Buonasera" }
        return if (groups.size == 1) {
            val (name, list) = groups.entries.first()
            "$greeting! ${day.replaceFirstChar { it.uppercase() }} $name ha: ${items(list)}."
        } else {
            "$greeting! Ecco gli impegni di $day. " + groups.entries.joinToString(" ") { (name, list) -> "$name: ${items(list)}." }
        }
    }

    private fun items(list: List<CalendarReader.Event>): String {
        val sorted = list.sortedWith(compareBy({ !it.allDay }, { it.begin }))
        val parts = sorted.take(8).map { e ->
            if (e.allDay) "tutto il giorno ${e.title}" else "${spokenTime(e.begin)} ${e.title}"
        }.toMutableList()
        if (sorted.size > 8) parts += "e altri ${sorted.size - 8} impegni"
        return parts.joinToString("; ")
    }

    companion object {
        val ALL_DAYS = (1..7).toSet()
        val WEEKDAYS = (1..5).toSet()
        val WEEKEND = setOf(6, 7)
        val DAY_NAMES = listOf("lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica")

        /** «alle 9 e 30», «all'una», «alle 15»: come si dice a voce. */
        fun spokenTime(millis: Long): String {
            val c = Calendar.getInstance().apply { timeInMillis = millis }
            val h = c.get(Calendar.HOUR_OF_DAY)
            val m = c.get(Calendar.MINUTE)
            val base = when (h) { 0 -> "a mezzanotte"; 1, 13 -> "all'una"; 12 -> "a mezzogiorno"; else -> "alle $h" }
            return if (m == 0) base else "$base e $m"
        }

        /** «08:00», «8», «8.30», «20 e 15» → «08:00»; null se non è un orario. */
        fun parseTime(s: String): String? {
            val m = Regex("""(\d{1,2})(?:\s*(?:[:.]|e)\s*(\d{1,2}))?""").find(s.trim()) ?: return null
            val h = m.groupValues[1].toInt()
            val min = m.groupValues[2].ifEmpty { "0" }.toInt()
            if (h !in 0..23 || min !in 0..59) return null
            return String.format(Locale.ROOT, "%02d:%02d", h, min)
        }

        /** «ogni giorno», «feriali», «weekend», «lunedì e giovedì» → giorni da 1 (lunedì) a 7. */
        fun parseDays(s: String): Set<Int> {
            val n = CalendarReader.normalize(s)
            if (n.isEmpty() || "ogni" in n || "tutti" in n || "sempre" in n) return ALL_DAYS
            if ("feriali" in n || "lavorativi" in n || "settimana lavorativa" in n) return WEEKDAYS
            if ("weekend" in n || "fine settimana" in n) return WEEKEND
            val out = mutableSetOf<Int>()
            for (w in n.split(" ")) {
                val i = listOf("lun", "mar", "mer", "gio", "ven", "sab", "dom").indexOfFirst { w.startsWith(it) }
                if (i >= 0) out += i + 1
            }
            return out.ifEmpty { ALL_DAYS }
        }
    }
}
