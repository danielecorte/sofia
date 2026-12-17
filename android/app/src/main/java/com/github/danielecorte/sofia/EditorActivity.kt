package com.github.danielecorte.sofia

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject

/**
 * L'editor dell'avatar del desktop (renderer/editor.*) in una schermata Android:
 * colori, orecchie, coda, corna, testa e sorriso, salvati accanto al modello come sul PC.
 */
class EditorActivity : Activity() {
    private lateinit var settings: Settings
    private lateinit var webView: WebView

    @SuppressLint("SetJavaScriptEnabledInWebView")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = Settings(this)
        actionBar?.hide()
        val loader = OverlayService.assetLoader(this, settings)
        webView = WebView(this).apply {
            setBackgroundColor(Color.WHITE)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            webChromeClient = WebChromeClient() // conferme e avvisi di editor.js (confirm/alert)
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    loader.shouldInterceptRequest(request.url)
            }
            addJavascriptInterface(Bridge(), "SofiaEditor")
            loadUrl("https://appassets.androidplatform.net/assets/web/editor.html")
        }
        // Android 15: la pagina va da bordo a bordo, sotto la barra di stato e quella dei tasti. La WebView ignora il
        // padding, quindi lo spazio lo lascia un contenitore.
        val root = android.widget.FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#E0457B")); addView(webView) }
        setContentView(root)
        if (android.os.Build.VERSION.SDK_INT >= 35) root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    override fun onResume() {
        super.onResume()
        if (OverlayService.running) OverlayService.command(this, OverlayService.ACTION_MINIMIZE)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Come «Annulla»: chiede conferma se ci sono modifiche non salvate.
        webView.evaluateJavascript("document.getElementById('btn-cancel').click()", null)
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    private inner class Bridge {
        @JavascriptInterface
        fun info(): String {
            val model = settings.modelFile
            if (!model.exists()) return JSONObject().put("model", "").toString()
            return JSONObject()
                .put("model", "/models/${Uri.encode(model.name)}?v=${model.lastModified()}")
                .put("name", model.name)
                .put("look", Look.read(settings.lookFile(model)) ?: JSONObject.NULL)
                .toString()
        }

        /** Salva l'aspetto: stringa vuota se è andato bene, altrimenti il motivo. */
        @JavascriptInterface
        fun save(json: String): String {
            val model = settings.modelFile
            if (!model.exists()) return "nessun modello"
            val clean = Look.clean(runCatching { JSONObject(json) }.getOrNull())
            return try {
                settings.lookFile(model).writeText(clean.toString(1))
                // L'avatar riparte col nuovo aspetto.
                if (OverlayService.running) OverlayService.command(this@EditorActivity, OverlayService.ACTION_RELOAD)
                ""
            } catch (e: Exception) {
                e.message ?: "errore di scrittura"
            }
        }

        @JavascriptInterface
        fun close() = runOnUiThread { finish() }
    }
}
