package com.github.danielecorte.sofia

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.StyleSpan
import android.view.ViewGroup
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File

/**
 * Documenti creati da sofIA sul tablet: testo Markdown semplice (titoli, elenchi, grassetto, tabelle) impaginato in
 * un PDF A4 con PdfDocument, senza librerie. Si aprono nel visore interno (va anche in modalità chiosco).
 */
object Documents {
    private const val W = 595 // A4 in punti
    private const val H = 842
    private const val MARGIN = 56f

    fun folder(ctx: Context) = File(ctx.filesDir, "documenti").apply { mkdirs() }

    /** Crea il PDF e restituisce il file (un nome già usato prende un numero). */
    fun createPdf(ctx: Context, fileName: String, title: String, markdown: String): File {
        var base = Network.safe(fileName.removeSuffix(".pdf").removeSuffix(".PDF"))
        var file = File(folder(ctx), "$base.pdf")
        var n = 2
        while (file.exists()) file = File(folder(ctx), "$base-${n++}.pdf")

        val doc = PdfDocument()
        val width = (W - 2 * MARGIN).toInt()
        var pageNo = 0
        var page: PdfDocument.Page? = null
        var y = 0f

        fun newPage() {
            page?.let { doc.finishPage(it) }
            page = doc.startPage(PdfDocument.PageInfo.Builder(W, H, ++pageNo).create())
            y = MARGIN
        }

        fun block(text: CharSequence, size: Float, bold: Boolean = false, color: Int = Color.rgb(40, 35, 48),
                  indent: Float = 0f, before: Float = 0f, after: Float = 6f) {
            val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
                textSize = size
                this.color = color
                typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            }
            val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, width - indent.toInt())
                .setAlignment(Layout.Alignment.ALIGN_NORMAL).setLineSpacing(0f, 1.15f).build()
            var line = 0
            y += before
            while (line < layout.lineCount) {
                if (page == null || y + layout.getLineBottom(line) - layout.getLineTop(line) > H - MARGIN) newPage()
                // quante righe stanno in questa pagina
                var last = line
                val top = layout.getLineTop(line)
                while (last + 1 < layout.lineCount && y + layout.getLineBottom(last + 1) - top <= H - MARGIN) last++
                val canvas = page!!.canvas
                canvas.save()
                canvas.translate(MARGIN + indent, y - top)
                canvas.clipRect(0f, top.toFloat(), width.toFloat(), layout.getLineBottom(last).toFloat())
                layout.draw(canvas)
                canvas.restore()
                y += layout.getLineBottom(last) - top
                line = last + 1
            }
            y += after
        }

        newPage()
        if (title.isNotBlank()) {
            block(title.trim(), 22f, bold = true, color = Color.rgb(224, 69, 123), after = 14f)
        }
        for (raw in markdown.replace("\r", "").lines()) {
            val l = raw.trimEnd()
            val t = l.trimStart()
            val indent = ((l.length - t.length) / 2) * 14f
            when {
                t.isEmpty() -> y += 4f
                t.startsWith("### ") -> block(inline(t.drop(4)), 13f, bold = true, before = 6f, after = 4f)
                t.startsWith("## ") -> block(inline(t.drop(3)), 16f, bold = true, color = Color.rgb(224, 69, 123), before = 10f)
                t.startsWith("# ") -> block(inline(t.drop(2)), 19f, bold = true, color = Color.rgb(224, 69, 123), before = 12f)
                Regex("^[-*+] ").containsMatchIn(t) -> block(SpannableStringBuilder("•  ").append(inline(t.drop(2))), 11f, indent = indent + 8f, after = 3f)
                Regex("^\\d+[.)] ").containsMatchIn(t) -> block(inline(t), 11f, indent = indent + 8f, after = 3f)
                t.startsWith("|") -> {
                    if (Regex("^\\|[\\s:|-]+\\|?$").matches(t)) continue // riga di separazione della tabella
                    val cells = t.trim('|').split("|").map { it.trim() }
                    block(inline(cells.joinToString("   ·   ")), 10.5f, after = 2f)
                }
                t.startsWith("---") -> y += 10f
                t.startsWith("> ") -> block(inline(t.drop(2)), 11f, color = Color.rgb(107, 93, 102), indent = 14f)
                else -> block(inline(t), 11f)
            }
        }
        page?.let { doc.finishPage(it) }
        file.outputStream().use { doc.writeTo(it) }
        doc.close()
        return file
    }

    /** **grassetto** e *corsivo*; il resto del Markdown in linea resta come testo. */
    private fun inline(s: String): CharSequence {
        val out = SpannableStringBuilder()
        val re = Regex("\\*\\*(.+?)\\*\\*|\\*(.+?)\\*|`(.+?)`|\\[(.+?)]\\((.+?)\\)")
        var pos = 0
        for (m in re.findAll(s)) {
            out.append(s, pos, m.range.first)
            val start = out.length
            when {
                m.groups[1] != null -> { out.append(m.groupValues[1]); out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
                m.groups[2] != null -> { out.append(m.groupValues[2]); out.setSpan(StyleSpan(Typeface.ITALIC), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
                m.groups[3] != null -> out.append(m.groupValues[3])
                else -> out.append(m.groupValues[4]).append(" (").append(m.groupValues[5]).append(")")
            }
            pos = m.range.last + 1
        }
        out.append(s, pos, s.length)
        return out
    }
}

/** Visore dei PDF dentro sofIA: pagine una sotto l'altra, scorrendo. */
class PdfViewerActivity : Activity() {
    private var renderer: PdfRenderer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val file = File(intent.getStringExtra(EXTRA_PATH) ?: return finish())
        val dp = resources.displayMetrics.density
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(90, 84, 96))
        }
        val bar = LinearLayout(this).apply {
            setPadding((12 * dp).toInt(), (8 * dp).toInt(), (12 * dp).toInt(), (8 * dp).toInt())
            setBackgroundColor(Color.rgb(224, 69, 123))
            addView(TextView(context).apply {
                text = file.name
                setTextColor(Color.WHITE)
                textSize = 18f
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            })
            addView(Button(context).apply { text = "Chiudi"; setOnClickListener { finish() } })
        }
        val pages = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding((12 * dp).toInt(), (12 * dp).toInt(), (12 * dp).toInt(), (12 * dp).toInt())
        }
        col.addView(bar)
        col.addView(ScrollView(this).apply { addView(pages) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(col)

        try {
            val r = PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
            renderer = r
            // In orizzontale una pagina larga quanto lo schermo sarebbe enorme: al massimo ~900dp, centrata.
            val target = minOf(resources.displayMetrics.widthPixels - (24 * dp).toInt(), (900 * dp).toInt())
            pages.gravity = android.view.Gravity.CENTER_HORIZONTAL
            for (i in 0 until minOf(r.pageCount, 60)) {
                r.openPage(i).use { p ->
                    val scale = target.toFloat() / p.width
                    val bmp = Bitmap.createBitmap(target, (p.height * scale).toInt(), Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(Color.WHITE)
                    p.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    pages.addView(ImageView(this).apply {
                        setImageBitmap(bmp)
                        adjustViewBounds = true
                        layoutParams = LinearLayout.LayoutParams(target, ViewGroup.LayoutParams.WRAP_CONTENT)
                            .apply { bottomMargin = (12 * dp).toInt() }
                    })
                }
            }
        } catch (e: Exception) {
            pages.addView(TextView(this).apply { text = "Non riesco ad aprire il PDF: ${e.message}"; setTextColor(Color.WHITE) })
        }
    }

    override fun onDestroy() {
        runCatching { renderer?.close() }
        super.onDestroy()
    }

    companion object {
        const val EXTRA_PATH = "path"

        fun open(ctx: Context, file: File) = ctx.startActivity(
            Intent(ctx, PdfViewerActivity::class.java).putExtra(EXTRA_PATH, file.absolutePath).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
    }
}
