"""Cartella di lavoro: l'utente trascina una cartella sulla finestra e Sofia ci lavora dentro.

Se trascina un singolo file, la cartella di lavoro diventa quella che lo contiene ma Sofia
può toccare solo quel file e i file nuovi che crea lei (es. la versione PDF accanto):
gli altri file della cartella restano invisibili e intoccabili.

Sicurezza:
- ogni percorso è relativo alla cartella e viene risolto e controllato: niente uscite con "..",
  percorsi assoluti o collegamenti simbolici che puntano fuori;
- prima di sovrascrivere, modificare o "cancellare" un file ne viene salvata una copia in
  .sofia-backup/ (cancellare = spostare lì), quindi tutto è recuperabile;
- i comandi (es. eseguire un programma scritto da lei) chiedono sempre conferma.
"""
from __future__ import annotations

import datetime as dt
import html as html_lib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable

from .config import DATA_DIR

STATE_FILE = DATA_DIR / "workspace.json"
BACKUP_DIR = ".sofia-backup"
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", BACKUP_DIR, ".idea", ".vscode"}
MAX_READ_CHARS = 60_000
IS_WIN = sys.platform == "win32"


class WorkspaceError(Exception):
    pass


class Workspace:
    def __init__(self):
        self.root: Path | None = None
        self.file: Path | None = None  # modalità "singolo file"
        self.created: set[Path] = set()  # in modalità file: quello che ha creato lei
        try:
            state = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            saved, saved_file = state.get("path"), state.get("file")
            if saved_file and Path(saved_file).is_file():
                self.file = Path(saved_file).resolve()
                self.root = self.file.parent
                self.created = {Path(c) for c in state.get("created", []) if Path(c).exists()}
            elif saved and Path(saved).is_dir():
                self.root = Path(saved).resolve()
        except (OSError, ValueError):
            pass

    # ------------------------------------------------------------ cartella attiva

    def set(self, path: str) -> Path:
        """Cartella o singolo file trascinato. Restituisce la cartella o il file attivo."""
        if getattr(self, "fixed", False):
            raise WorkspaceError("qui la cartella di lavoro è fissa")
        p = Path(path).expanduser().resolve()
        if p.is_file():
            self.root, self.file, self.created = p.parent, p, set()
            self._save()
            return p
        if not p.is_dir():
            raise WorkspaceError(f"{path} non è né un file né una cartella")
        if p == Path(p.anchor) or p == Path.home().resolve():
            raise WorkspaceError("per sicurezza non posso lavorare sull'intero disco o sull'intera cartella home")
        self.root, self.file, self.created = p, None, set()
        self._save()
        return p

    def use_fixed(self, path: Path) -> None:
        """Chiosco: una cartella fissa, sempre quella (non si sceglie e non si ricorda)."""
        path.mkdir(parents=True, exist_ok=True)
        self.root, self.file, self.created = path.resolve(), None, set()
        self.fixed = True

    def _save(self):
        state = {"path": str(self.root)}
        if self.file:
            state["file"] = str(self.file)
            state["created"] = sorted(str(c) for c in self.created)
        STATE_FILE.write_text(json.dumps(state), encoding="utf-8")

    def describe(self) -> str:
        if self.file:
            return (f"solo il file {self.file.name} (percorso relativo '{self.file.name}', nella cartella {self.root}). "
                    "L'utente ti ha dato questo file su cui lavorare: puoi leggerlo e modificarlo, e creare file nuovi "
                    "accanto (es. una versione PDF), ma gli altri file della cartella non sono accessibili")
        return str(self.root) if self.root else "nessuna (l'utente deve trascinarne una sulla finestra)"

    def _root(self) -> Path:
        if self.root is None or not self.root.is_dir():
            raise WorkspaceError(
                "Nessuna cartella di lavoro: chiedi all'utente di trascinare una cartella sulla tua finestra."
            )
        return self.root

    def resolve(self, rel: str) -> Path:
        """Percorso dentro la cartella di lavoro, oppure errore."""
        root = self._root()
        rel = (rel or ".").strip()
        p = (root / rel).resolve()
        if p != root and root not in p.parents:
            raise WorkspaceError(f"'{rel}' è fuori dalla cartella di lavoro: non posso toccarlo")
        if self.file and not self._allowed(p):
            raise WorkspaceError(
                f"'{rel}' non è accessibile: l'utente mi ha dato solo il file {self.file.name} "
                "(posso però creare file nuovi accanto)"
            )
        return p  # leggere i backup è permesso; scriverci no (controllato in _writable)

    def _allowed(self, p: Path) -> bool:
        """Modalità file: il file dato, la cartella (per elencare), ciò che ha creato lei e i percorsi nuovi."""
        if p in (self.file, self.root) or not p.exists():
            return True
        return any(p == c or c in p.parents for c in self.created)

    def _writable(self, rel: str) -> Path:
        p = self.resolve(rel)
        if p.relative_to(self._root()).parts[:1] == (BACKUP_DIR,):
            raise WorkspaceError("la cartella dei backup non si modifica")
        if p == self._root():
            raise WorkspaceError("serve il nome di un file")
        if self.file and not p.exists() and p not in self.created:
            self.created.add(p)  # da qui in poi è "suo": può riscriverlo
            self._save()
        return p

    def _rel(self, p: Path) -> str:
        return p.relative_to(self._root()).as_posix() or "."

    def _backup(self, p: Path) -> str | None:
        if not p.exists():
            return None
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")  # unico anche per operazioni ravvicinate
        dest = self._root() / BACKUP_DIR / stamp / p.relative_to(self._root())
        dest.parent.mkdir(parents=True, exist_ok=True)
        if p.is_dir():
            shutil.copytree(p, dest, dirs_exist_ok=True)
        else:
            shutil.copy2(p, dest)
        return self._rel(dest)

    # ------------------------------------------------------------ file

    def list_files(self, path: str = ".", recursive: bool = True) -> str:
        base = self.resolve(path)
        if not base.is_dir():
            raise WorkspaceError(f"'{path}' non è una cartella")
        lines: list[str] = []
        iterator = base.rglob("*") if recursive else base.iterdir()
        for p in sorted(iterator):
            rel_parts = p.relative_to(base).parts
            if any(part in SKIP_DIRS for part in rel_parts):
                continue
            if self.file and not (p == self.file or any(p == c or c in p.parents for c in self.created)):
                continue  # modalità file: gli altri file della cartella non si vedono
            if p.is_dir():
                lines.append(f"{self._rel(p)}/")
            else:
                lines.append(f"{self._rel(p)}  ({p.stat().st_size} byte)")
            if len(lines) >= 400:
                lines.append("... (elenco troncato)")
                break
        head = f"Cartella di lavoro: {self._root()}"
        if self.file:
            head += f" (modalità singolo file: {self.file.name} e i file che hai creato tu)"
        return head + "\n" + ("\n".join(lines) or "(vuota)")

    def read_file(self, path: str, start_line: int = 1, max_lines: int = 2000) -> str:
        p = self.resolve(path)
        if not p.is_file():
            raise WorkspaceError(f"'{path}' non esiste o non è un file")
        text = p.read_text(encoding="utf-8", errors="replace")
        lines = text.splitlines()
        start = max(1, int(start_line))
        chunk = lines[start - 1 : start - 1 + max(1, int(max_lines))]
        body = "\n".join(f"{i}\t{line}" for i, line in enumerate(chunk, start))
        if len(body) > MAX_READ_CHARS:
            body = body[:MAX_READ_CHARS] + "\n... (troncato: leggi a pezzi con start_line)"
        more = f"\n(righe {start}-{start + len(chunk) - 1} di {len(lines)})" if len(lines) > len(chunk) else ""
        return body + more

    def write_file(self, path: str, content: str) -> str:
        p = self._writable(path)
        saved = self._backup(p)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
        note = f" La versione precedente è in {saved}." if saved else ""
        return f"Scritto {self._rel(p)} ({len(content)} caratteri).{note}"

    def edit_file(self, path: str, old_text: str, new_text: str) -> str:
        p = self._writable(path)
        if not p.is_file():
            raise WorkspaceError(f"'{path}' non esiste")
        text = p.read_text(encoding="utf-8")
        count = text.count(old_text)
        if count == 0:
            raise WorkspaceError("il testo da sostituire non c'è: rileggi il file e riprova")
        if count > 1:
            raise WorkspaceError(f"il testo da sostituire compare {count} volte: includi più contesto")
        saved = self._backup(p)
        p.write_text(text.replace(old_text, new_text, 1), encoding="utf-8")
        return f"Modificato {self._rel(p)}. Copia precedente in {saved}."

    def delete(self, path: str) -> str:
        p = self._writable(path)
        if not p.exists():
            raise WorkspaceError(f"'{path}' non esiste")
        saved = self._backup(p)
        shutil.rmtree(p) if p.is_dir() else p.unlink()
        return f"Spostato nel cestino dei backup: {saved} (recuperabile)."

    def make_folder(self, path: str) -> str:
        p = self._writable(path)
        p.mkdir(parents=True, exist_ok=True)
        return f"Cartella {self._rel(p)} pronta."

    def run_command(self, command: str, timeout_s: int = 120) -> str:
        root = self._root()
        r = subprocess.run(
            command, shell=True, cwd=root, capture_output=True, text=True,
            timeout=max(5, min(int(timeout_s), 600)), errors="replace",
        )
        out = (r.stdout + ("\n" + r.stderr if r.stderr else "")).strip()
        return f"Codice di uscita {r.returncode}.\n{out[-6000:] or '(nessun output)'}"

    # ------------------------------------------------------------ documenti

    def create_document(self, path: str, markdown_text: str, title: str = "",
                        render_pdf: Callable[[str], bytes] | None = None) -> str:
        p = self._writable(path)
        ext = p.suffix.lower()
        saved = self._backup(p)
        p.parent.mkdir(parents=True, exist_ok=True)
        if ext in (".md", ".txt"):
            p.write_text(markdown_text, encoding="utf-8")
        elif ext == ".html":
            p.write_text(_document_html(markdown_text, title, self._root()), encoding="utf-8")
        elif ext == ".pdf":
            if render_pdf is None:
                raise WorkspaceError("per i PDF serve la finestra dell'avatar aperta")
            p.write_bytes(render_pdf(_document_html(markdown_text, title, self._root(), inline_images=True)))
        elif ext == ".docx":
            _markdown_to_docx(markdown_text, title, p, self._root())
        else:
            raise WorkspaceError("formati supportati: .pdf, .docx, .html, .md, .txt")
        note = f" Versione precedente in {saved}." if saved else ""
        return f"Documento creato: {self._rel(p)}.{note}"

    def create_presentation(self, path: str, title: str, slides: list[dict], subtitle: str = "",
                            theme: str = "chiaro", also_pdf: bool = False,
                            render_pdf: Callable[[str], bytes] | None = None) -> str:
        p = self.resolve(path)
        if p.suffix.lower() != ".pptx":
            p = p.with_suffix(".pptx")
        p = self._writable(self._rel(p))
        colors = THEMES.get(theme, THEMES["chiaro"])
        saved = self._backup(p)
        p.parent.mkdir(parents=True, exist_ok=True)
        _build_pptx(p, title, subtitle, slides, colors, self._root())
        made = [self._rel(p)]
        if also_pdf:
            if render_pdf is None:
                raise WorkspaceError("per il PDF serve la finestra dell'avatar aperta")
            pdf = self._writable(self._rel(p.with_suffix(".pdf")))
            self._backup(pdf)
            pdf.write_bytes(render_pdf(_slides_html(title, subtitle, slides, colors, self._root())))
            made.append(self._rel(pdf))
        note = f" Versione precedente in {saved}." if saved else ""
        return f"Presentazione creata ({len(slides) + 1} slide): {', '.join(made)}.{note}"


    def create_spreadsheet(self, path: str, sheets: list[dict]) -> str:
        """Foglio di calcolo: .xlsx (Excel, con più fogli, intestazione in grassetto e formule «=…») o .csv."""
        p = self.resolve(path)
        if p.suffix.lower() not in (".xlsx", ".csv"):
            p = p.with_suffix(".xlsx")
        p = self._writable(self._rel(p))
        if not sheets:
            raise WorkspaceError("serve almeno un foglio con delle righe")
        saved = self._backup(p)
        p.parent.mkdir(parents=True, exist_ok=True)
        if p.suffix.lower() == ".csv":
            import csv

            with p.open("w", newline="", encoding="utf-8-sig") as f:  # con BOM: Excel lo apre con gli accenti giusti
                csv.writer(f, delimiter=";").writerows(sheets[0].get("rows") or [])
        else:
            from openpyxl import Workbook
            from openpyxl.styles import Font, PatternFill
            from openpyxl.utils import get_column_letter

            wb = Workbook()
            wb.remove(wb.active)
            for i, sh in enumerate(sheets):
                ws = wb.create_sheet(re.sub(r"[\[\]:*?/\\]", " ", str(sh.get("name") or f"Foglio{i + 1}"))[:31])
                rows = sh.get("rows") or []
                for row in rows:
                    ws.append([c if isinstance(c, (int, float)) or c is None else str(c) for c in row])
                if rows and sh.get("header", True):
                    for c in ws[1]:
                        c.font = Font(bold=True)
                        c.fill = PatternFill("solid", fgColor="F3E6F0")
                    ws.freeze_panes = "A2"
                for col in range(1, (max((len(r) for r in rows), default=0)) + 1):
                    width = max((len(str(r[col - 1])) for r in rows if len(r) >= col and r[col - 1] is not None), default=8)
                    ws.column_dimensions[get_column_letter(col)].width = min(60, max(8, width + 2))
            wb.save(p)
        note = f" Versione precedente in {saved}." if saved else ""
        return f"Foglio di calcolo creato: {self._rel(p)}.{note}"


# ================================================================ HTML / PDF

DOC_CSS = """
@page { size: A4; margin: 22mm 20mm; }
body { font-family: 'DejaVu Sans', 'Segoe UI', Arial, sans-serif; color: #222; line-height: 1.5; font-size: 11pt; }
h1 { font-size: 22pt; color: #3a2a66; border-bottom: 2px solid #e2588f; padding-bottom: 4px; }
h2 { font-size: 16pt; color: #3a2a66; margin-top: 1.4em; }
h3 { font-size: 13pt; color: #55407f; }
code { font-family: 'DejaVu Sans Mono', Consolas, monospace; background: #f3f0f7; padding: 1px 4px; border-radius: 3px; font-size: 9.5pt; }
pre { background: #f3f0f7; padding: 10px 12px; border-radius: 6px; overflow-wrap: anywhere; white-space: pre-wrap; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; }
th, td { border: 1px solid #ccc; padding: 5px 8px; text-align: left; }
th { background: #f3f0f7; }
blockquote { border-left: 4px solid #e2588f; margin-left: 0; padding-left: 12px; color: #555; }
img { max-width: 100%; }
"""


def _inline_images(html: str, root: Path) -> str:
    """Le immagini locali diventano data: URI (la pagina del PDF non legge file dal disco)."""
    import base64
    import mimetypes

    def repl(m: re.Match) -> str:
        src = html_lib.unescape(m.group(2))
        if re.match(r"^(https?:|data:)", src):
            return m.group(0)
        try:
            p = (root / src).resolve()
            if root not in p.parents or not p.is_file():
                return m.group(0)
            mime = mimetypes.guess_type(p.name)[0] or "image/png"
            return f'{m.group(1)}data:{mime};base64,{base64.b64encode(p.read_bytes()).decode()}{m.group(3)}'
        except OSError:
            return m.group(0)

    return re.sub(r'(<img[^>]*?src=")([^"]+)(")', repl, html)


def _md_to_html(markdown_text: str) -> str:
    import markdown

    return markdown.markdown(markdown_text, extensions=["extra", "sane_lists", "toc"])


def _signature_html() -> str:
    """La firma di sofIA (caricatura e nome) in fondo al documento, a destra."""
    import base64

    from .firma import SVG

    data = base64.b64encode(SVG.encode()).decode()
    return ("<div style='margin-top:2.2em;text-align:right;page-break-inside:avoid'>"
            f"<img src='data:image/svg+xml;base64,{data}' alt='sofIA' style='width:58mm;height:auto'></div>")


def _document_html(markdown_text: str, title: str, root: Path, inline_images: bool = False) -> str:
    body = _md_to_html(markdown_text) + _signature_html()
    if inline_images:
        body = _inline_images(body, root)
    head_title = html_lib.escape(title or "Documento")
    return (f"<!DOCTYPE html><html lang='it'><head><meta charset='utf-8'><title>{head_title}</title>"
            f"<style>{DOC_CSS}</style></head><body>{body}</body></html>")


THEMES = {
    "chiaro": {"bg": "FFFFFF", "title": "3A2A66", "text": "2B2B2B", "accent": "E2588F"},
    "scuro": {"bg": "1E1B2E", "title": "F5C2D7", "text": "EAEAF0", "accent": "E2588F"},
    "blu": {"bg": "F2F6FC", "title": "1F3C88", "text": "23324D", "accent": "3E7BFA"},
    "verde": {"bg": "F3F8F2", "title": "24563A", "text": "26342B", "accent": "3FA66B"},
}


def _bullet_level(text: str) -> tuple[int, str]:
    stripped = text.lstrip(" ")
    return min((len(text) - len(stripped)) // 2, 4), stripped.lstrip("-*• ").strip()


def _slides_html(title: str, subtitle: str, slides: list[dict], c: dict, root: Path) -> str:
    def esc(s: str) -> str:
        return html_lib.escape(str(s or ""))

    css = f"""
    @page {{ size: 13.333in 7.5in; margin: 0; }}
    body {{ margin: 0; font-family: 'DejaVu Sans', 'Segoe UI', Arial, sans-serif; }}
    .slide {{ width: 13.333in; height: 7.5in; box-sizing: border-box; padding: 0.7in 0.9in; page-break-after: always;
             background: #{c['bg']}; color: #{c['text']}; position: relative; overflow: hidden; display: flex; flex-direction: column; }}
    .slide:last-child {{ page-break-after: auto; }}
    .bar {{ position: absolute; left: 0; top: 0; width: 0.18in; height: 100%; background: #{c['accent']}; }}
    h1 {{ color: #{c['title']}; font-size: 44pt; margin: auto 0 0.2in 0; }}
    .sub {{ font-size: 22pt; margin-bottom: auto; opacity: 0.8; }}
    h2 {{ color: #{c['title']}; font-size: 32pt; margin: 0 0 0.35in 0; border-bottom: 3px solid #{c['accent']}; padding-bottom: 0.1in; }}
    .content {{ display: flex; gap: 0.4in; flex: 1; min-height: 0; }}
    ul {{ margin: 0; padding-left: 0.4in; font-size: 22pt; line-height: 1.45; flex: 1; }}
    li.l1 {{ font-size: 18pt; margin-left: 0.4in; }} li.l2 {{ font-size: 16pt; margin-left: 0.8in; }}
    .img {{ flex: 0 0 42%; display: flex; align-items: center; justify-content: center; }}
    .img img {{ max-width: 100%; max-height: 5in; border-radius: 8px; }}
    """
    parts = [f"<div class='slide'><div class='bar'></div><h1>{esc(title)}</h1><div class='sub'>{esc(subtitle)}</div></div>"]
    for s in slides:
        items = "".join(
            f"<li class='l{lvl}'>{esc(txt)}</li>" for lvl, txt in (_bullet_level(b) for b in s.get("bullets", []))
        )
        img = ""
        if s.get("image"):
            img = _inline_images(f"<div class='img'><img src=\"{esc(s['image'])}\"></div>", root)
        parts.append(f"<div class='slide'><div class='bar'></div><h2>{esc(s.get('title', ''))}</h2>"
                     f"<div class='content'><ul>{items}</ul>{img}</div></div>")
    return (f"<!DOCTYPE html><html lang='it'><head><meta charset='utf-8'><style>{css}</style></head>"
            f"<body>{''.join(parts)}</body></html>")


# ================================================================ PPTX / DOCX

def _build_pptx(path: Path, title: str, subtitle: str, slides: list[dict], c: dict, root: Path):
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt

    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    rgb = lambda h: RGBColor.from_string(h)  # noqa: E731

    def decorate(slide):
        slide.background.fill.solid()
        slide.background.fill.fore_color.rgb = rgb(c["bg"])
        bar = slide.shapes.add_shape(1, 0, 0, Inches(0.18), prs.slide_height)  # 1 = rettangolo
        bar.fill.solid()
        bar.fill.fore_color.rgb = rgb(c["accent"])
        bar.line.fill.background()

    def style(frame, size, color, bold=False):
        for para in frame.paragraphs:
            for run in para.runs:
                run.font.size, run.font.bold = Pt(size), bold
                run.font.color.rgb = rgb(color)

    s = prs.slides.add_slide(prs.slide_layouts[6])  # vuota
    decorate(s)
    box = s.shapes.add_textbox(Inches(0.9), Inches(2.3), Inches(11.5), Inches(1.6))
    box.text_frame.word_wrap = True
    box.text_frame.text = title
    style(box.text_frame, 44, c["title"], bold=True)
    if subtitle:
        sub = s.shapes.add_textbox(Inches(0.9), Inches(3.9), Inches(11.5), Inches(1.2))
        sub.text_frame.word_wrap = True
        sub.text_frame.text = subtitle
        style(sub.text_frame, 22, c["text"])

    for spec in slides:
        s = prs.slides.add_slide(prs.slide_layouts[6])
        decorate(s)
        head = s.shapes.add_textbox(Inches(0.9), Inches(0.5), Inches(11.5), Inches(1.0))
        head.text_frame.word_wrap = True
        head.text_frame.text = str(spec.get("title", ""))
        style(head.text_frame, 32, c["title"], bold=True)
        image = None
        if spec.get("image"):
            ip = (root / spec["image"]).resolve()
            if root in ip.parents and ip.is_file():
                image = ip
        width = Inches(6.6) if image else Inches(11.5)
        body = s.shapes.add_textbox(Inches(0.9), Inches(1.7), width, Inches(5.2))
        tf = body.text_frame
        tf.word_wrap = True
        for i, bullet in enumerate(spec.get("bullets", [])):
            level, text = _bullet_level(str(bullet))
            para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            para.text = ("• " if level == 0 else "– ") + text
            para.level = level
            para.space_after = Pt(8)
            for run in para.runs:
                run.font.size = Pt(22 - 3 * level)
                run.font.color.rgb = rgb(c["text"])
        if image:
            s.shapes.add_picture(str(image), Inches(7.8), Inches(1.8), width=Inches(4.8))
        if spec.get("notes"):
            s.notes_slide.notes_text_frame.text = str(spec["notes"])
    prs.save(str(path))


_INLINE = re.compile(r"(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)")


def _add_runs(paragraph, text: str):
    for part in _INLINE.split(text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**"):
            paragraph.add_run(part[2:-2]).bold = True
        elif part.startswith("`") and part.endswith("`"):
            run = paragraph.add_run(part[1:-1])
            run.font.name = "Courier New"
        elif part.startswith("*") and part.endswith("*"):
            paragraph.add_run(part[1:-1]).italic = True
        else:
            paragraph.add_run(part)


def _markdown_to_docx(markdown_text: str, title: str, path: Path, root: Path):
    """Conversione essenziale: titoli, paragrafi, elenchi, codice, immagini, grassetto/corsivo."""
    from docx import Document
    from docx.shared import Inches

    doc = Document()
    if title:
        doc.core_properties.title = title
    in_code, code_lines = False, []
    for line in markdown_text.splitlines():
        if line.strip().startswith("```"):
            if in_code:
                para = doc.add_paragraph()
                run = para.add_run("\n".join(code_lines))
                run.font.name = "Courier New"
                code_lines = []
            in_code = not in_code
            continue
        if in_code:
            code_lines.append(line)
            continue
        stripped = line.strip()
        if not stripped:
            continue
        heading = re.match(r"^(#{1,6})\s+(.*)", stripped)
        image = re.match(r"^!\[[^\]]*\]\(([^)]+)\)", stripped)
        if heading:
            doc.add_heading(heading.group(2), level=min(len(heading.group(1)), 4))
        elif image:
            ip = (root / image.group(1)).resolve()
            if root in ip.parents and ip.is_file():
                doc.add_picture(str(ip), width=Inches(6))
        elif re.match(r"^[-*+]\s+", stripped):
            _add_runs(doc.add_paragraph(style="List Bullet"), re.sub(r"^[-*+]\s+", "", stripped))
        elif re.match(r"^\d+[.)]\s+", stripped):
            _add_runs(doc.add_paragraph(style="List Number"), re.sub(r"^\d+[.)]\s+", "", stripped))
        elif stripped.startswith(">"):
            _add_runs(doc.add_paragraph(style="Quote"), stripped.lstrip("> "))
        else:
            _add_runs(doc.add_paragraph(), stripped)
    # La firma di sofIA in fondo, a destra (Word non legge gli SVG: la versione PNG).
    import base64
    import io

    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm

    from .firma import PNG_BASE64

    sign = doc.add_paragraph()
    sign.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    sign.add_run().add_picture(io.BytesIO(base64.b64decode(PNG_BASE64)), width=Cm(5.8))
    doc.save(str(path))
