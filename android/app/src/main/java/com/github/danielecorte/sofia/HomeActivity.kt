package com.github.danielecorte.sofia

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.provider.Settings as AndroidSettings
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * sofIA come schermata Home (launcher): non c'è un elenco di app, c'è solo lei.
 * Le app si aprono chiedendogliele. Premendo Home sofIA torna a tutto schermo; all'accensione parte da sola.
 * Questa schermata si vede solo per un attimo, o se sofIA è ferma: allora offre di riavviarla.
 */
class HomeActivity : Activity() {
    private lateinit var settings: Settings
    private lateinit var stopped: LinearLayout
    private lateinit var androidSettingsButton: Button
    private var autoStartTried = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = Settings(this)
        buildUi()
    }

    override fun onResume() {
        super.onResume()
        val kiosk = Kiosk.active(this)
        Kiosk.enter(this)
        when {
            OverlayService.running -> OverlayService.command(this, OverlayService.ACTION_SHOW)
            // All'accensione (e la prima volta che diventa la Home) parte da sola, se è pronta;
            // nel chiosco riparte sempre, anche se qualcosa l'ha fermata.
            (kiosk || !autoStartTried) && ready() -> OverlayService.start(this)
        }
        autoStartTried = true
        androidSettingsButton.visibility = if (kiosk) View.GONE else View.VISIBLE
        stopped.visibility = if (OverlayService.running) View.INVISIBLE else View.VISIBLE
        stopped.postDelayed({ stopped.visibility = if (OverlayService.running) View.INVISIBLE else View.VISIBLE }, 800)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Una Home non si chiude: Indietro riporta sofIA.
        if (OverlayService.running) OverlayService.command(this, OverlayService.ACTION_SHOW)
    }

    private fun ready() = AndroidSettings.canDrawOverlays(this) &&
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED &&
        settings.modelFile.exists()

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            // Lo stesso sfondo della scena, così il passaggio non si nota.
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Color.parseColor("#FBE9F1"), Color.parseColor("#E9DCF3"), Color.parseColor("#C9B8DE")))
            // Un tocco sullo sfondo (se sofIA è a bolla) la riporta a tutto schermo.
            setOnClickListener { if (OverlayService.running) OverlayService.command(this@HomeActivity, OverlayService.ACTION_SHOW) }
        }
        stopped = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL }
        stopped.addView(TextView(this).apply {
            text = "${settings.name} è ferma."
            textSize = 20f
            setTextColor(Color.parseColor("#5B4370"))
            setPadding(0, 0, 0, dp(16))
        })
        fun button(label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            isAllCaps = false
            minWidth = dp(260)
            setOnClickListener { onClick() }
        }.also { stopped.addView(it) }
        button("▶  Avvia ${settings.name}") {
            if (ready()) { OverlayService.start(this); stopped.visibility = View.INVISIBLE }
            else startActivity(Intent(this, MainActivity::class.java))
        }
        button("Impostazioni di ${settings.name}") { startActivity(Intent(this, MainActivity::class.java)) }
        // Via d'uscita se qualcosa non va: da qui si può anche tornare al launcher di prima.
        androidSettingsButton = button("Impostazioni di Android") { startActivity(Intent(AndroidSettings.ACTION_SETTINGS)) }
        root.addView(stopped)
        setContentView(root)
    }

    companion object {
        /** sofIA è la schermata Home predefinita? */
        fun isDefaultHome(ctx: Context): Boolean = ctx.packageManager
            .resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY)
            ?.activityInfo?.packageName == ctx.packageName
    }
}
