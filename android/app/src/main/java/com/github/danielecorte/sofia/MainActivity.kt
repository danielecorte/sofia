package com.github.danielecorte.sofia

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings as AndroidSettings
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipInputStream

/** Impostazioni, permessi e avatar: l'equivalente della procedura guidata del desktop. */
class MainActivity : Activity() {
    private lateinit var settings: Settings
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    private lateinit var avatarStatus: TextView
    private lateinit var avatarList: RadioGroup
    private lateinit var genderGroup: RadioGroup
    private lateinit var femaleButton: RadioButton
    private lateinit var maleButton: RadioButton
    private lateinit var claudeBox: LinearLayout
    private lateinit var openaiBox: LinearLayout
    private lateinit var localBox: LinearLayout
    private val fields = mutableListOf<() -> Unit>() // salvataggi

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = Settings(this)
        title = "sofIA"
        // Nel chiosco le impostazioni (da cui si ferma sofIA o si esce dal chiosco) chiedono il PIN.
        if (Kiosk.active(this) && settings.kioskPin.isNotEmpty()) askPin() else unlocked()
    }

    private fun unlocked() {
        buildUi()
        refreshStatus()
    }

    private fun askPin() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = "PIN"
        }
        AlertDialog.Builder(this)
            .setTitle("Impostazioni di ${settings.name}")
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Apri") { _, _ ->
                if (input.text.toString() == settings.kioskPin) unlocked()
                else { toast("PIN sbagliato."); finish() }
            }
            .setNegativeButton("Annulla") { _, _ -> finish() }
            .show()
    }

    override fun onResume() {
        super.onResume()
        // Se sofIA è a tutto schermo coprirebbe questa schermata: si fa da parte.
        if (OverlayService.running) OverlayService.command(this, OverlayService.ACTION_MINIMIZE)
        if (::root.isInitialized) refreshStatus()
    }

    override fun onPause() {
        super.onPause()
        save()
    }

    private fun save() = fields.forEach { it() }

    // ------------------------------------------------------------------ interfaccia

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun section(text: String) = TextView(this).apply {
        this.text = text
        textSize = 18f
        setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(20), 0, dp(6))
    }.also { root.addView(it) }

    private fun note(text: String, parent: ViewGroup = root) = TextView(this).apply {
        this.text = text
        textSize = 13f
        alpha = 0.75f
    }.also { parent.addView(it) }

    private fun field(label: String, value: String, parent: ViewGroup = root, secret: Boolean = false, onSave: (String) -> Unit): EditText {
        parent.addView(TextView(this).apply { text = label; setPadding(0, dp(8), 0, 0) })
        val e = EditText(this).apply {
            setText(value)
            isSingleLine = true
            inputType = if (secret) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        parent.addView(e)
        fields += { onSave(e.text.toString()) }
        return e
    }

    private fun check(label: String, value: Boolean, onSave: (Boolean) -> Unit) = CheckBox(this).apply {
        text = label
        isChecked = value
    }.also { cb -> root.addView(cb); fields += { onSave(cb.isChecked) } }

    private fun button(label: String, parent: ViewGroup = root, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        setOnClickListener { onClick() }
    }.also { parent.addView(it) }

    private fun box() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }.also { root.addView(it) }

    private fun buildUi() {
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(12), dp(20), dp(40)) }
        val scroll = ScrollView(this).apply { addView(root) }
        setContentView(scroll)
        // Android 15: la pagina va da bordo a bordo, sotto la barra del titolo e quella dei tasti.
        if (android.os.Build.VERSION.SDK_INT >= 35) scroll.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        scroll.clipToPadding = false

        status = TextView(this).apply { textSize = 15f; setPadding(0, dp(4), 0, dp(8)) }
        root.addView(status)
        button("▶  Avvia sofIA") { startSofia() }
        if (!Kiosk.active(this)) {
            button("Ferma sofIA") {
                // Se non è attiva non c'è niente da fermare (il comando la avvierebbe solo per chiuderla).
                if (OverlayService.running) OverlayService.command(this, OverlayService.ACTION_STOP)
                root.postDelayed({ refreshStatus() }, 300)
            }
        }
        note("Quando è attiva copre lo schermo. Si riduce a una bolla quando le chiedi di mostrarti il calendario, " +
            "Home Assistant o un'altra app (o se glielo chiedi, o dal menu: tieni premuto su di lei). Tocca la bolla per riaverla.")

        kioskSection()

        section("Schermata Home")
        button("Usa sofIA come schermata Home") { askHomeRole() }
        note("Il dispositivo diventa sofIA: premendo Home torna lei, all'accensione parte da sola e le app si aprono " +
            "chiedendogliele («apri YouTube», «metti Vasco su Spotify»). Per tornare al launcher di prima: " +
            "Impostazioni di Android → App → App predefinite → App schermata Home.")

        section("Permessi")
        button("Concedi i permessi") { requestPermissions() }
        note("Comparire sopra le altre app, microfono, calendario, notifiche e posizione (serve ad Android per mostrare le reti Wi-Fi).")

        section("Assistente")
        field("Nome (è anche la parola per chiamarla)", settings.name) { settings.name = it }
        field("Come ti chiami (facoltativo)", settings.userName) { settings.userName = it }
        root.addView(TextView(this).apply { text = "Voce e concordanze"; setPadding(0, dp(8), 0, 0) })
        val gender = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }.also { genderGroup = it }
        val female = RadioButton(this).apply { text = "Femminile"; id = View.generateViewId() }.also { femaleButton = it }
        val male = RadioButton(this).apply { text = "Maschile"; id = View.generateViewId() }.also { maleButton = it }
        gender.addView(female); gender.addView(male)
        gender.check(if (settings.gender == "male") male.id else female.id)
        root.addView(gender)
        fields += {
            val m = gender.checkedRadioButtonId == male.id
            if (m != (settings.gender == "male")) {
                // Il carattere predefinito segue il genere; uno scritto a mano resta.
                if (settings.persona == Settings.DEFAULT_PERSONA || settings.persona == Settings.DEFAULT_PERSONA_MALE) {
                    settings.persona = if (m) Settings.DEFAULT_PERSONA_MALE else Settings.DEFAULT_PERSONA
                }
                settings.gender = if (m) "male" else "female"
            }
        }
        check("Ascolto continuo: si attiva quando la chiami per nome", settings.wakeWord) { settings.wakeWord = it }
        note("Senza ascolto continuo: tocca l'avatar per parlarle. Con l'ascolto continuo il riconoscimento vocale resta " +
            "acceso (consuma batteria e su alcuni telefoni fa un suono a ogni ripartenza).")

        section("Cervello")
        val provider = RadioGroup(this)
        val rbClaude = RadioButton(this).apply { text = "Claude (Anthropic)"; id = View.generateViewId() }
        val rbOpenai = RadioButton(this).apply { text = "OpenAI"; id = View.generateViewId() }
        val rbLocal = RadioButton(this).apply { text = "Modello locale (Ollama, LM Studio sul tuo PC)"; id = View.generateViewId() }
        provider.addView(rbClaude); provider.addView(rbOpenai); provider.addView(rbLocal)
        root.addView(provider)

        claudeBox = box()
        field("Chiave API di Anthropic", settings.claudeKey, claudeBox, secret = true) { settings.claudeKey = it }
        note("Si crea su platform.claude.com → Settings → API keys.", claudeBox)
        field("Modello", settings.claudeModel, claudeBox) { settings.claudeModel = it }
        val web = CheckBox(this).apply { text = "Ricerca web (meteo, notizie...)"; isChecked = settings.webSearch }
        claudeBox.addView(web)
        fields += { settings.webSearch = web.isChecked }

        openaiBox = box()
        val openaiKey = field("Chiave API di OpenAI", settings.openaiKey, openaiBox, secret = true) { settings.openaiKey = it }
        val openaiModel = field("Modello", settings.openaiModel, openaiBox) { settings.openaiModel = it }
        button("Scegli dall'elenco…", openaiBox) { pickModel("https://api.openai.com/v1", openaiKey.text.toString(), openaiModel) }

        localBox = box()
        val localUrl = field("Indirizzo del server", settings.localUrl, localBox) { settings.localUrl = it }
        val localModel = field("Modello", settings.localModel, localBox) { settings.localModel = it }
        val localKey = field("Chiave (solo se il server la chiede)", settings.localKey, localBox, secret = true) { settings.localKey = it }
        button("Scegli dall'elenco…", localBox) { pickModel(localUrl.text.toString(), localKey.text.toString(), localModel) }
        note("Sul PC: Ollama deve accettare connessioni dalla rete (OLLAMA_HOST=0.0.0.0), LM Studio «Serve on Local Network»; " +
            "es. http://192.168.1.10:11434/v1. Sul dispositivo stesso, con Ollama in Termux: http://127.0.0.1:11434/v1. " +
            "Senza ricerca web.", localBox)

        provider.setOnCheckedChangeListener { _, id ->
            claudeBox.visibility = if (id == rbClaude.id) View.VISIBLE else View.GONE
            openaiBox.visibility = if (id == rbOpenai.id) View.VISIBLE else View.GONE
            localBox.visibility = if (id == rbLocal.id) View.VISIBLE else View.GONE
        }
        provider.check(when (settings.provider) { "openai" -> rbOpenai.id; "local" -> rbLocal.id; else -> rbClaude.id })
        fields += { settings.provider = when (provider.checkedRadioButtonId) { rbOpenai.id -> "openai"; rbLocal.id -> "local"; else -> "claude" } }

        agendaSection()

        section("Schermo e standby")
        note("Lo schermo resta sempre acceso. Va in standby (schermo nero) quando glielo dici («vai in standby») oppure, " +
            "se la fotocamera è attiva, quando non vede nessuno per un po'; si riaccende appena vede qualcuno. Riconosce le " +
            "persone, non gli animali. Le immagini restano sul tablet: non si salvano e non si mandano da nessuna parte.")
        check("Usa la fotocamera per accorgersi se c'è qualcuno", settings.presenceEnabled) { settings.presenceEnabled = it }
        field("Minuti senza nessuno prima dello standby", settings.standbyMinutes.toString()) {
            settings.standbyMinutes = it.trim().toIntOrNull()?.coerceIn(1, 240) ?: settings.standbyMinutes
        }

        section("Umore e persone di casa")
        note("${settings.name} ha un umore che cambia nel tempo (energia, buonumore, affetto per ogni persona): si sente nel " +
            "tono e si vede sull'avatar. Con la fotocamera attiva riconosce le persone di casa dal volto e a chi non conosce " +
            "chiede il nome. Restano sul tablet solo i nomi e impronte numeriche dei volti, niente foto. Vale dal prossimo avvio.")
        check("Umore che cambia nel tempo", settings.moodEnabled) { settings.moodEnabled = it }
        check("Saluta per prima chi torna dopo qualche ora", settings.proactive) { settings.proactive = it }
        check("Riconosci le persone di casa (usa la fotocamera)", settings.familyEnabled) { settings.familyEnabled = it }

        section("Rete di sofIA (facoltativo)")
        note("Le sofIA di casa (questo tablet, i PC) si scambiano i documenti che creano e si mandano messaggi: un PDF " +
            "chiesto qui si apre anche sul PC, e viceversa. Stessa rete Wi-Fi e stesso codice della casa su tutte " +
            "(sul PC: configurazione di sofIA → Opzioni → Rete di sofIA). Vale dal prossimo avvio di ${settings.name}.")
        check("Parla con le altre sofIA di casa", settings.networkEnabled) { settings.networkEnabled = it }
        field("Nome di questa sofIA per le altre", settings.networkName) { settings.networkName = it }
        val netCode = field("Codice della casa (es. ABCD-EFGH-JKLM)", settings.networkCode) { settings.networkCode = it }
        button("Nuovo codice") { netCode.setText(Network.newCode()) }

        section("Home Assistant (facoltativo)")
        val haUrl = field("Indirizzo, es. http://homeassistant.local:8123", settings.haUrl) { settings.haUrl = it }
        val haToken = field("Token di accesso a lunga durata", settings.haToken, secret = true) { settings.haToken = it }
        button("Verifica la connessione") {
            val url = haUrl.text.toString()
            val token = haToken.text.toString()
            if (url.isBlank() || token.isBlank()) { toast("Scrivi indirizzo e token."); return@button }
            Thread { val (_, msg) = HomeAssistant(url, token).check(); runOnUiThread { toast(msg) } }.start()
        }
        note("Il token si crea in Home Assistant: il tuo profilo → Sicurezza → Token di accesso a lungo termine. " +
            "«Mostrami Home Assistant» apre l'app ufficiale se c'è, altrimenti questo indirizzo nel browser.")

        section("Avatar")
        note("Gli stessi del PC. Ognuno ricorda il suo aspetto personalizzato.")
        avatarList = RadioGroup(this).also { root.addView(it) }
        avatarStatus = TextView(this).apply { setPadding(0, dp(4), 0, dp(4)) }.also { root.addView(it) }
        button("✎  Personalizza avatar…") {
            if (settings.modelFile.exists()) startActivity(Intent(this, EditorActivity::class.java))
            else toast("Prima scarica o scegli un avatar.")
        }
        note("Colori di capelli, sopracciglia, occhi, pelle e vestiti; orecchie, coda e corna; grandezza della " +
            "testa e sorriso a riposo. Il modello non viene modificato: «Ripristina tutto» torna all'originale.")
        button("Avatar femminile: Sendagaya Shino") { useSample(SAMPLES[0]) }
        button("Avatar maschile: Sakurada Fumiriya") { useSample(SAMPLES[1]) }
        button("Un mio modello .vrm…") {
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK_VRM)
        }
        note("Modelli d'esempio di VRoid Studio, liberamente utilizzabili (si scaricano una volta sola). " +
            "Un tuo avatar si crea gratis con VRoid Studio (Esporta → VRM) o si scarica da VRoid Hub, rispettando la licenza.")
    }

    private fun refreshStatus() {
        val missing = mutableListOf<String>()
        if (!AndroidSettings.canDrawOverlays(this)) missing += "comparire sopra le altre app"
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) missing += "microfono"
        status.text = buildString {
            append(if (OverlayService.running) "● sofIA è attiva." else "○ sofIA è ferma.")
            if (missing.isNotEmpty()) append("\nPermessi mancanti: ${missing.joinToString(", ")}.")
            if (!settings.modelFile.exists()) append("\nManca l'avatar: scaricane uno qui sotto.")
        }
        refreshAvatars()
    }

    private fun avatarLabel(f: File): String {
        val base = SAMPLES.firstOrNull { it.file == f.name }?.label ?: f.name.removeSuffix(".vrm").removeSuffix(".VRM")
        return if (settings.lookFile(f).exists()) "$base  ✎ personalizzato" else base
    }

    private fun refreshAvatars() {
        avatarList.setOnCheckedChangeListener(null)
        avatarList.removeAllViews()
        val models = settings.installedModels()
        val current = settings.modelFile
        for (f in models) {
            val rb = RadioButton(this).apply { text = avatarLabel(f); id = View.generateViewId(); tag = f }
            avatarList.addView(rb)
            if (f == current) avatarList.check(rb.id)
        }
        avatarList.setOnCheckedChangeListener { group, id ->
            val f = group.findViewById<RadioButton>(id)?.tag as? File ?: return@setOnCheckedChangeListener
            selectModel(f)
        }
        avatarStatus.text = if (models.isEmpty()) "Nessun avatar: scegline uno qui sotto." else "In uso: ${avatarLabel(current)}"
    }

    /** Rende [f] l'avatar in uso; sofIA, se è attiva, lo carica subito. */
    private fun selectModel(f: File) {
        settings.modelFile = f
        SAMPLES.firstOrNull { it.file == f.name }?.let { sample ->
            // Come nella procedura guidata del PC: l'avatar d'esempio porta con sé voce e concordanze.
            genderGroup.check(if (sample.gender == "male") maleButton.id else femaleButton.id)
        }
        save()
        if (OverlayService.running) OverlayService.command(this, OverlayService.ACTION_RELOAD)
        refreshStatus()
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    // ------------------------------------------------------------------ avvio e permessi

    private fun requestPermissions() {
        val wanted = mutableListOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.READ_CALENDAR,
            Manifest.permission.WRITE_CALENDAR, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        if (settings.presenceEnabled) wanted += Manifest.permission.CAMERA
        val missing = wanted.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), PERMS)
        else askOverlay()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PERMS) { askOverlay(); refreshStatus() }
    }

    private fun askOverlay() {
        if (AndroidSettings.canDrawOverlays(this)) return
        AlertDialog.Builder(this)
            .setMessage("Per stare sopra le altre app sofIA ha bisogno del permesso «Mostra sopra altre app». " +
                "Nella schermata che si apre attivalo per sofIA, poi torna qui.")
            .setPositiveButton("Apri") { _, _ ->
                startActivity(Intent(AndroidSettings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            }
            .setNegativeButton("Annulla", null)
            .show()
    }

    // ------------------------------------------------------------------ impegni del calendario

    private lateinit var plansBox: LinearLayout

    private fun agendaSection() {
        section("Lettura degli impegni")
        note("All'orario scelto ${settings.name} legge a voce gli impegni del calendario (se non ce ne sono, sta zitta). " +
            "Si programma anche a voce: «ogni mattina alle 8 leggimi gli impegni di oggi».")
        plansBox = box()
        refreshPlans()

        val agenda = Agenda(this, settings)
        var time = "08:00"
        val timeButton = button("Orario: $time") {}
        timeButton.setOnClickListener {
            val (h, m) = time.split(":").map { it.toInt() }
            TimePickerDialog(this, { _, hh, mm ->
                time = String.format(java.util.Locale.ROOT, "%02d:%02d", hh, mm)
                timeButton.text = "Orario: $time"
            }, h, m, true).show()
        }
        val days = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val dayChecks = Agenda.DAY_NAMES.map { d ->
            CheckBox(this).apply { text = d.take(3); isChecked = true }.also { days.addView(it) }
        }
        root.addView(android.widget.HorizontalScrollView(this).apply { addView(days) })
        val which = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
        val today = RadioButton(this).apply { text = "Impegni di oggi"; id = View.generateViewId() }
        val tomorrow = RadioButton(this).apply { text = "Impegni di domani"; id = View.generateViewId() }
        which.addView(today); which.addView(tomorrow); which.check(today.id)
        root.addView(which)
        val who = EditText(this).apply { hint = "Di chi (vuoto = tutti), es. Daniele"; isSingleLine = true }
        root.addView(who)
        button("＋ Aggiungi la lettura") {
            val chosen = dayChecks.mapIndexedNotNull { i, cb -> if (cb.isChecked) i + 1 else null }.toSet()
            if (chosen.isEmpty()) { toast("Scegli almeno un giorno."); return@button }
            val person = who.text.toString().trim()
            if (person.isNotEmpty() && CalendarReader(this).calendarsFor(person) == null) {
                toast(CalendarReader(this).noAccount(person).substringBefore(" Chiedi")); return@button
            }
            agenda.add(Agenda.Plan(time, chosen, which.checkedRadioButtonId == tomorrow.id, person))
            who.setText("")
            refreshPlans()
        }
        field("Avviso prima di ogni impegno (minuti, 0 = no)", settings.reminderMinutes.toString()) {
            settings.reminderMinutes = it.toIntOrNull()?.coerceIn(0, 24 * 60) ?: 0
        }.inputType = InputType.TYPE_CLASS_NUMBER
        button("Prova: leggi gli impegni di oggi") {
            Thread {
                val text = Agenda(this, settings).compose(Agenda.Plan("00:00", Agenda.ALL_DAYS, false, ""))
                runOnUiThread {
                    if (text == null) toast("Oggi non ci sono impegni (o manca il permesso del calendario).")
                    else if (OverlayService.running) { OverlayService.announce(this, text); toast("Te li legge ${settings.name}.") }
                    else AlertDialog.Builder(this).setMessage(text).setPositiveButton("OK", null).show()
                }
            }.start()
        }
    }

    private fun refreshPlans() {
        plansBox.removeAllViews()
        val agenda = Agenda(this, settings)
        val plans = agenda.plans()
        if (plans.isEmpty()) note("Nessuna lettura programmata.", plansBox)
        plans.forEachIndexed { i, p ->
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = android.view.Gravity.CENTER_VERTICAL }
            row.addView(TextView(this).apply { text = p.describe() }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            row.addView(Button(this).apply {
                text = "✕"
                contentDescription = "Togli"
                setOnClickListener { agenda.remove(i + 1); refreshPlans() }
            })
            plansBox.addView(row)
        }
    }

    private fun kioskSection() {
        section("Modalità chiosco")
        if (!Kiosk.isOwner(this)) {
            note("Per un dispositivo dedicato a ${settings.name}: non si chiude mai, Home e Indietro riportano sempre a lei, " +
                "niente notifiche né app recenti, e le altre app si aprono solo quando le apre lei.\n\n" +
                "Si attiva una volta sola dal PC, con il dispositivo collegato via USB (debug USB attivo) e SENZA account " +
                "(Google o altri) configurati: se ce ne sono, toglili o ripristina il dispositivo e salta l'accesso. Poi:")
            root.addView(TextView(this).apply {
                text = "adb shell dpm set-device-owner $packageName/.KioskAdmin"
                setTextIsSelectable(true)
                typeface = Typeface.MONOSPACE
                textSize = 13f
                setPadding(0, dp(8), 0, dp(8))
            })
            note("Prima concedi i permessi qui sotto e scegli l'avatar. Dopo il comando premi Home: il chiosco parte.")
            return
        }
        val active = Kiosk.active(this)
        root.addView(TextView(this).apply {
            text = if (active) "● Attiva: ${settings.name} non si chiude mai." else "○ Disattivata (${settings.name} è ancora proprietaria del dispositivo)."
            setPadding(0, 0, 0, dp(6))
        })
        val pin = field("PIN per aprire queste impostazioni (consigliato)", settings.kioskPin, secret = true) { settings.kioskPin = it }
        pin.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
        if (active) {
            if (settings.kioskPin.isEmpty()) note("Senza PIN chiunque può aprire queste impostazioni dal menu di ${settings.name} e uscire dal chiosco.")
            button("Esci dalla modalità chiosco") {
                save()
                Kiosk.leave(this)
                toast("Chiosco disattivato: il dispositivo funziona di nuovo normalmente.")
                recreate()
            }
        } else {
            button("Attiva la modalità chiosco") {
                save()
                settings.kiosk = true
                startActivity(Intent(this, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                finish()
            }
            button("Togli a ${settings.name} il controllo del dispositivo") {
                AlertDialog.Builder(this)
                    .setMessage("Il chiosco non si potrà più riattivare senza rifare il comando adb dal PC. Dopo puoi anche disinstallare l'app.")
                    .setPositiveButton("Togli") { _, _ -> Kiosk.releaseOwnership(this); recreate() }
                    .setNegativeButton("Annulla", null)
                    .show()
            }
        }
    }

    private fun askHomeRole() {
        if (HomeActivity.isDefaultHome(this)) { toast("sofIA è già la schermata Home."); return }
        val rm = if (Build.VERSION.SDK_INT >= 29) getSystemService(android.app.role.RoleManager::class.java) else null
        if (rm != null && rm.isRoleAvailable(android.app.role.RoleManager.ROLE_HOME)) {
            startActivityForResult(rm.createRequestRoleIntent(android.app.role.RoleManager.ROLE_HOME), HOME_ROLE)
        } else {
            startActivity(Intent(AndroidSettings.ACTION_HOME_SETTINGS))
        }
    }

    private fun startSofia() {
        save()
        when {
            !AndroidSettings.canDrawOverlays(this) -> { toast("Prima concedi i permessi."); requestPermissions() }
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED -> requestPermissions()
            !settings.modelFile.exists() -> toast("Prima scarica o scegli un avatar.")
            else -> {
                // Riavvia, così legge le impostazioni appena salvate.
                if (OverlayService.running) stopService(Intent(this, OverlayService::class.java))
                root.postDelayed({ OverlayService.start(this); finish() }, if (OverlayService.running) 400 else 0)
            }
        }
    }

    // ------------------------------------------------------------------ modelli del cervello

    private fun pickModel(baseUrl: String, key: String, target: EditText) {
        toast("Chiedo l'elenco dei modelli…")
        Thread {
            val result = runCatching { OpenAICompatibleBrain.listModels(baseUrl, key) }
            runOnUiThread {
                result.onSuccess { models ->
                    if (models.isEmpty()) toast("Il servizio non ha modelli.")
                    else AlertDialog.Builder(this).setTitle("Modello")
                        .setItems(models.toTypedArray()) { _, i -> target.setText(models[i]) }.show()
                }.onFailure { toast("Non riesco ad avere l'elenco: ${it.message}") }
            }
        }.start()
    }

    // ------------------------------------------------------------------ avatar

    private class Sample(val label: String, val file: String, val url: String, val gender: String)

    private fun useSample(sample: Sample) {
        val dest = File(settings.modelsDir, sample.file)
        if (dest.exists()) { selectModel(dest); return }
        avatarStatus.text = "Scarico ${sample.label}…"
        Thread {
            val result = runCatching {
                var conn = URL(sample.url).openConnection() as HttpURLConnection
                var hops = 0
                while (conn.responseCode in 300..399 && hops++ < 5) {
                    val next = URL(conn.url, conn.getHeaderField("Location"))
                    conn.disconnect()
                    conn = next.openConnection() as HttpURLConnection
                }
                if (conn.responseCode != 200) error("il server ha risposto ${conn.responseCode}")
                ZipInputStream(conn.inputStream.buffered()).use { zip ->
                    while (true) {
                        val entry = zip.nextEntry ?: error("l'archivio non contiene un file .vrm")
                        if (entry.name.lowercase().endsWith(".vrm")) { saveModel(dest) { out -> zip.copyTo(out) }; break }
                    }
                }
            }
            runOnUiThread {
                result.onSuccess { selectModel(dest); toast("Avatar pronto: ${sample.label}.") }
                    .onFailure { toast("Download non riuscito: ${it.message}") }
                refreshStatus()
            }
        }.start()
    }

    private fun saveModel(dest: File, write: (java.io.OutputStream) -> Unit) {
        val tmp = File(settings.modelsDir, "download.tmp")
        tmp.outputStream().use(write)
        if (tmp.length() < 1024) { tmp.delete(); error("file troppo piccolo") }
        if (!tmp.renameTo(dest)) { tmp.delete(); error("non riesco a salvarlo") }
    }

    private fun displayName(uri: Uri): String {
        val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: "avatar.vrm"
        val clean = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim().ifBlank { "avatar.vrm" }
        return if (clean.lowercase().endsWith(".vrm")) clean else "$clean.vrm"
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val uri = data?.data
        if (requestCode != PICK_VRM || resultCode != RESULT_OK || uri == null) return
        val dest = File(settings.modelsDir, displayName(uri))
        Thread {
            val result = runCatching {
                val input = contentResolver.openInputStream(uri) ?: error("file non leggibile")
                input.buffered().use { bis ->
                    val head = ByteArray(4)
                    bis.mark(8); bis.read(head); bis.reset()
                    if (String(head, Charsets.US_ASCII) != "glTF") error("non è un modello VRM (glTF binario)")
                    saveModel(dest) { out -> bis.copyTo(out) }
                }
            }
            runOnUiThread {
                result.onSuccess { selectModel(dest); toast("Avatar pronto.") }.onFailure { toast("Modello non valido: ${it.message}") }
                refreshStatus()
            }
        }.start()
    }

    companion object {
        private const val PERMS = 1
        private const val PICK_VRM = 2
        private const val HOME_ROLE = 3
        // Gli stessi modelli d'esempio di VRoid Studio della procedura guidata desktop (backend/sofia/profile.py).
        private val SAMPLES = listOf(
            Sample("Sendagaya Shino", "sendagaya_shino.vrm", "https://opengameart.org/sites/default/files/sendagaya_shino.zip", "female"),
            Sample("Sakurada Fumiriya", "sakurada_fumiriya.vrm", "https://opengameart.org/sites/default/files/sakurada_fumiriya.zip", "male"),
        )
    }
}
