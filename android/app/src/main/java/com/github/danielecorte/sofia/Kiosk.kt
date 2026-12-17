package com.github.danielecorte.sofia

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.provider.Settings as AndroidSettings
import android.util.Log

/** Serve ad Android per riconoscere sofIA come proprietaria del dispositivo (vedi [Kiosk]). */
class KioskAdmin : DeviceAdminReceiver()

/**
 * Modalità chiosco, per un dispositivo dedicato a sofIA.
 *
 * Con sofIA proprietaria del dispositivo (device owner, si imposta una volta con adb) Android la tiene
 * in «lock task»: niente barra delle notifiche, niente app recenti, nessun altro launcher.
 * Home e Indietro riportano sempre a lei; le altre app si aprono solo quando le apre lei (e lei è una bolla).
 * Si esce solo dalle impostazioni di sofIA, con il PIN.
 */
object Kiosk {
    private const val TAG = "sofia.kiosk"

    /** App che non deve mai poter aprire: da lì si uscirebbe dal chiosco o si cambierebbe il dispositivo. */
    private val BLOCKED = setOf(
        "com.android.settings", "com.google.android.settings", "com.samsung.android.settings",
        "com.android.vending", "com.android.documentsui", "com.google.android.apps.nbu.files",
    )

    fun admin(ctx: Context) = ComponentName(ctx, KioskAdmin::class.java)
    private fun dpm(ctx: Context) = ctx.getSystemService(DevicePolicyManager::class.java)

    fun isOwner(ctx: Context) = dpm(ctx).isDeviceOwnerApp(ctx.packageName)

    /** Il chiosco è attivo (proprietaria del dispositivo e non disattivato con il PIN)? */
    fun active(ctx: Context) = isOwner(ctx) && Settings(ctx).kiosk

    fun inLockTask(ctx: Context) =
        ctx.getSystemService(ActivityManager::class.java).lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE

    /** Le app che sofIA può aprire: tutte quelle con un'icona, tranne impostazioni, store e file. */
    private fun allowedPackages(ctx: Context): Array<String> {
        val pm = ctx.packageManager
        val launchable = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { it.activityInfo.packageName }
        var blocked = BLOCKED
        // Il permesso «mostra sopra altre app» non si concede da qui: finché manca, le impostazioni servono.
        if (!AndroidSettings.canDrawOverlays(ctx)) blocked = blocked - "com.android.settings"
        return (launchable.toSet() - blocked + ctx.packageName).toTypedArray()
    }

    /** Applica le regole del chiosco (si può chiamare spesso: es. dopo l'installazione di una nuova app). */
    fun apply(ctx: Context) {
        if (!active(ctx)) return
        val dpm = dpm(ctx)
        val admin = admin(ctx)
        runCatching {
            dpm.setLockTaskPackages(admin, allowedPackages(ctx))
            // Tasto Home attivo (riporta a sofIA) e menu di spegnimento; niente notifiche, recenti, barra di stato.
            if (Build.VERSION.SDK_INT >= 28) {
                dpm.setLockTaskFeatures(admin,
                    DevicePolicyManager.LOCK_TASK_FEATURE_HOME or DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS)
            }
            dpm.addPersistentPreferredActivity(admin,
                IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_HOME); addCategory(Intent.CATEGORY_DEFAULT) },
                ComponentName(ctx, HomeActivity::class.java))
            dpm.setStatusBarDisabled(admin, true)
            // Schermo sempre acceso quando è in carica (corrente, USB, senza fili).
            dpm.setGlobalSetting(admin, AndroidSettings.Global.STAY_ON_WHILE_PLUGGED_IN,
                (BatteryManager.BATTERY_PLUGGED_AC or BatteryManager.BATTERY_PLUGGED_USB or BatteryManager.BATTERY_PLUGGED_WIRELESS).toString())
            // I permessi si concedono da soli: nessuna finestra di sistema da cui uscire.
            val perms = mutableListOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.READ_CALENDAR,
                Manifest.permission.WRITE_CALENDAR, Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.CAMERA)
            if (Build.VERSION.SDK_INT >= 33) perms += Manifest.permission.POST_NOTIFICATIONS
            for (p in perms) dpm.setPermissionGrantState(admin, ctx.packageName, p, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
            // Senza posizione attiva Android non mostra le reti Wi-Fi vicine.
            if (Build.VERSION.SDK_INT >= 30) dpm.setLocationEnabled(admin, true)
        }.onFailure { Log.e(TAG, "regole del chiosco", it) }
    }

    /** Entra nel chiosco dall'attività della schermata Home. */
    fun enter(activity: Activity) {
        if (!active(activity)) return
        apply(activity)
        if (!inLockTask(activity)) runCatching { activity.startLockTask() }.onFailure { Log.e(TAG, "startLockTask", it) }
    }

    /** Esce dal chiosco (con il PIN, dalle impostazioni): il dispositivo torna normale. */
    fun leave(ctx: Context) {
        Settings(ctx).kiosk = false
        if (!isOwner(ctx)) return
        val dpm = dpm(ctx)
        val admin = admin(ctx)
        runCatching {
            dpm.setLockTaskPackages(admin, emptyArray()) // chiude il lock task in corso
            dpm.clearPackagePersistentPreferredActivities(admin, ctx.packageName)
            dpm.setStatusBarDisabled(admin, false)
        }.onFailure { Log.e(TAG, "uscita dal chiosco", it) }
    }

    /** Toglie a sofIA il ruolo di proprietaria del dispositivo: poi si può anche disinstallare. */
    @Suppress("DEPRECATION")
    fun releaseOwnership(ctx: Context) {
        leave(ctx)
        runCatching { dpm(ctx).clearDeviceOwnerApp(ctx.packageName) }.onFailure { Log.e(TAG, "clearDeviceOwnerApp", it) }
    }
}
