package com.github.danielecorte.sofia

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facedetector.FaceDetector
import java.io.File
import java.nio.FloatBuffer
import kotlin.math.sqrt

/**
 * Impronte dei volti, tutto sul tablet: MediaPipe trova i volti (BlazeFace), SFace di OpenCV (lo stesso modello del
 * desktop, in ONNX) ne fa un'impronta di 128 numeri. Le immagini non si salvano.
 */
class FaceId(ctx: Context, sface: File) : AutoCloseable {
    private val detector = FaceDetector.createFromOptions(ctx, FaceDetector.FaceDetectorOptions.builder()
        .setBaseOptions(BaseOptions.builder().setModelAssetPath("blaze_face_short_range.tflite").build())
        .setRunningMode(RunningMode.IMAGE)
        .setMinDetectionConfidence(0.75f)
        .build())
    private val env = OrtEnvironment.getEnvironment()
    private val session = env.createSession(sface.absolutePath, OrtSession.SessionOptions().apply { setIntraOpNumThreads(2) })
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)

    /** Impronte normalizzate dei volti abbastanza grandi nel fotogramma (persone in piedi). */
    fun look(bmp: Bitmap): List<FloatArray> {
        val out = ArrayList<FloatArray>()
        for (d in detector.detect(BitmapImageBuilder(bmp).build()).detections()) {
            val box = d.boundingBox()
            if (minOf(box.width(), box.height()) < MIN_FACE) continue
            val kp = d.keypoints().orElse(null) ?: continue
            if (kp.size < 4) continue
            // Occhi (ordinati da sinistra a destra nell'immagine), punta del naso, centro della bocca.
            val pts = kp.take(4).map { it.x() * bmp.width to it.y() * bmp.height }
            val eyes = pts.take(2).sortedBy { it.first }
            embed(align(bmp, listOf(eyes[0], eyes[1], pts[2], pts[3])))?.let { out += it }
        }
        return out
    }

    /** Ritaglio 112x112 con occhi, naso e bocca nelle posizioni che SFace si aspetta (trasformazione di similitudine). */
    private fun align(bmp: Bitmap, src: List<Pair<Float, Float>>): Bitmap {
        val n = src.size
        val mx = src.sumOf { it.first.toDouble() } / n; val my = src.sumOf { it.second.toDouble() } / n
        val mu = TEMPLATE.sumOf { it.first } / n; val mv = TEMPLATE.sumOf { it.second } / n
        var na = 0.0; var nb = 0.0; var den = 0.0
        for (i in 0 until n) {
            val xc = src[i].first - mx; val yc = src[i].second - my
            val uc = TEMPLATE[i].first - mu; val vc = TEMPLATE[i].second - mv
            na += xc * uc + yc * vc; nb += xc * vc - yc * uc; den += xc * xc + yc * yc
        }
        val a = na / den; val b = nb / den
        val tx = mu - a * mx + b * my; val ty = mv - b * mx - a * my
        val m = Matrix().apply { setValues(floatArrayOf(a.toFloat(), (-b).toFloat(), tx.toFloat(), b.toFloat(), a.toFloat(), ty.toFloat(), 0f, 0f, 1f)) }
        val crop = Bitmap.createBitmap(112, 112, Bitmap.Config.ARGB_8888)
        Canvas(crop).drawBitmap(bmp, m, paint)
        return crop
    }

    private fun embed(face: Bitmap): FloatArray? {
        val px = IntArray(112 * 112)
        face.getPixels(px, 0, 112, 0, 0, 112, 112)
        val plane = 112 * 112
        val data = FloatArray(3 * plane)
        for (i in 0 until plane) { // BGR, valori 0-255: come cv2.dnn.blobFromImage nel desktop
            val c = px[i]
            data[i] = (c and 0xff).toFloat()
            data[plane + i] = (c shr 8 and 0xff).toFloat()
            data[2 * plane + i] = (c shr 16 and 0xff).toFloat()
        }
        OnnxTensor.createTensor(env, FloatBuffer.wrap(data), longArrayOf(1, 3, 112, 112)).use { input ->
            session.run(mapOf(session.inputNames.first() to input)).use { result ->
                @Suppress("UNCHECKED_CAST")
                val emb = (result[0].value as Array<FloatArray>)[0]
                val norm = sqrt(emb.sumOf { (it * it).toDouble() }).toFloat()
                return if (norm > 0) FloatArray(emb.size) { emb[it] / norm } else null
            }
        }
    }

    override fun close() {
        runCatching { detector.close() }
        runCatching { session.close() }
    }

    companion object {
        private const val MIN_FACE = 40f
        /** Posizioni di occhio sinistro, occhio destro, naso e centro della bocca nel ritaglio 112x112 di SFace. */
        private val TEMPLATE = listOf(38.2946 to 51.6963, 73.5318 to 51.5014, 56.0252 to 71.7366, 56.1396 to 92.2848)
        const val SFACE_URL = "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx"
    }
}
