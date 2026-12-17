package com.github.danielecorte.sofia

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.Outline
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings as AndroidSettings
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import kotlin.math.abs

/**
 * sofIA sopra tutte le app.
 * - A tutto schermo: copre le altre app (sfondo pieno), con la scena 3D in una WebView.
 * - A bolla: quando apre il calendario, Home Assistant o un'altra app si riduce a un cerchietto
 *   trascinabile; un tocco la riporta a tutto schermo.
 */
class OverlayService : Service(), Assistant.Ui {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var wm: WindowManager
    private lateinit var settings: Settings
    private lateinit var webView: WebView
    private lateinit var fullRoot: FrameLayout
    private lateinit var bubble: ImageView
    private var assistant: Assistant? = null
    private var wifi: Wifi? = null
    private var agendaThread: Thread? = null
    private var network: Network? = null
    private var standby: Standby? = null
    private var minimized = false
    private var bubbleX = 0
    private var bubbleY = 0
    private var assistantState = "idle"
    private var musicSeconds = 0

    /**
     * Ogni secondo: c'è musica (Spotify, radio, podcast...)? Allora la scena balla.
     * Conta solo con sofIA in attesa e dopo 2 secondi di fila, così la sua stessa voce non la fa ballare.
     */
    private val musicCheck = object : Runnable {
        override fun run() {
            val active = getSystemService(AudioManager::class.java).isMusicActive && assistantState == "idle"
            musicSeconds = if (active) musicSeconds + 1 else 0
            if (!minimized) send(JSONObject().put("type", "music").put("playing", musicSeconds >= 2))
            main.postDelayed(this, 1000)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        settings = Settings(this)
        startForegroundNotification()
        if (!AndroidSettings.canDrawOverlays(this)) {
            Log.w(TAG, "manca il permesso di comparire sopra le altre app")
            stopSelf()
            return
        }
        createFullWindow()
        createBubble()
        assistant = Assistant(this, settings, this)
        main.postDelayed(musicCheck, 1000)
        wifi = Wifi(this, ::send, ::expand, ::minimize).also { it.start() }
        startAgenda()
        standby = Standby(this, settings, assistant?.family?.let { f -> { frame: () -> android.graphics.Bitmap -> f.onFrame(frame) } }) {
            assistantState != "idle"
        }.also { it.start() }
        if (settings.networkEnabled && settings.networkCode.isNotBlank()) {
            network = Network(this, settings) { text -> assistant?.announce(text) }.also { it.start() }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> if (!Kiosk.active(this)) stopSelf()
            ACTION_SHOW -> expand()
            ACTION_MINIMIZE -> minimize()
            ACTION_ANNOUNCE -> intent.getStringExtra(EXTRA_TEXT)?.let { assistant?.announce(it) }
            ACTION_RELOAD -> main.post { if (::webView.isInitialized) webView.reload() } // nuovo avatar o nuovo aspetto
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        main.removeCallbacks(musicCheck)
        wifi?.stop()
        agendaThread?.interrupt()
        network?.stop()
        standby?.stop()
        assistant?.shutdown()
        if (::fullRoot.isInitialized) {
            runCatching { wm.removeView(fullRoot) }
            runCatching { if (bubble.isAttachedToWindow) wm.removeView(bubble) }
            webView.destroy()
        }
        super.onDestroy()
    }

    // ------------------------------------------------------------------ notifica (servizio in primo piano)

    private fun startForegroundNotification() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "sofIA attiva", NotificationManager.IMPORTANCE_LOW))
        fun action(a: String, code: Int) = PendingIntent.getService(this, code,
            Intent(this, OverlayService::class.java).setAction(a), PendingIntent.FLAG_IMMUTABLE)
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("${settings.name} è attiva")
            .setContentText("Tocca per mostrarla a tutto schermo")
            .setContentIntent(action(ACTION_SHOW, 1))
            .setOngoing(true)
        if (!Kiosk.active(this)) builder.addAction(Notification.Action.Builder(null, "Chiudi", action(ACTION_STOP, 2)).build())
        val notification = builder.build()
        // La fotocamera serve per lo standby automatico (accorgersi se c'è qualcuno), solo se è permessa.
        val camera = settings.presenceEnabled && checkSelfPermission(android.Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (Build.VERSION.SDK_INT >= 30) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
            (if (camera) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0))
        else startForeground(1, notification)
    }

    // ------------------------------------------------------------------ finestra a tutto schermo

    private fun fullParams() = WindowManager.LayoutParams(
        WindowManager.LayoutParams.MATCH_PARENT,
        WindowManager.LayoutParams.MATCH_PARENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
        PixelFormat.TRANSLUCENT, // mentre si allarga dalla bolla, fuori dal cerchio si vede l'app sotto
    ).apply {
        gravity = Gravity.TOP or Gravity.START
        // Il tablet sta sempre in orizzontale sul suo supporto (in tutti e due i versi).
        screenOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
        if (Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
    }

    /**
     * A bolla la scena resta viva (deve finire di parlare) ma in una finestra di 1 pixel che non
     * prende né tocchi né tastiera: le altre app si usano normalmente.
     */
    private fun hiddenParams() = WindowManager.LayoutParams(
        1, 1,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; alpha = 0f }

    @SuppressLint("SetJavaScriptEnabledInWebView")
    private fun createFullWindow() {
        val loader = assetLoader(this, settings)
        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#E9DCF3"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false // la voce parte senza un tocco
            settings.allowFileAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    loader.shouldInterceptRequest(request.url)
            }
            addJavascriptInterface(Bridge(), "SofiaNative")
            setOnTouchListener { _, _ -> standby?.activity(); false }
            loadUrl("https://appassets.androidplatform.net/assets/web/index.html")
        }
        fullRoot = object : FrameLayout(this) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                // Indietro chiude il campo di testo; per il resto sofIA resta dov'è (riducila dal menu o a voce).
                if (event.keyCode == KeyEvent.KEYCODE_BACK) {
                    if (event.action == KeyEvent.ACTION_UP) {
                        webView.evaluateJavascript("document.getElementById('text-form').classList.add('hidden')", null)
                    }
                    return true
                }
                return super.dispatchKeyEvent(event)
            }
        }
        fullRoot.addView(webView, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        wm.addView(fullRoot, fullParams())
    }

    // ------------------------------------------------------------------ bolla

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun bubbleParams() = WindowManager.LayoutParams(
        dp(64), dp(64),
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; x = bubbleX; y = bubbleY }

    @SuppressLint("ClickableViewAccessibility")
    private fun createBubble() {
        val metrics = resources.displayMetrics
        bubbleX = metrics.widthPixels - dp(76)
        bubbleY = metrics.heightPixels / 3
        bubble = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            setPadding(dp(3), dp(3), dp(3), dp(3))
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.parseColor("#F3E8F8")); setStroke(dp(3), STATE_COLORS.getValue("idle")) }
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) = outline.setOval(0, 0, view.width, view.height)
            }
            clipToOutline = true
            elevation = dp(6).toFloat()
            contentDescription = "Torna a tutto schermo"
        }
        // La sua testa, dall'ultima volta che si è ridotta (finché non c'è, l'icona).
        val saved = runCatching { android.graphics.BitmapFactory.decodeFile(portraitFile.path) }.getOrNull()
        if (saved != null) bubble.setImageBitmap(saved) else bubble.setImageResource(R.drawable.sofia_icon)
        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var dragging = false
        bubble.setOnTouchListener { v, e ->
            val lp = v.layoutParams as WindowManager.LayoutParams
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { downX = e.rawX; downY = e.rawY; startX = lp.x; startY = lp.y; dragging = false }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - downX
                    val dy = e.rawY - downY
                    if (dragging || abs(dx) > dp(8) || abs(dy) > dp(8)) {
                        dragging = true
                        lp.x = startX + dx.toInt(); lp.y = startY + dy.toInt()
                        bubbleX = lp.x; bubbleY = lp.y
                        wm.updateViewLayout(v, lp)
                    }
                }
                MotionEvent.ACTION_UP -> if (!dragging) expand()
            }
            true
        }
    }

    // ------------------------------------------------------------------ Assistant.Ui

    override fun send(msg: JSONObject) {
        val js = "window.__sofiaReceive && window.__sofiaReceive(${msg})"
        main.post { if (::webView.isInitialized) webView.evaluateJavascript(js, null) }
    }

    override fun minimize() {
        main.post {
            if (minimized || !::fullRoot.isInitialized) return@post
            minimized = true
            hideKeyboard()
            // Prima di nasconderla le si fa il ritratto per la bolla (com'è adesso: aspetto, umore, espressione).
            var done = false
            val shrink = Runnable {
                if (done) return@Runnable
                done = true
                if (!minimized) return@Runnable
                wm.updateViewLayout(fullRoot, hiddenParams())
                bubble.scaleX = 1f; bubble.scaleY = 1f
                if (!bubble.isAttachedToWindow) wm.addView(bubble, bubbleParams())
            }
            webView.evaluateJavascript("window.__sofiaPortrait ? window.__sofiaPortrait(${dp(64)}) : ''") { r ->
                setPortrait(r)
                shrink.run()
            }
            main.postDelayed(shrink, 400) // se la pagina non risponde, si riduce lo stesso
        }
    }

    private val portraitFile by lazy { java.io.File(filesDir, "bolla.png") }

    /** [js] è la stringa JSON restituita da __sofiaPortrait: un'immagine PNG in data URL, o vuota. */
    private fun setPortrait(js: String?) {
        val url = runCatching { org.json.JSONArray("[$js]").getString(0) }.getOrNull() ?: return
        if (!url.startsWith("data:image/png;base64,")) return
        val bytes = runCatching { android.util.Base64.decode(url.substringAfter(','), android.util.Base64.DEFAULT) }.getOrNull() ?: return
        val bmp = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return
        bubble.setImageBitmap(bmp)
        Thread { runCatching { portraitFile.writeBytes(bytes) } }.start()
    }

    override fun standby() { standby?.sleep(manual = true) }

    override fun awake() { standby?.wake() }

    override fun expand() {
        standby?.wake()
        main.post {
            if (!minimized || !::fullRoot.isInitialized) return@post
            minimized = false
            if (!bubble.isAttachedToWindow) { wm.updateViewLayout(fullRoot, fullParams()); return@post }
            // La bolla si raccoglie un attimo e scoppia, e lei si allarga in cerchio dal punto della bolla fino a tutto schermo.
            val lp = bubble.layoutParams as WindowManager.LayoutParams
            val r = bubble.width / 2f
            val cx = lp.x + r
            val cy = lp.y + r
            BubblePop.tween(bubble, 130, end = {
                if (!minimized) {
                    webView.visibility = View.INVISIBLE
                    wm.updateViewLayout(fullRoot, fullParams())
                    growFrom(cx, cy, r * 0.85f)
                }
            }) { bubble.scaleX = 1f - 0.15f * it; bubble.scaleY = bubble.scaleX }
        }
    }

    /** Appena la finestra è di nuovo grande: lo scoppio e il cerchio con la sua testa che si allarga (vedi BubblePop). */
    private fun growFrom(cx: Float, cy: Float, r: Float) {
        var started = false
        val start = {
            if (!started) {
                started = true
                val portrait = (bubble.drawable as? android.graphics.drawable.BitmapDrawable)?.bitmap
                // La bolla resta finché il cerchio non è disegnato al suo posto, così tra i due non c'è un vuoto.
                main.postDelayed({
                    if (!minimized) runCatching { wm.removeView(bubble) }
                    bubble.scaleX = 1f; bubble.scaleY = 1f
                }, 120)
                if (fullRoot.width > 1) BubblePop(this, cx, cy, r, portrait, Color.parseColor("#E9DCF3")) {
                    webView.visibility = View.VISIBLE
                }.start(fullRoot)
                else webView.visibility = View.VISIBLE
            }
        }
        fullRoot.viewTreeObserver.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                if (fullRoot.width <= 1) return true
                fullRoot.viewTreeObserver.removeOnPreDrawListener(this)
                start()
                return true
            }
        })
        main.postDelayed({ start() }, 500) // se la finestra tarda, almeno torna visibile
    }

    override fun openWifi() { wifi?.open() }

    /** Ogni 30 secondi: letture programmate degli impegni e avvisi prima degli impegni. */
    private fun startAgenda() {
        val agenda = Agenda(this, settings)
        agendaThread = Thread({
            while (!Thread.currentThread().isInterrupted) {
                try {
                    agenda.due().forEach { text -> assistant?.announce(text) }
                    Thread.sleep(30_000)
                } catch (e: InterruptedException) {
                    return@Thread
                } catch (e: Exception) {
                    Log.w(TAG, "impegni", e)
                    runCatching { Thread.sleep(30_000) }.onFailure { return@Thread }
                }
            }
        }, "sofia-impegni").apply { isDaemon = true; start() }
    }

    override fun onState(state: String) {
        main.post {
            assistantState = state
            if (state != "idle") {
                musicSeconds = 0
                standby?.activity() // in conversazione non va in standby
            }
            (bubble.background as? GradientDrawable)?.setStroke(dp(3), STATE_COLORS[state] ?: STATE_COLORS.getValue("idle"))
        }
    }

    private fun hideKeyboard() {
        getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(fullRoot.windowToken, 0)
    }

    // ------------------------------------------------------------------ menu (tieni premuto)

    private fun showMenu() {
        val themed = ContextThemeWrapper(this, android.R.style.Theme_Material_Light_Dialog_Alert)
        val mic = assistant?.micEnabled ?: true
        // Nel chiosco sofIA non si chiude: niente «Chiudi» (le impostazioni chiedono il PIN).
        val items = arrayOf("Riduci a bolla", "Scrivi un messaggio", if (mic) "Disattiva il microfono" else "Attiva il microfono",
            "Wi-Fi…", "Personalizza avatar…", "Impostazioni…", "Chiudi ${settings.name}").let { if (Kiosk.active(this)) it.copyOfRange(0, 6) else it }
        val dialog = AlertDialog.Builder(themed)
            .setTitle(settings.name)
            .setItems(items) { _, which ->
                when (which) {
                    0 -> minimize()
                    1 -> webView.evaluateJavascript("window.__sofiaTray && window.__sofiaTray('text')", null)
                    2 -> assistant?.micEnabled = !mic
                    3 -> openWifi()
                    4 -> {
                        minimize()
                        startActivity(Intent(this, EditorActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                    5 -> {
                        minimize()
                        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                    6 -> if (!Kiosk.active(this)) stopSelf()
                }
            }
            .create()
        dialog.window?.setType(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY)
        dialog.show()
    }

    // ------------------------------------------------------------------ ponte JavaScript

    private inner class Bridge {
        @JavascriptInterface
        fun getConfig(): String = JSONObject()
            .put("platform", "android")
            .put("name", settings.name)
            .put("model", settings.modelFile.let { f -> if (f.exists()) "/models/${android.net.Uri.encode(f.name)}?v=${f.lastModified()}" else "" })
            .put("look", Look.read(settings.lookFile(settings.modelFile)) ?: JSONObject.NULL)
            .toString()

        @JavascriptInterface
        fun send(json: String) {
            val msg = runCatching { JSONObject(json) }.getOrNull() ?: return
            if (msg.optString("type").startsWith("wifi_")) { wifi?.handle(msg); return }
            assistant?.handleMessage(msg)
        }

        @JavascriptInterface
        fun menu() = main.post { showMenu() }.let { }

        @JavascriptInterface
        fun focusInput() {
            main.post {
                webView.requestFocus()
                getSystemService(InputMethodManager::class.java).showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT)
            }
        }
    }

    companion object {
        private const val TAG = "sofia.overlay"
        private const val CHANNEL = "sofia"
        const val ACTION_STOP = "com.github.danielecorte.sofia.STOP"
        const val ACTION_SHOW = "com.github.danielecorte.sofia.SHOW"
        const val ACTION_MINIMIZE = "com.github.danielecorte.sofia.MINIMIZE"
        const val ACTION_RELOAD = "com.github.danielecorte.sofia.RELOAD"
        const val ACTION_ANNOUNCE = "com.github.danielecorte.sofia.ANNOUNCE"
        const val EXTRA_TEXT = "text"
        @Volatile var running = false
            private set

        private val STATE_COLORS = mapOf(
            "idle" to Color.parseColor("#C9B8DE"),
            "listening" to Color.parseColor("#4CAF50"),
            "thinking" to Color.parseColor("#FFB300"),
            "speaking" to Color.parseColor("#E2588F"),
        )

        /** Pagine dell'app (assets/web) e avatar (cartella dei modelli) con un'origine https, come vuole la WebView. */
        fun assetLoader(ctx: Context, settings: Settings): WebViewAssetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(ctx))
            .addPathHandler("/models/", WebViewAssetLoader.InternalStoragePathHandler(ctx, settings.modelsDir))
            .build()

        fun start(ctx: Context) = ctx.startForegroundService(Intent(ctx, OverlayService::class.java))
        fun announce(ctx: Context, text: String) =
            ctx.startService(Intent(ctx, OverlayService::class.java).setAction(ACTION_ANNOUNCE).putExtra(EXTRA_TEXT, text))
        fun command(ctx: Context, action: String) = ctx.startService(Intent(ctx, OverlayService::class.java).setAction(action))
    }
}
