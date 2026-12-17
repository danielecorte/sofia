package com.github.danielecorte.sofia

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CalendarContract
import android.util.Log
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** I calendari del dispositivo (uno o più account Google, o altri) e i loro eventi. */
class CalendarReader(private val ctx: Context) {

    class CalInfo(val id: Long, val account: String, val type: String, val name: String, val owner: String)

    class Event(
        val title: String,
        val begin: Long,
        val end: Long,
        val allDay: Boolean,
        val location: String,
        val calendarId: Long,
        val account: String,
    )

    val canRead get() = ctx.checkSelfPermission(Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED
    val canWrite get() = ctx.checkSelfPermission(Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED

    fun calendars(): List<CalInfo> {
        if (!canRead) return emptyList()
        val out = mutableListOf<CalInfo>()
        val projection = arrayOf(
            CalendarContract.Calendars._ID, CalendarContract.Calendars.ACCOUNT_NAME, CalendarContract.Calendars.ACCOUNT_TYPE,
            CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.OWNER_ACCOUNT,
        )
        ctx.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, projection, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                out += CalInfo(c.getLong(0), c.getString(1) ?: "", c.getString(2) ?: "", c.getString(3) ?: "", c.getString(4) ?: "")
            }
        }
        return out
    }

    /**
     * I calendari dell'account di [who] («Daniele», «daniele.rossi@gmail.com», «tutti»), o null se nessuno corrisponde.
     * Si confronta con l'email dell'account e con i nomi dei suoi calendari.
     */
    fun calendarsFor(who: String, cals: List<CalInfo> = calendars()): List<CalInfo>? {
        val w = normalize(who)
        if (w.isEmpty() || w in ALL) return cals
        val wanted = words(who).filter { it !in setOf("di", "del", "della", "il", "la", "calendario", "account") }
        if (wanted.isEmpty()) return null
        fun score(text: String): Int {
            val have = words(text)
            return wanted.count { x -> have.any { it == x || (x.length >= 3 && it.startsWith(x)) } }
        }
        val byAccount = cals.groupBy { it.account }.mapValues { (acc, list) ->
            maxOf(score(acc), list.maxOf { maxOf(score(it.name), score(it.owner)) })
        }
        val best = byAccount.values.maxOrNull() ?: 0
        if (best == 0) return null
        val accounts = byAccount.filterValues { it == best }.keys
        return cals.filter { it.account in accounts }
    }

    fun noAccount(who: String, cals: List<CalInfo> = calendars()): String {
        val accounts = cals.map { it.account }.filter { it.isNotBlank() }.distinct()
        return if (accounts.isEmpty()) "Sul dispositivo non ci sono calendari."
        else "Non trovo un calendario di «$who». Account con calendari sul dispositivo: ${accounts.joinToString(", ")}. " +
            "Chiedi all'utente quale intende."
    }

    /** Rende visibili solo i calendari scelti (le app calendario mostrano solo quelli). */
    fun showOnly(ids: Set<Long>, cals: List<CalInfo>): String {
        if (!canWrite) return " (con tutti i calendari: non ho il permesso di scegliere quali mostrare)"
        for (c in cals) {
            runCatching {
                ctx.contentResolver.update(ContentUris.withAppendedId(CalendarContract.Calendars.CONTENT_URI, c.id),
                    ContentValues().apply { put(CalendarContract.Calendars.VISIBLE, if (c.id in ids) 1 else 0) }, null, null)
            }.onFailure { Log.w(TAG, "visibilità del calendario ${c.id}", it) }
        }
        val accounts = cals.filter { it.id in ids }.map { it.account }.distinct()
        return if (ids.size == cals.size) " con tutti i calendari" else " con i calendari di ${accounts.joinToString(", ")}"
    }

    /**
     * Eventi tra [from] e [to] (millisecondi, ora locale), dai calendari [ids] (null = tutti), in ordine di inizio.
     * Gli eventi di tutto il giorno sono salvati a mezzanotte UTC: si tengono solo quelli dei giorni richiesti,
     * altrimenti quello di ieri (che in Italia finisce all'1 di notte) comparirebbe anche oggi.
     */
    fun events(from: Long, to: Long, ids: Set<Long>? = null, limit: Int = 60): List<Event> {
        if (!canRead) return emptyList()
        val accounts = calendars().associate { it.id to it.account }
        val uri = CalendarContract.Instances.CONTENT_URI.buildUpon().also {
            ContentUris.appendId(it, from); ContentUris.appendId(it, to)
        }.build()
        val projection = arrayOf(
            CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.EVENT_LOCATION, CalendarContract.Instances.CALENDAR_ID,
        )
        val selection = ids?.let { "${CalendarContract.Instances.CALENDAR_ID} IN (${it.joinToString(",").ifEmpty { "-1" }})" }
        val localDay = SimpleDateFormat("yyyyMMdd", Locale.ROOT)
        val utcDay = SimpleDateFormat("yyyyMMdd", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
        val firstDay = localDay.format(from)
        val lastDay = localDay.format(to - 1)
        val out = mutableListOf<Event>()
        ctx.contentResolver.query(uri, projection, selection, null, "${CalendarContract.Instances.BEGIN} ASC")?.use { c ->
            while (c.moveToNext() && out.size < limit) {
                val allDay = c.getInt(3) == 1
                val begin = c.getLong(1)
                if (allDay) {
                    val d = utcDay.format(begin)
                    if (d < firstDay || d > lastDay) continue
                }
                val cal = c.getLong(5)
                out += Event(c.getString(0)?.ifBlank { null } ?: "(senza titolo)", begin, c.getLong(2), allDay,
                    c.getString(4) ?: "", cal, accounts[cal] ?: "")
            }
        }
        return out
    }

    companion object {
        private const val TAG = "sofia.calendar"
        private val ALL = setOf("tutti", "tutto", "tutte", "tutti i calendari", "tutti gli account")

        fun normalize(s: String) = Normalizer.normalize(s.lowercase(), Normalizer.Form.NFD)
            .replace(Regex("\\p{M}+"), "").replace(Regex("[^a-z0-9 ]"), " ").trim().replace(Regex("\\s+"), " ")

        fun words(s: String) = normalize(s.replace(Regex("[@._\\-0-9]+"), " ")).split(" ").filter { it.length >= 2 }

        /** Il nome della persona da un account: «daniele.corte@gmail.com» → «Daniele». */
        fun personName(account: String): String {
            val first = account.substringBefore('@').split(Regex("[._\\-0-9]+")).firstOrNull { it.isNotBlank() } ?: account
            return first.replaceFirstChar { it.titlecase(Locale.ITALIAN) }
        }
    }
}
