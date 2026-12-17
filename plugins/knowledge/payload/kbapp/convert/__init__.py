"""The app's own document-to-text converter (design §2.4).

Formats: plain text and Markdown, HTML, docx, xlsx, pptx, PDF, and PNG and JPEG images. A PDF page without a usable
text layer is rendered and read with the generic core call ``documents.ocr``; mixed PDFs are decided page by page; a
PNG or JPEG raw file is sent as it is. The rendition marks every OCR page with its page number and the engine, so a
card's locator and the agent can tell OCR text from a text layer. Other image formats are refused with
「請先把圖片轉成 PNG 或 JPEG」.

``documents.ocr`` keeps its existing per-job bounds: page numbers count up to at most 120 per job (the app passes a
job-wide sequence number), PNG or JPEG of at most 10 MB. When a job nears them, conversion stops at a page boundary
and returns a ``partial`` state the next job continues from.
"""

import base64
import time

from ..host import HostError
from ..reasons import Refusal, reason
from . import office, textual
from .pdf import OCR_IMAGE_BYTES, Pdf, usable

OCR_PAGES_PER_JOB = 120
TEXT_EXTENSIONS = {"txt", "text", "md", "markdown", "csv", "tsv", "json", "xml", "log", "yaml", "yml", "ini", "rst"}
HTML_EXTENSIONS = {"html", "htm", "xhtml"}
REFUSED_IMAGES = {"tif", "tiff", "bmp", "gif", "webp", "heic", "heif", "avif", "jp2", "ico"}


def detect(name, data):
    """The reader for a file: 'text', 'html', 'docx', 'xlsx', 'pptx', 'pdf', 'png' or 'jpeg'; else Refusal."""
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    head = data[:16]
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if (head.startswith((b"II*\x00", b"MM\x00*", b"GIF87a", b"GIF89a", b"BM")) or
            (head[:4] == b"RIFF" and data[8:12] == b"WEBP") or data[4:12] in (b"ftypheic", b"ftypheix", b"ftypmif1")):
        raise Refusal("raw-image-format")
    if ext in REFUSED_IMAGES:
        raise Refusal("raw-image-format")
    if b"%PDF-" in data[:1024]:
        return "pdf"
    if ext in ("docx", "xlsx", "pptx"):
        return ext
    if ext in HTML_EXTENSIONS:
        return "html"
    if ext in TEXT_EXTENSIONS:
        return "text"
    raise Refusal("raw-unsupported", ext="." + ext if ext else "(no extension)")


class Ocr:
    """documents.ocr for one job: a job-wide page sequence (1..120) and the time a reading takes."""

    def __init__(self, host):
        self.host = host
        self.used = 0
        self.slowest = 10.0

    def can_read(self):
        return self.used < OCR_PAGES_PER_JOB and not self.host.budget.near(calls=1, seconds=self.slowest * 1.5)

    def read(self, mime, image):
        self.used += 1
        started = time.monotonic()
        reply = self.host.call("documents.ocr", page=self.used, mime=mime, base64=base64.b64encode(image).decode("ascii"))
        self.slowest = max(self.slowest, time.monotonic() - started)
        return reply if isinstance(reply, dict) else {}


def _ocr_text(reply):
    text = (reply.get("text") or "").strip()
    table = (reply.get("table") or "").strip()
    return textual.tidy(text + ("\n\n" + table if table else "")) if (text or table) else ""


def _marker(reply):
    engine = ((reply.get("ocr") or {}).get("engine") or "").strip()
    marker = f"[OCR: {engine}]" if engine else "[OCR]"
    if reply.get("warning"):
        marker += f" [warning: {reply['warning']}]"
    return marker


def _content(text):
    return any(char.isalnum() for char in text)


def _no_text(warnings):
    detail = " [OCR: " + ", ".join(sorted(set(warnings))) + "]" if warnings else ""
    return Refusal("raw-no-text", warning=detail, ocr=",".join(sorted(set(warnings))))


def convert(name, data, ocr, state=None):
    """Convert one raw file.

    Returns ``{"status": "done", "text", "ocrPages", "warnings"}``, ``{"status": "partial", "state"}`` (an OCR
    bound was reached; ``state`` continues it) or raises Refusal with the reason.
    """
    kind = detect(name, data)
    if kind in ("text",):
        text = textual.plain(data)
    elif kind == "html":
        text = textual.from_html(data)
    elif kind == "docx":
        text = office.docx(data)
    elif kind == "xlsx":
        text = office.xlsx(data)
    elif kind == "pptx":
        text = office.pptx(data)
    elif kind in ("png", "jpeg"):
        return _image(kind, data, ocr)
    else:
        return _pdf(data, ocr, state or {})
    if not _content(text):
        raise _no_text([])
    return {"status": "done", "text": text, "ocrPages": 0, "warnings": []}


def _image(kind, data, ocr):
    if len(data) > OCR_IMAGE_BYTES:
        raise Refusal("raw-image-size")
    if not ocr.can_read():
        return {"status": "partial", "state": {}}
    reply = _read(ocr, "image/" + kind, data)
    text = _ocr_text(reply)
    warnings = [reply["warning"]] if reply.get("warning") else []
    if not _content(text):
        raise _no_text(warnings)
    return {"status": "done", "text": _marker(reply) + "\n" + text, "ocrPages": 1, "warnings": warnings}


def _read(ocr, mime, image):
    try:
        return ocr.read(mime, image)
    except HostError as error:
        if error.code in ("call-budget",):
            raise
        return {"status": "failed", "warning": error.code}


def _pdf(data, ocr, state):
    pdf = Pdf(data)
    try:
        pages = list(state.get("pages", []))
        warnings = list(state.get("warnings", []))
        ocr_pages = state.get("ocrPages", 0)
        for index in range(state.get("next", 0), pdf.pages):
            if ocr.host.budget.near(calls=0, seconds=5):
                return {"status": "partial", "state": {"next": index, "pages": pages, "warnings": warnings,
                                                       "ocrPages": ocr_pages}}
            layer = pdf.text(index).strip()
            number = index + 1
            if usable(layer) or not pdf.has_images(index):
                pages.append(f"[Page {number}]\n{textual.tidy(layer)}" if layer else f"[Page {number}]")
                continue
            if not ocr.can_read():
                return {"status": "partial", "state": {"next": index, "pages": pages, "warnings": warnings,
                                                       "ocrPages": ocr_pages}}
            image = pdf.render(index)
            if image is None:
                warnings.append("page-too-large")
                pages.append(f"[Page {number}]\n{textual.tidy(layer)}" if layer else f"[Page {number}]")
                continue
            reply = _read(ocr, "image/png", image)
            ocr_pages += 1
            if reply.get("warning"):
                warnings.append(reply["warning"])
            text = _ocr_text(reply)
            if _content(text):
                pages.append(f"[Page {number}] {_marker(reply)}\n{text}")
            else:
                pages.append(f"[Page {number}]\n{textual.tidy(layer)}" if layer else f"[Page {number}]")
        text = "\n\n".join(pages)
        if not _content("\n".join(page.split("\n", 1)[1] if "\n" in page else "" for page in pages)):
            raise _no_text(warnings)
        return {"status": "done", "text": text, "ocrPages": ocr_pages, "warnings": sorted(set(warnings))}
    finally:
        pdf.close()


def reason_of(refusal):
    return refusal.reason if isinstance(refusal, Refusal) else reason("raw-unreadable", detail="unexpected error")
