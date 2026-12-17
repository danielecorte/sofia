package com.github.danielecorte.sofia

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiConfiguration
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings as AndroidSettings
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * Senza connessione sofIA apre un fumetto con le reti Wi-Fi vicine e chiede la password.
 *
 * Collegarsi da sé a una rete, da Android 10 in poi, è permesso solo alla proprietaria del dispositivo
 * (modalità chiosco): altrimenti il fumetto lo dice e apre il pannello Wi-Fi di Android.
 * Messaggi con la scena: wifi_setup / wifi_status verso la pagina; wifi_scan / wifi_connect / wifi_cancel /
 * wifi_settings dalla pagina.
 */
class Wifi(
    private val ctx: Context,
    private val send: (JSONObject) -> Unit,
    private val expand: () -> Unit,
    private val minimize: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val wm = ctx.applicationContext.getSystemService(WifiManager::class.java)
    private val cm = ctx.getSystemService(ConnectivityManager::class.java)
    private var offlineSeconds = 0
    private var panelOpen = false
    private var dismissedAt = 0L
    private var connecting: String? = null

    val online: Boolean
        get() = cm.getNetworkCapabilities(cm.activeNetwork)
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

    /** Proprietaria del dispositivo: può accendere il Wi-Fi e collegarsi da sé. */
    private val canConnect get() = Kiosk.isOwner(ctx)

    // ------------------------------------------------------------------ controllo periodico

    private val check = object : Runnable {
        override fun run() {
            val on = online
            offlineSeconds = if (on) 0 else offlineSeconds + 2
            when {
                on && panelOpen && connecting == null -> close("Di nuovo in linea.")
                // 10 secondi senza internet (all'accensione il Wi-Fi ci mette un po'): si apre il fumetto.
                // Se l'utente l'ha chiuso, si ripropone dopo 10 minuti.
                !on && !panelOpen && offlineSeconds >= 10 &&
                    System.currentTimeMillis() - dismissedAt > 10 * 60_000 -> open("Non sono connessa a internet. Scegli la rete Wi-Fi:")
            }
            main.postDelayed(this, 2000)
        }
    }

    fun start() = main.postDelayed(check, 4000)
    fun stop() = main.removeCallbacks(check)

    // ------------------------------------------------------------------ fumetto

    /** Apre il fumetto (anche a richiesta: «collegati a un'altra rete»). */
    fun open(message: String = "Scegli la rete Wi-Fi:") {
        main.post {
            panelOpen = true
            expand()
            if (canConnect && !wm.isWifiEnabled) {
                @Suppress("DEPRECATION")
                runCatching { wm.setWifiEnabled(true) }
            }
            sendNetworks(message, scanning = true)
            @Suppress("DEPRECATION")
            runCatching { wm.startScan() }
            // I risultati arrivano in qualche secondo (Android limita le scansioni: altrimenti restano gli ultimi).
            main.postDelayed({ if (panelOpen) sendNetworks(message, scanning = false) }, 4000)
        }
    }

    private fun close(message: String? = null) {
        panelOpen = false
        connecting = null
        send(JSONObject().put("type", "wifi_status").put("state", "closed").put("message", message ?: JSONObject.NULL))
    }

    private fun security(caps: String) = when {
        "EAP" in caps -> "enterprise"
        "SAE" in caps && "PSK" !in caps -> "wpa3"
        "PSK" in caps -> "wpa"
        "WEP" in caps -> "wep"
        else -> "open"
    }

    private fun sendNetworks(message: String, scanning: Boolean) {
        val networks = JSONArray()
        val locationOk = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (locationOk) {
            runCatching { wm.scanResults }.getOrDefault(emptyList())
                .filter { @Suppress("DEPRECATION") it.SSID.isNotBlank() }
                .groupBy { @Suppress("DEPRECATION") it.SSID }
                .map { (_, list) -> list.maxBy { it.level } }
                .sortedByDescending { it.level }
                .take(15)
                .forEach { r ->
                    @Suppress("DEPRECATION")
                    networks.put(JSONObject()
                        .put("ssid", r.SSID)
                        .put("security", security(r.capabilities ?: ""))
                        .put("bars", WifiManager.calculateSignalLevel(r.level, 5)))
                }
        }
        send(JSONObject().put("type", "wifi_setup")
            .put("message", message)
            .put("networks", networks)
            .put("scanning", scanning && networks.length() == 0)
            .put("canConnect", canConnect)
            .put("note", when {
                !canConnect -> "Per collegarmi da sola servo come proprietaria del dispositivo (modalità chiosco). Posso aprirti le impostazioni Wi-Fi."
                !locationOk -> "Per vedere le reti mi serve il permesso della posizione."
                else -> JSONObject.NULL
            }))
    }

    // ------------------------------------------------------------------ messaggi dalla pagina

    fun handle(msg: JSONObject) {
        when (msg.optString("type")) {
            "wifi_scan" -> open("Scegli la rete Wi-Fi:")
            "wifi_cancel" -> { dismissedAt = System.currentTimeMillis(); close() }
            "wifi_settings" -> openSettings()
            "wifi_connect" -> connect(msg.optString("ssid"), msg.optString("password"), msg.optString("security"))
        }
    }

    private fun openSettings() {
        close()
        minimize()
        val action = if (Build.VERSION.SDK_INT >= 29) AndroidSettings.Panel.ACTION_WIFI else AndroidSettings.ACTION_WIFI_SETTINGS
        runCatching { ctx.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    private fun status(state: String, message: String) =
        send(JSONObject().put("type", "wifi_status").put("state", state).put("message", message))

    @Suppress("DEPRECATION")
    private fun connect(ssid: String, password: String, security: String) {
        if (ssid.isBlank()) return
        if (!canConnect) { openSettings(); return }
        if (security == "enterprise") { status("error", "Le reti aziendali (con nome utente) non le so configurare."); return }
        if (security != "open" && password.length < (if (security == "wep") 5 else 8)) {
            status("error", "La password è troppo corta."); return
        }
        connecting = ssid
        status("connecting", "Mi collego a «$ssid»…")
        Thread {
            val quoted = "\"$ssid\""
            // Una configurazione vecchia con lo stesso nome (es. password cambiata) va tolta.
            runCatching { wm.configuredNetworks?.filter { it.SSID == quoted }?.forEach { wm.removeNetwork(it.networkId) } }
            val conf = WifiConfiguration().apply {
                SSID = quoted
                when (security) {
                    "open" -> allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE)
                    "wep" -> { allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE); wepKeys[0] = "\"$password\""; wepTxKeyIndex = 0 }
                    "wpa3" -> {
                        if (Build.VERSION.SDK_INT >= 30) setSecurityParams(WifiConfiguration.SECURITY_TYPE_SAE)
                        preSharedKey = "\"$password\""
                    }
                    else -> preSharedKey = "\"$password\""
                }
            }
            val id = runCatching { wm.addNetwork(conf) }.getOrDefault(-1)
            if (id == -1) {
                main.post { connecting = null; status("error", "Android non mi lascia aggiungere la rete.") }
                return@Thread
            }
            runCatching { wm.disconnect(); wm.enableNetwork(id, true); wm.reconnect() }
            // Collegata quando Android dice che internet funziona davvero su quella rete.
            val deadline = System.currentTimeMillis() + 30_000
            var ok = false
            while (System.currentTimeMillis() < deadline) {
                Thread.sleep(1000)
                if (online && runCatching { wm.connectionInfo.ssid }.getOrNull() == quoted) { ok = true; break }
            }
            main.post {
                connecting = null
                if (ok) {
                    status("connected", "Collegata a «$ssid»!")
                    main.postDelayed({ if (panelOpen) close() }, 2500)
                } else {
                    runCatching { wm.removeNetwork(id) }
                    status("error", "Non riesco a collegarmi a «$ssid»: controlla la password e riprova.")
                    Log.w(TAG, "collegamento a $ssid non riuscito")
                }
            }
        }.start()
    }

    companion object {
        private const val TAG = "sofia.wifi"
    }
}
