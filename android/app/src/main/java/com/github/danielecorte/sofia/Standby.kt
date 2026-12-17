package com.github.danielecorte.sofia

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout

/**
 * Schermo di sofIA sul tablet: resta sempre acceso, finché
 *  - glielo dici («vai in standby»): si riaccende quando ti allontani e poi torna qualcuno, con la parola di
 *    attivazione, toccando lo schermo o quando deve dire qualcosa;
 *  - oppure la fotocamera non vede nessuno (persone, non il gatto) per [Settings.standbyMinutes] minuti: si riaccende
 *    appena vede di nuovo qualcuno.
 * Lo standby è uno schermo nero con la luminosità al minimo (non lo spegnimento vero): così la fotocamera continua a
 * funzionare, cosa che a schermo spento molti tablet non permettono.
 */
class Standby(
    private val ctx: Context,
    private val settings: Settings,
    private val onFrame: ((() -> Bitmap) -> Unit)? = null, // riconoscimento dei volti (persone di casa)
    private val busy: () -> Boolean,
) {
    private val main = Handler(Looper.getMainLooper())
    private val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var keepOn: PowerManager.WakeLock? = null
    private var presence: Presence? = null
    private var curtain: View? = null

    /** In standby adesso. */
    var asleep = false
        private set
    /** Messa in standby a voce: la presenza la risveglia solo dopo che la stanza è rimasta vuota per un po'. */
    private var held = false
    private var lastPerson = SystemClock.elapsedRealtime()
    private var lastActivity = SystemClock.elapsedRealtime()

    private val tick = object : Runnable {
        override fun run() {
            check()
            main.postDelayed(this, 10_000)
        }
    }

    @SuppressLint("WakelockTimeout")
    fun start() {
        @Suppress("DEPRECATION") // FLAG_KEEP_SCREEN_ON vale solo per una finestra visibile: a bolla la nostra non lo è
        keepOn = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK, "sofia:schermo").apply { setReferenceCounted(false); acquire() }
        if (settings.presenceEnabled) {
            presence = Presence(ctx, onFrame) { main.post { onPerson() } }.also { it.start() }
        }
        main.postDelayed(tick, 10_000)
    }

    fun stop() {
        main.removeCallbacks(tick)
        presence?.stop()
        wake()
        runCatching { keepOn?.release() }
    }

    /** Qualcuno ha toccato lo schermo o parlato con lei. */
    fun activity() {
        lastActivity = SystemClock.elapsedRealtime()
    }

    private fun onPerson() {
        lastPerson = SystemClock.elapsedRealtime()
        if (asleep && !held) {
            Log.i(TAG, "c'è qualcuno: mi sveglio")
            wake()
        }
    }

    private fun check() {
        val now = SystemClock.elapsedRealtime()
        val p = presence ?: return
        // Dopo «vai in standby» la presenza torna a valere quando non si vede nessuno da 20 secondi.
        if (held && now - lastPerson > 20_000) held = false
        if (asleep || busy()) return
        val cameraWorks = now - p.lastFrameAt < 60_000 // fotocamera bloccata o presa da un'altra app: meglio restare accesa
        val idleFor = now - maxOf(lastPerson, lastActivity)
        if (cameraWorks && idleFor > settings.standbyMinutes * 60_000L) {
            Log.i(TAG, "nessuno da ${idleFor / 60_000} minuti: standby")
            sleep(manual = false)
        }
    }

    /** Standby: schermo nero, luminosità al minimo. */
    @SuppressLint("ClickableViewAccessibility")
    fun sleep(manual: Boolean) = main.post {
        held = manual
        lastActivity = SystemClock.elapsedRealtime()
        if (asleep) return@post
        asleep = true
        val v = FrameLayout(ctx).apply {
            setBackgroundColor(Color.BLACK)
            setOnTouchListener { _, e -> if (e.actionMasked == MotionEvent.ACTION_DOWN) { activity(); wake() }; true }
        }
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            PixelFormat.OPAQUE,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            screenBrightness = 0f
            screenOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            if (Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        runCatching { wm.addView(v, lp); curtain = v }.onFailure { Log.w(TAG, "standby", it); asleep = false }
    }

    fun wake() = main.post {
        held = false
        lastActivity = SystemClock.elapsedRealtime()
        if (!asleep) return@post
        asleep = false
        curtain?.let { runCatching { wm.removeView(it) } }
        curtain = null
    }

    companion object {
        private const val TAG = "SofiaStandby"
    }
}
