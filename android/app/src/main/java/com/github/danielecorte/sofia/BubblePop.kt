package com.github.danielecorte.sofia

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.random.Random

/**
 * Il ritorno dalla bolla a tutto schermo, disegnato sopra la scena (che intanto resta nascosta):
 *  1. la bolla scoppia: un anello che si allarga e goccioline che volano via;
 *  2. un cerchio col colore dello sfondo e la sua testa si allarga dal punto della bolla al centro fino a coprire
 *     tutto lo schermo;
 *  3. [onCovered] mostra la scena sotto e il cerchio sfuma: resta lei.
 * La WebView non si può ritagliare a cerchio, per questo l'effetto è disegnato qui e non sulla scena.
 */
class BubblePop(
    context: Context,
    private val cx: Float,
    private val cy: Float,
    private val radius: Float,
    portrait: Bitmap?,
    private val background: Int,
    private val onCovered: () -> Unit,
) : View(context) {
    private class Drop(val angle: Double, val dist: Float, val size: Float, val color: Int)

    private val density = resources.displayMetrics.density
    private val drops = List(18) { i ->
        Drop(
            angle = i * 2 * Math.PI / 18 + Random.nextDouble(-0.15, 0.15),
            dist = (90 + Random.nextInt(110)) * density,
            size = (3 + Random.nextInt(6)) * density,
            color = COLORS[i % COLORS.size],
        )
    }
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = Color.WHITE }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = background }
    private val face = portrait?.let { Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply { shader = BitmapShader(it, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) } }
    private val faceSize = portrait?.width?.toFloat() ?: 1f
    private val faceMatrix = Matrix()

    private var burst = 0f   // 0..1: scoppio
    private var grow = 0f    // 0..1: il cerchio si allarga

    fun start(parent: ViewGroup) {
        parent.addView(this, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        tween(this, 560) { burst = it; invalidate() }
        tween(this, 460, end = {
            onCovered()
            // Un attimo perché la scena disegni il primo fotogramma a tutto schermo, poi il cerchio sfuma.
            postDelayed({ tween(this, 260, end = { parent.removeView(this) }) { alpha = 1f - it } }, 120)
        }) { grow = it; invalidate() }
    }

    override fun onDraw(canvas: Canvas) {
        // 2. il cerchio che cresce, con la testa
        val w = width.toFloat()
        val h = height.toFloat()
        val ccx = cx + (w / 2 - cx) * grow
        val ccy = cy + (h / 2 - cy) * grow
        val cr = radius + (hypot(w, h) / 2 * 1.05f - radius) * grow
        canvas.drawCircle(ccx, ccy, cr, fill)
        if (face != null) {
            val fr = radius + (h * 0.22f - radius) * grow       // la testa cresce meno del cerchio
            face.alpha = (255 * (1f - grow * grow)).toInt()     // e sfuma verso la fine
            faceMatrix.setScale(2 * fr / faceSize, 2 * fr / faceSize)
            faceMatrix.postTranslate(ccx - fr, ccy - fr)
            face.shader.setLocalMatrix(faceMatrix)
            canvas.drawCircle(ccx, ccy, fr, face)
        }
        // 1. lo scoppio, sopra
        val fade = 1f - burst
        if (fade > 0f) {
            ring.alpha = (230 * fade).toInt()
            ring.strokeWidth = 6 * density * fade + 1
            canvas.drawCircle(cx, cy, radius + burst * 150 * density, ring)
            for (d in drops) {
                val r = radius * 0.8f + d.dist * burst
                paint.color = d.color
                paint.alpha = (255 * fade).toInt()
                canvas.drawCircle(cx + (cos(d.angle) * r).toFloat(), cy + (sin(d.angle) * r).toFloat(), d.size * (0.6f + 0.4f * fade), paint)
            }
        }
    }

    companion object {
        private val EASE = DecelerateInterpolator(1.5f)

        /**
         * Un'animazione da 0 a 1 in [ms] millisecondi, a ogni fotogramma di [view]. Non usa gli Animator di Android:
         * quelli seguono la «scala durata animatore» delle opzioni sviluppatore e, se è a 0 (come sul tablet),
         * saltano subito alla fine.
         */
        fun tween(view: View, ms: Long, end: () -> Unit = {}, update: (Float) -> Unit) {
            val t0 = SystemClock.uptimeMillis()
            val step = object : Runnable {
                override fun run() {
                    val x = ((SystemClock.uptimeMillis() - t0).toFloat() / ms).coerceIn(0f, 1f)
                    update(EASE.getInterpolation(x))
                    if (x < 1f) view.postOnAnimation(this) else end()
                }
            }
            view.postOnAnimation(step)
        }

        private val COLORS = intArrayOf(Color.parseColor("#E0457B"), Color.WHITE, Color.parseColor("#C9A7E8"), Color.parseColor("#F7A8C4"))
    }
}
