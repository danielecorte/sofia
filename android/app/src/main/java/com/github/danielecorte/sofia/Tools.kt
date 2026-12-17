package com.github.danielecorte.sofia

import android.Manifest
import android.app.SearchManager
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.MediaStore
import android.view.KeyEvent
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.TimeUnit

/** Uno strumento: schema JSON degli argomenti, funzione, ed eventuale domanda di conferma. */
class Tool(
    val name: String,
    val description: String,
    val properties: JSONObject,
    val required: List<String> = emptyList(),
    val confirm: (JSONObject) -> String? = { null },
    val run: (JSONObject) -> String,
)

private fun obj(vararg props: Pair<String, JSONObject>) = JSONObject().apply { for ((k, v) in props) put(k, v) }
private fun str(description: String) = JSONObject().put("type", "string").put("description", description)
private fun bool(description: String) = JSONObject().put("type", "boolean").put("description", description)
private fun int(description: String) = JSONObject().put("type", "integer").put("description", description)

/** Le azioni che sofIA può fare sul telefono. */
class ToolBox(private val ctx: Context, private val settings: Settings, private val ui: Assistant.Ui) {
    val tools = LinkedHashMap<String, Tool>()
    private val calendar = CalendarReader(ctx)
    private val agenda = Agenda(ctx, settings)
    var homeAssistant: HomeAssistant? = null
        private set

    init {
        addPhoneTools()
        addDocumentTools()
        if (settings.haUrl.isNotBlank() && settings.haToken.isNotBlank()) {
            homeAssistant = HomeAssistant(settings.haUrl, settings.haToken)
            addHomeAssistantTools(homeAssistant!!)
        }
    }

    private fun add(tool: Tool) { tools[tool.name] = tool }

    /** Strumenti aggiunti da fuori (persone di casa), prima di creare il cervello. */
    fun register(tool: Tool) = add(tool)

    /** Esegue uno strumento: (testo per il cervello, è un errore). */
    fun execute(name: String, args: JSONObject, askConfirmation: (String) -> Boolean): Pair<String, Boolean> {
        val tool = tools[name] ?: return "Strumento sconosciuto: $name" to true
        for (r in tool.required) if (!args.has(r)) return "Manca l'argomento «$r»." to true
        val question = tool.confirm(args)
        if (question != null && !askConfirmation(question)) return "L'utente non ha confermato: azione annullata." to false
        return try {
            tool.run(args) to false
        } catch (e: Exception) {
            Log.w(TAG, "strumento $name", e)
            "Errore: ${e.message ?: e.javaClass.simpleName}" to true
        }
    }

    // ------------------------------------------------------------------ documenti e rete di sofIA

    private fun addDocumentTools() {
        add(Tool(
            "standby",
            "Mette lo schermo in standby (schermo nero) quando l'utente lo chiede («vai in standby», «spegni lo schermo», " +
                "«buonanotte»). Si riaccende quando torna qualcuno, con il tuo nome o toccando lo schermo.",
            obj(),
        ) { _ ->
            ui.standby()
            "Fatto: schermo in standby. Saluta brevemente."
        })

        add(Tool(
            "crea_documento",
            "Crea un documento PDF impaginato (es. «pianificami in un PDF un giro a Venezia per domenica») dal testo " +
                "Markdown che scrivi tu: titoli con #, elenchi con -, **grassetto**, tabelle semplici. Lo apre subito sul " +
                "tablet e, se la rete di sofIA è attiva, lo condivide con le altre sofIA di casa (es. il PC).",
            obj(
                "nome_file" to str("Nome breve del file, es. giro-venezia-domenica"),
                "titolo" to str("Titolo in cima alla prima pagina"),
                "markdown" to str("Il contenuto completo"),
            ),
            listOf("nome_file", "markdown"),
        ) { a ->
            val file = Documents.createPdf(ctx, a.getString("nome_file"), a.optString("titolo"), a.getString("markdown"))
            val net = Network.current
            net?.addDocument(file)
            ui.minimize()
            PdfViewerActivity.open(ctx, file)
            "Ho creato e aperto «${file.name}»." + if (net != null) " È condiviso con le altre sofIA di casa." else ""
        })

        add(Tool(
            "documenti",
            "Elenca i documenti creati dalle sofIA di casa, anche su un PC («apri il PDF che ho chiesto ieri al computer»), " +
                "con chi li ha creati e quando. Poi aprili con apri_documento.",
            obj("cerca" to str("Parole del nome (facoltativo)")),
        ) { a ->
            val net = Network.current
            net?.sync()
            val all = net?.documents() ?: Documents.folder(ctx).listFiles().orEmpty().sortedByDescending { it.lastModified() }
                .map { SharedDoc(it.name, it.name, it.absolutePath, it.lastModified(), it.length(), "", settings.networkName) }
            val words = a.optString("cerca").lowercase().split(" ").filter { it.length > 2 }
            val docs = all.filter { d -> words.isEmpty() || words.any { it in d.name.lowercase() } }.ifEmpty { all }
            if (docs.isEmpty()) return@Tool "Non ci sono documenti."
            val fmt = SimpleDateFormat("dd/MM HH:mm", Locale.ITALY)
            "Documenti, dal più recente:\n" + docs.take(25).joinToString("\n") {
                "- id ${it.id.take(12)}: ${it.name} (da ${it.originName}, ${fmt.format(it.created)})"
            }
        })

        add(Tool(
            "apri_documento",
            "Apre sul tablet un documento (l'id da documenti). I PDF si aprono qui; gli altri formati solo sul PC.",
            obj("id" to str("L'id del documento")),
            listOf("id"),
        ) { a ->
            val id = a.getString("id").trim()
            val docs = Network.current?.documents().orEmpty()
            val file = docs.firstOrNull { it.id.startsWith(id) }?.file
                ?: File(Documents.folder(ctx), id).takeIf { it.isFile }
                ?: return@Tool "Documento non trovato: elencali con documenti."
            if (!file.name.endsWith(".pdf", true)) return@Tool "«${file.name}» non è un PDF: sul tablet apro solo i PDF, aprilo dal PC."
            ui.minimize()
            PdfViewerActivity.open(ctx, file)
            "Ho aperto «${file.name}»."
        })

        add(Tool(
            "dispositivi_in_rete",
            "Elenca le altre sofIA accese nella rete di casa (es. il PC dello studio).",
            obj(),
        ) { _ ->
            val net = Network.current ?: return@Tool "La rete di sofIA è spenta: si attiva dalle impostazioni dell'app."
            val p = net.peers()
            if (p.isEmpty()) "Sono «${net.name}». Nessun'altra sofIA in rete in questo momento."
            else "Sono «${net.name}». In rete: " + p.joinToString(", ") { "${it.name} (${it.device})" } + "."
        })

        add(Tool(
            "messaggio_a_dispositivo",
            "Fa leggere un messaggio a voce da un'altra sofIA di casa (es. «di' alla sofia del PC che la cena è pronta»).",
            obj("dispositivo" to str("Nome o tipo del dispositivo, es. pc"), "testo" to str("Il messaggio")),
            listOf("dispositivo", "testo"),
        ) { a ->
            val net = Network.current ?: return@Tool "La rete di sofIA è spenta: si attiva dalle impostazioni dell'app."
            val peer = net.findPeer(a.getString("dispositivo"))
                ?: return@Tool "Non trovo «${a.getString("dispositivo")}». In rete: " + net.peers().joinToString { it.name }.ifEmpty { "nessuna" } + "."
            net.sendMessage(peer, a.getString("testo"))
            "Messaggio mandato a «${peer.name}»."
        })
    }

    // ------------------------------------------------------------------ telefono

    private fun startActivity(intent: Intent) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(intent)
    }

    private fun addPhoneTools() {
        add(Tool(
            "mostra_calendario",
            "Apre l'app del calendario per far VEDERE all'utente i suoi impegni (eventualmente a una data). " +
                "Tu ti riduci a una bolla in un angolo finché l'utente non ti tocca. Usalo quando chiede di " +
                "mostrargli/fargli vedere/aprire il calendario; per rispondere a voce sugli impegni usa invece leggi_calendario. " +
                "Se ci sono più account (es. «il calendario di Daniele») passa account: verranno mostrati solo i suoi calendari.",
            obj(
                "data" to str("Giorno da mostrare, formato AAAA-MM-GG (facoltativo: oggi)"),
                "account" to str("Di chi: nome della persona o email dell'account, o «tutti» (facoltativo: lascia com'è)"),
            ),
        ) { a ->
            val who = a.optString("account").trim()
            var note = ""
            if (who.isNotEmpty()) {
                val cals = calendar.calendars()
                val chosen = calendar.calendarsFor(who, cals) ?: return@Tool calendar.noAccount(who, cals)
                note = calendar.showOnly(chosen.map { it.id }.toSet(), cals)
            }
            val millis = parseDate(a.optString("data"))?.timeInMillis ?: System.currentTimeMillis()
            val uri = CalendarContract.CONTENT_URI.buildUpon().appendPath("time").let { ContentUris.appendId(it, millis) }.build()
            ui.minimize()
            try {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
            } catch (e: ActivityNotFoundException) {
                ui.expand()
                return@Tool "Sul telefono non c'è un'app calendario che possa aprire."
            }
            "Calendario aperto$note. Ora sei una bolla: di' al massimo una frase breve."
        })

        add(Tool(
            "mostra_home_assistant",
            "Apre l'app di Home Assistant (o la sua pagina web) per far VEDERE all'utente la casa. Tu ti riduci " +
                "a una bolla finché l'utente non ti tocca. Per accendere/spegnere o leggere lo stato dei dispositivi " +
                "usa invece gli strumenti ha_*.",
            JSONObject(),
        ) { _ ->
            val pm = ctx.packageManager
            val launch = HA_PACKAGES.firstNotNullOfOrNull { pm.getLaunchIntentForPackage(it) }
            val url = homeAssistant?.url ?: settings.haUrl.takeIf { it.isNotBlank() }?.let { HomeAssistant.normalizeUrl(it) }
            val intent = launch ?: url?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it)) }
                ?: return@Tool "Non trovo l'app di Home Assistant e nelle impostazioni non c'è il suo indirizzo."
            ui.minimize()
            try {
                startActivity(intent)
            } catch (e: ActivityNotFoundException) {
                ui.expand()
                return@Tool "Non riesco ad aprire Home Assistant."
            }
            "Home Assistant aperto. Ora sei una bolla: di' al massimo una frase breve."
        })

        add(Tool(
            "apri_app",
            "Apre un'app del telefono per nome (es. WhatsApp, Spotify, Impostazioni). Tu ti riduci a una bolla " +
                "finché l'utente non ti tocca.",
            obj("nome" to str("Nome dell'app come appare sul telefono")),
            listOf("nome"),
        ) { a -> openApp(a.getString("nome")) })

        add(Tool(
            "riproduci_musica",
            "Fa partire musica o podcast su Spotify (o, se non c'è, sull'app musicale predefinita): un brano, " +
                "un artista, un album, una playlist o un genere. La musica suona mentre tu resti a tutto schermo. " +
                "Usalo per «fammi ascoltare…», «metti…», «suona…».",
            obj("cosa" to str("Cosa cercare, il più preciso possibile, es. «Bohemian Rhapsody Queen», «Vasco Rossi», «playlist jazz rilassante»")),
            listOf("cosa"),
        ) { a -> playMusic(a.getString("cosa")) })

        add(Tool(
            "guarda_su_youtube",
            "Fa partire un video su YouTube e te ne vai in una bolla, così l'utente lo guarda. Cerca il video e " +
                "apre il primo risultato; se non lo trova apre la ricerca. Per «il video di <youtuber>» senza un " +
                "titolo, o per «l'ultimo video di…», usa ultimo=true.",
            obj(
                "cosa" to str("Cosa cercare: nome del canale e/o titolo o argomento, es. «jakidale», «Geopop buchi neri»"),
                "ultimo" to bool("true per il video più recente invece del più pertinente"),
            ),
            listOf("cosa"),
        ) { a -> watchYouTube(a.getString("cosa"), a.optBoolean("ultimo")) })

        add(Tool(
            "controlla_musica",
            "Comanda la musica, il podcast o il video che sta suonando (Spotify, YouTube o altre app): pausa, riprendi, " +
                "brano successivo o precedente, volume più alto o più basso.",
            obj("azione" to str("Una tra: pausa, riprendi, avanti, indietro, volume_su, volume_giu")),
            listOf("azione"),
        ) { a -> controlMusic(a.getString("azione")) })

        add(Tool(
            "configura_wifi",
            "Apre un fumetto con le reti Wi-Fi vicine, dove l'utente sceglie la rete e scrive la password. " +
                "Usalo per «collegati a un'altra rete», «cambia Wi-Fi» e simili.",
            JSONObject(),
        ) { _ -> ui.openWifi(); "Fumetto del Wi-Fi aperto: di' solo di scegliere la rete." })

        add(Tool(
            "riduci_a_bolla",
            "Ti riduce a una bolla in un angolo, così l'utente può usare il telefono. Usalo se ti chiede di " +
                "spostarti, nasconderti o lasciargli lo schermo. Torni a tutto schermo quando ti tocca.",
            JSONObject(),
        ) { _ -> ui.minimize(); "Fatto: ora sei una bolla." })

        add(Tool(
            "leggi_calendario",
            "Legge gli eventi del calendario del telefono in un intervallo di giorni, per rispondere a voce " +
                "(es. «cosa ho domani?»).",
            obj(
                "da" to str("Primo giorno, formato AAAA-MM-GG (facoltativo: oggi)"),
                "giorni" to int("Quanti giorni a partire da «da» (1-31, predefinito 1)"),
                "account" to str("Solo il calendario di una persona: nome o email dell'account (facoltativo: tutti)"),
            ),
        ) { a -> readCalendar(a.optString("da"), a.optInt("giorni", 1), a.optString("account").trim()) })

        add(Tool(
            "programma_lettura_impegni",
            "Programma una lettura degli impegni del calendario: all'orario scelto, nei giorni scelti, leggerai a voce " +
                "gli impegni di oggi (o di domani) di tutti o di una persona. Se non ci sono impegni non dirai niente. " +
                "Es. «ogni mattina alle 8 leggimi gli impegni», «la sera alle 21 dimmi cosa ha Daniele domani».",
            obj(
                "orario" to str("Orario, formato HH:MM (24 ore)"),
                "giorni" to str("«ogni giorno», «feriali», «weekend» o i giorni, es. «lunedì, mercoledì» (predefinito: ogni giorno)"),
                "quando" to str("«oggi» o «domani»: di quale giorno leggere gli impegni (predefinito: oggi)"),
                "persona" to str("Di chi: nome o email dell'account (facoltativo: tutti)"),
            ),
            listOf("orario"),
        ) { a ->
            val time = Agenda.parseTime(a.getString("orario")) ?: return@Tool "Orario non valido: usa HH:MM."
            val who = a.optString("persona").trim()
            if (who.isNotEmpty() && calendar.calendarsFor(who) == null) return@Tool calendar.noAccount(who)
            val plan = Agenda.Plan(time, Agenda.parseDays(a.optString("giorni")),
                CalendarReader.normalize(a.optString("quando")).startsWith("doman"), who)
            agenda.add(plan)
            "Programmato: ${plan.describe()}."
        })

        add(Tool(
            "elenca_letture_impegni",
            "Elenca le letture programmate degli impegni (numerate) e il preavviso prima degli impegni.",
            JSONObject(),
        ) { _ ->
            val plans = agenda.plans()
            val list = if (plans.isEmpty()) "Nessuna lettura programmata."
                else plans.mapIndexed { i, p -> "${i + 1}. ${p.describe()}" }.joinToString("\n")
            val m = settings.reminderMinutes
            "$list\nAvviso prima degli impegni: ${if (m > 0) "$m minuti prima" else "spento"}."
        })

        add(Tool(
            "cancella_lettura_impegni",
            "Cancella una lettura programmata degli impegni (il numero da elenca_letture_impegni), o tutte con 0.",
            obj("numero" to int("Numero della lettura (da 1), 0 per cancellarle tutte")),
            listOf("numero"),
        ) { a -> if (agenda.remove(a.getInt("numero"))) "Cancellata." else "Non c'è una lettura con quel numero." })

        add(Tool(
            "avvisi_impegni",
            "Imposta l'avviso a voce poco prima di ogni impegno del calendario («Daniele, tra 15 minuti: dentista»).",
            obj("minuti" to int("Quanti minuti prima (es. 15); 0 per spegnere gli avvisi")),
            listOf("minuti"),
        ) { a ->
            val m = a.getInt("minuti").coerceIn(0, 24 * 60)
            settings.reminderMinutes = m
            if (m == 0) "Avvisi spenti." else "Avviserò $m minuti prima di ogni impegno."
        })

        add(Tool(
            "imposta_timer",
            "Imposta un timer nell'app Orologio del telefono.",
            obj(
                "minuti" to int("Minuti"),
                "secondi" to int("Secondi in più (facoltativo)"),
                "etichetta" to str("A cosa serve, es. «pasta» (facoltativo)"),
            ),
            listOf("minuti"),
        ) { a ->
            val seconds = a.optInt("minuti", 0) * 60 + a.optInt("secondi", 0)
            if (seconds <= 0 || seconds > 24 * 3600) return@Tool "Durata non valida."
            val intent = Intent(AlarmClock.ACTION_SET_TIMER)
                .putExtra(AlarmClock.EXTRA_LENGTH, seconds)
                .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            a.optString("etichetta").takeIf { it.isNotBlank() }?.let { intent.putExtra(AlarmClock.EXTRA_MESSAGE, it) }
            try { startActivity(intent) } catch (e: ActivityNotFoundException) { return@Tool "Non c'è un'app Orologio che gestisca i timer." }
            "Timer impostato: ${seconds / 60} minuti" + (if (seconds % 60 > 0) " e ${seconds % 60} secondi." else ".")
        })
    }

    private fun parseDate(s: String?): Calendar? {
        if (s.isNullOrBlank()) return null
        return try {
            val d = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).apply { isLenient = false }.parse(s.trim()) ?: return null
            Calendar.getInstance().apply { time = d; set(Calendar.HOUR_OF_DAY, 9) }
        } catch (e: Exception) { null }
    }

    private fun readCalendar(from: String?, days: Int, who: String = ""): String {
        if (!calendar.canRead) {
            return "Non ho il permesso di leggere il calendario: l'utente deve concederlo nell'app sofIA (Permessi)."
        }
        val cals = calendar.calendars()
        val only = if (who.isEmpty()) null else (calendar.calendarsFor(who, cals) ?: return calendar.noAccount(who, cals)).map { it.id }.toSet()
        // Con più account, ogni evento dice di chi è.
        val manyAccounts = only == null && cals.map { it.account }.distinct().size > 1
        val start = (parseDate(from) ?: Calendar.getInstance()).apply {
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        val n = days.coerceIn(1, 31)
        val end = (start.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, n) }
        val day = SimpleDateFormat("EEEE d MMMM", Locale.ITALIAN)
        val utcDay = SimpleDateFormat("EEEE d MMMM", Locale.ITALIAN).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
        val hour = SimpleDateFormat("HH:mm", Locale.ITALIAN)
        val rows = calendar.events(start.timeInMillis, end.timeInMillis, only, limit = 40).map { e ->
            val place = e.location.takeIf { it.isNotBlank() }?.let { " @ $it" } ?: ""
            val when_ = if (e.allDay) "${utcDay.format(e.begin)}, tutto il giorno" // salvati a mezzanotte UTC
                else "${day.format(e.begin)}, ${hour.format(e.begin)}-${hour.format(e.end)}"
            val whose = if (manyAccounts) " [${CalendarReader.personName(e.account)}]" else ""
            "$when_: ${e.title}$place$whose"
        }
        val range = if (n == 1) "per ${day.format(start.time)}" else "dal ${day.format(start.time)} per $n giorni"
        if (rows.isEmpty()) return "Nessun evento $range."
        return "${rows.size} eventi $range:\n<dati_calendario>\n" + rows.joinToString("\n") + "\n</dati_calendario>"
    }

    private fun normalize(s: String) = Normalizer.normalize(s.lowercase(), Normalizer.Form.NFD)
        .replace(Regex("\\p{M}+"), "").replace(Regex("[^a-z0-9 ]"), " ").trim().replace(Regex("\\s+"), " ")

    private fun openApp(name: String): String {
        val pm = ctx.packageManager
        val main = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(main, 0)
        val wanted = normalize(name)
        if (wanted.isEmpty()) return "Nome dell'app mancante."
        val scored = apps.map { it to normalize(it.loadLabel(pm).toString()) }.mapNotNull { (info, label) ->
            val score = when {
                label == wanted -> 3
                label.startsWith(wanted) || wanted.startsWith(label) -> 2
                wanted in label || label.split(" ").any { it.isNotEmpty() && it in wanted.split(" ") } -> 1
                else -> 0
            }
            if (score > 0) Triple(info, label, score) else null
        }.sortedWith(compareByDescending<Triple<*, String, Int>> { it.third }.thenBy { it.second.length })
        val best = scored.firstOrNull() ?: return "Non trovo un'app che si chiami «$name»."
        val info = best.first.activityInfo
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setClassName(info.packageName, info.name)
        ui.minimize()
        return try {
            startActivity(intent)
            "Ho aperto ${best.first.loadLabel(pm)}. Ora sei una bolla: di' al massimo una frase breve."
        } catch (e: Exception) {
            ui.expand()
            "Non riesco ad aprire ${best.first.loadLabel(pm)}."
        }
    }

    // ------------------------------------------------------------------ musica

    private fun playMusic(query: String): String {
        if (query.isBlank()) return "Non mi hai detto cosa mettere."
        // È l'intent che usano gli assistenti vocali: Spotify cerca e fa partire subito il primo risultato.
        fun intent(pkg: String?) = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH)
            .putExtra(SearchManager.QUERY, query)
            .putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            .apply { if (pkg != null) setPackage(pkg) }
        val pm = ctx.packageManager
        val spotify = intent(SPOTIFY)
        return when {
            pm.resolveActivity(spotify, 0) != null -> { startActivity(spotify); "Su Spotify parte «$query». Conferma in poche parole." }
            pm.getLaunchIntentForPackage(SPOTIFY) != null -> {
                // Spotify senza la riproduzione da ricerca: si apre la sua ricerca.
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("spotify:search:" + Uri.encode(query))))
                "Ho aperto la ricerca di Spotify per «$query», ma potrebbe servire toccare il brano per farlo partire."
            }
            pm.resolveActivity(intent(null), 0) != null -> { startActivity(intent(null)); "Spotify non c'è: ho chiesto «$query» all'app musicale." }
            else -> "Sul dispositivo non c'è Spotify né un'app musicale che possa farlo."
        }
    }

    /** Il primo video della pagina dei risultati di YouTube: (id, titolo, canale). Nessuna chiave serve. */
    private fun findYouTubeVideo(query: String, latest: Boolean): Triple<String, String, String>? {
        val url = "https://www.youtube.com/results?search_query=" + Uri.encode(query) + if (latest) "&sp=CAI%253D" else ""
        val req = Request.Builder().url(url)
            .header("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36")
            .header("Accept-Language", "it-IT,it;q=0.9")
            .header("Cookie", "SOCS=CAI") // salta la pagina del consenso ai cookie
            .build()
        val html = youtubeHttp.newCall(req).execute().use { if (it.isSuccessful) it.body?.string() else null } ?: return null
        val m = Regex("\"videoRenderer\":\\{\"videoId\":\"([A-Za-z0-9_-]{11})\"").find(html) ?: return null
        val chunk = html.substring(m.range.last, minOf(html.length, m.range.last + 6000))
        fun text(key: String) = Regex("\"$key\":\\{\"runs\":\\[\\{\"text\":\"((?:[^\"\\\\]|\\\\.)*)\"").find(chunk)
            ?.groupValues?.get(1)?.let { runCatching { JSONObject("{\"t\":\"$it\"}").getString("t") }.getOrNull() } ?: ""
        return Triple(m.groupValues[1], text("title"), text("ownerText"))
    }

    private fun watchYouTube(query: String, latest: Boolean): String {
        if (query.isBlank()) return "Non mi hai detto cosa cercare."
        val pm = ctx.packageManager
        val hasApp = pm.getLaunchIntentForPackage(YOUTUBE) != null
        val video = runCatching { findYouTubeVideo(query, latest) }.onFailure { Log.w(TAG, "ricerca YouTube", it) }.getOrNull()
        val intent = when {
            video != null && hasApp -> Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube:${video.first}")).setPackage(YOUTUBE)
            video != null -> Intent(Intent.ACTION_VIEW, Uri.parse("https://www.youtube.com/watch?v=${video.first}"))
            hasApp -> Intent(Intent.ACTION_SEARCH).setPackage(YOUTUBE).putExtra(SearchManager.QUERY, query)
            else -> Intent(Intent.ACTION_VIEW, Uri.parse("https://www.youtube.com/results?search_query=" + Uri.encode(query)))
        }
        ui.minimize()
        return try {
            startActivity(intent)
            if (video != null) "Parte «${video.second}» del canale ${video.third}. Ora sei una bolla: di' al massimo una frase breve."
            else "Non ho trovato il video preciso: ho aperto la ricerca di YouTube per «$query». Ora sei una bolla: di' una frase breve."
        } catch (e: ActivityNotFoundException) {
            ui.expand()
            "Non riesco ad aprire YouTube."
        }
    }

    private fun controlMusic(action: String): String {
        val audio = ctx.getSystemService(AudioManager::class.java)
        fun key(code: Int) {
            audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
            audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        }
        when (normalize(action).replace(" ", "_")) {
            "pausa", "stop", "ferma" -> key(KeyEvent.KEYCODE_MEDIA_PAUSE)
            "riprendi", "play", "continua" -> key(KeyEvent.KEYCODE_MEDIA_PLAY)
            "avanti", "successivo", "prossimo" -> key(KeyEvent.KEYCODE_MEDIA_NEXT)
            "indietro", "precedente" -> key(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            "volume_su", "alza" -> repeat(2) { audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, 0) }
            "volume_giu", "abbassa" -> repeat(2) { audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, 0) }
            else -> return "Azione sconosciuta: $action."
        }
        return "Fatto."
    }

    // ------------------------------------------------------------------ Home Assistant

    private fun addHomeAssistantTools(ha: HomeAssistant) {
        add(Tool(
            "ha_find_entities",
            "Cerca dispositivi e sensori della casa in Home Assistant (luci, prese, termostati, tapparelle, " +
                "sensori, media player...). Restituisce entity_id, nome, stanza e stato attuale. Usalo per trovare " +
                "l'entity_id giusto prima di comandare qualcosa, o per rispondere a domande sulla casa.",
            obj(
                "query" to str("Parole da cercare in nome, stanza o entity_id (es. 'cucina', 'temperatura soggiorno'). Vuoto = tutto."),
                "domain" to str("Filtra per dominio, es. light, switch, sensor, climate, cover"),
            ),
        ) { a -> ha.findEntities(a.optString("query"), a.optString("domain")) })
        add(Tool(
            "ha_get_state",
            "Legge lo stato dettagliato di un'entità di Home Assistant (con attributi come luminosità, temperatura, posizione).",
            obj("entity_id" to str("es. light.cucina")),
            listOf("entity_id"),
        ) { a -> ha.getState(a.getString("entity_id")) })
        add(Tool(
            "ha_call_service",
            "Comanda la casa con un servizio di Home Assistant. Esempi: light.turn_on (data: brightness_pct, " +
                "color_name, color_temp_kelvin), light.turn_off, switch.toggle, climate.set_temperature " +
                "(data: temperature), cover.open_cover / close_cover / set_cover_position (data: position), " +
                "media_player.volume_set (data: volume_level 0-1), scene.turn_on, script.turn_on, vacuum.start. " +
                "entity_id può contenere più entità separate da virgola. Se non conosci l'entity_id, cercalo prima " +
                "con ha_find_entities.",
            obj(
                "domain" to str("es. light"),
                "service" to str("es. turn_on"),
                "entity_id" to JSONObject().put("type", "string"),
                "data" to JSONObject().put("type", "object").put("description", "Parametri del servizio (facoltativi)"),
            ),
            listOf("domain", "service"),
            confirm = HomeAssistant::needsConfirmation,
        ) { a -> ha.callService(a.getString("domain"), a.getString("service"), a.optString("entity_id"), a.optJSONObject("data")) })
    }

    /** Definizioni in formato JSON Schema (per OpenAI e i modelli locali). */
    fun openAiTools(): JSONArray = JSONArray().apply {
        for (t in tools.values) put(JSONObject().put("type", "function").put("function", JSONObject()
            .put("name", t.name).put("description", t.description)
            .put("parameters", JSONObject().put("type", "object").put("properties", t.properties)
                .put("required", JSONArray(t.required)))))
    }

    companion object {
        private const val TAG = "sofia.tools"
        const val SPOTIFY = "com.spotify.music"
        const val YOUTUBE = "com.google.android.youtube"
        private val youtubeHttp = OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS).build()
        val HA_PACKAGES = listOf("io.homeassistant.companion.android", "io.homeassistant.companion.android.minimal")
    }
}
