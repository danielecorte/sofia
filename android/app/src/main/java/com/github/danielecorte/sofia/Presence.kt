package com.github.danielecorte.sofia

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.util.Range
import android.hardware.display.DisplayManager
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.Display
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector
import kotlin.math.abs

/**
 * Guarda dalla fotocamera frontale se c'è qualcuno. Due passi, tutto sul tablet (nessuna immagine esce né si salva):
 *  1. movimento: differenza tra fotogrammi piccoli (quasi gratis);
 *  2. persona: un modello di riconoscimento oggetti (EfficientDet-Lite0, classi COCO) che distingue «person» da
 *     «cat» e «dog»; si accetta solo «person», così il gatto che passa non la sveglia.
 * Chiama [onPerson] ogni volta che vede una persona e, se c'è, passa a [onFrame] il fotogramma intero (creato solo se
 * serve) per riconoscere i volti.
 */
class Presence(
    private val ctx: Context,
    private val onFrame: ((() -> Bitmap) -> Unit)? = null,
    private val onPerson: () -> Unit,
) {
    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    private var camera: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var detector: ObjectDetector? = null
    @Volatile private var running = false

    private var sensorOrientation = 270
    /** Fotogrammi al secondo più bassi che la fotocamera offre: ne servono 2, il resto è CPU e calore sprecati. */
    private var fpsRange: Range<Int>? = null
    private var prevLuma: ByteArray? = null
    private var lastFrame = 0L
    private var lastDetect = 0L
    private var motionAt = 0L
    /** Ultima volta che i fotogrammi sono arrivati (per capire se la fotocamera si è bloccata). */
    @Volatile var lastFrameAt = 0L
        private set
    /** La stanza è buia: la fotocamera non vede niente, quindi non si può dire se c'è qualcuno. */
    @Volatile var dark = false
        private set

    fun start() {
        if (running) return
        if (ctx.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "manca il permesso della fotocamera: niente standby automatico")
            return
        }
        running = true
        thread = HandlerThread("sofia-presenza").also { it.start() }
        handler = Handler(thread!!.looper)
        handler!!.post { openCamera() }
    }

    fun stop() {
        running = false
        handler?.post {
            runCatching { session?.close() }
            runCatching { camera?.close() }
            runCatching { reader?.close() }
            runCatching { detector?.close() }
            session = null; camera = null; reader = null; detector = null
            thread?.quitSafely()
        }
    }

    private fun retryLater() {
        runCatching { session?.close() }
        runCatching { camera?.close() }
        session = null; camera = null
        if (running) handler?.postDelayed({ if (running) openCamera() }, 30_000)
    }

    @SuppressLint("MissingPermission")
    private fun openCamera() {
        val cm = ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val id = cm.cameraIdList.firstOrNull {
            cm.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_FRONT
        } ?: cm.cameraIdList.firstOrNull() ?: run { Log.w(TAG, "nessuna fotocamera"); return }
        val ch = cm.getCameraCharacteristics(id)
        sensorOrientation = ch.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 270
        val front = ch.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_FRONT
        fpsRange = ch.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)
            ?.filter { it.lower >= 5 }?.minWithOrNull(compareBy({ it.upper }, { it.lower }))
        val sizes = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)?.getOutputSizes(ImageFormat.YUV_420_888).orEmpty()
        // Il più piccolo almeno 320x240: per vedere una persona nella stanza basta. Per riconoscere i volti serve di più.
        val minW = if (onFrame != null) 640 else 320
        val size = sizes.filter { it.width >= minW && it.height >= minW * 3 / 4 }.minByOrNull { it.width * it.height } ?: Size(640, 480)
        reader = ImageReader.newInstance(size.width, size.height, ImageFormat.YUV_420_888, 2).apply {
            setOnImageAvailableListener({ r -> onImage(r, front) }, handler)
        }
        cm.openCamera(id, object : CameraDevice.StateCallback() {
            override fun onOpened(device: CameraDevice) {
                // Fermata mentre la fotocamera si apriva (es. sofIA chiusa subito): richiudila e basta.
                val r = reader
                if (!running || r == null) { runCatching { device.close() }; return }
                camera = device
                @Suppress("DEPRECATION")
                device.createCaptureSession(listOf(r.surface), object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(s: CameraCaptureSession) {
                        if (!running) { runCatching { s.close() }; return }
                        session = s
                        val req = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                            addTarget(r.surface)
                            fpsRange?.let { set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, it) }
                        }
                        runCatching { s.setRepeatingRequest(req.build(), null, handler) }.onFailure { retryLater() }
                        Log.i(TAG, "fotocamera accesa (${size.width}x${size.height}, ${fpsRange ?: "fps predefiniti"})")
                    }
                    override fun onConfigureFailed(s: CameraCaptureSession) = retryLater()
                }, handler)
            }
            // Un'altra app (es. una videochiamata) ha preso la fotocamera: riprova più tardi.
            override fun onDisconnected(device: CameraDevice) = retryLater()
            override fun onError(device: CameraDevice, error: Int) = retryLater()
        }, handler)
    }

    private fun onImage(r: ImageReader, front: Boolean) {
        val img = r.acquireLatestImage() ?: return
        try {
            val now = SystemClock.elapsedRealtime()
            lastFrameAt = now
            if (now - lastFrame < 400) return // ~2 fotogrammi al secondo bastano
            lastFrame = now
            val w = img.width
            val h = img.height
            val yPlane = img.planes[0]
            val yBuf = yPlane.buffer
            val rowStride = yPlane.rowStride

            // 1. movimento, su una griglia 40x30 della luminosità
            val gw = 40
            val gh = 30
            val luma = ByteArray(gw * gh)
            var sum = 0L
            for (gy in 0 until gh) for (gx in 0 until gw) {
                val v = yBuf.get((gy * h / gh) * rowStride + gx * w / gw).toInt() and 0xff
                luma[gy * gw + gx] = v.toByte()
                sum += v
            }
            dark = sum / (gw * gh) < 18
            val prev = prevLuma
            prevLuma = luma
            if (prev != null) {
                var changed = 0
                for (i in luma.indices) if (abs((luma[i].toInt() and 0xff) - (prev[i].toInt() and 0xff)) > 25) changed++
                if (changed > luma.size / 100) motionAt = now // più dell'1% della scena è cambiato
            }

            // 2. persona: subito dopo un movimento, e ogni tanto anche da fermi (chi guarda la TV sul divano si muove poco)
            val recentMotion = now - motionAt < 3000
            if (dark || now - lastDetect < (if (recentMotion) 1500L else 10_000L)) return
            lastDetect = now
            val deg = rotationDegrees(front)
            val step = if (onFrame != null) 4 else 2 // al modello delle persone basta un'immagine piccola
            val bmp = rotate(yuvToBitmap(img, step), deg)
            val det = detector ?: createDetector() ?: return
            val result = det.detect(BitmapImageBuilder(bmp).build())
            val person = result.detections().any { d -> d.categories().any { it.categoryName() == "person" && it.score() >= 0.5f } }
            if (person) {
                onPerson()
                onFrame?.invoke { rotate(yuvToBitmap(img, 1), deg) }
            }
        } catch (e: Exception) {
            Log.w(TAG, "fotogramma", e)
        } finally {
            img.close()
        }
    }

    private fun createDetector(): ObjectDetector? = runCatching {
        ObjectDetector.createFromOptions(ctx, ObjectDetector.ObjectDetectorOptions.builder()
            .setBaseOptions(BaseOptions.builder().setModelAssetPath("efficientdet_lite0.tflite").build())
            .setRunningMode(RunningMode.IMAGE)
            .setScoreThreshold(0.4f)
            .setMaxResults(5)
            .build())
    }.onFailure { Log.w(TAG, "modello delle persone", it) }.getOrNull().also { detector = it }

    /** Gradi di cui girare l'immagine perché le persone siano in piedi, con il tablet come è girato ora. */
    private fun rotationDegrees(front: Boolean): Int {
        val display = (ctx.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)
        val deviceDeg = (display?.rotation ?: 0) * 90
        val sign = if (front) 1 else -1
        return ((sensorOrientation - deviceDeg * sign) % 360 + 360) % 360
    }

    private fun rotate(b: Bitmap, deg: Int): Bitmap =
        if (deg == 0) b else Bitmap.createBitmap(b, 0, 0, b.width, b.height, Matrix().apply { postRotate(deg.toFloat()) }, false)

    /** YUV_420_888 -> ARGB, ridotto di [step] (1 = risoluzione piena, per i volti). */
    private fun yuvToBitmap(img: android.media.Image, step: Int = 2): Bitmap {
        val w = img.width / step
        val h = img.height / step
        val (y, u, v) = img.planes
        val yb = y.buffer; val ub = u.buffer; val vb = v.buffer
        val px = IntArray(w * h)
        for (j in 0 until h) {
            val sy = j * step
            for (i in 0 until w) {
                val sx = i * step
                val yy = (yb.get(sy * y.rowStride + sx).toInt() and 0xff) - 16
                val uvOff = (sy / 2) * u.rowStride + (sx / 2) * u.pixelStride
                val uu = (ub.get(uvOff).toInt() and 0xff) - 128
                val vv = (vb.get((sy / 2) * v.rowStride + (sx / 2) * v.pixelStride).toInt() and 0xff) - 128
                val c = 1192 * yy.coerceAtLeast(0)
                val r = ((c + 1634 * vv) shr 10).coerceIn(0, 255)
                val g = ((c - 833 * vv - 400 * uu) shr 10).coerceIn(0, 255)
                val b = ((c + 2066 * uu) shr 10).coerceIn(0, 255)
                px[j * w + i] = (0xff shl 24) or (r shl 16) or (g shl 8) or b
            }
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
    }

    companion object {
        private const val TAG = "SofiaPresenza"
    }
}
