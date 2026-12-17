# Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/convert.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Convert files into the immutable text OEP cites."""

import codecs
import io
import re

import html_markdown
from staging import source_digest

SOURCE_BYTES = 10 * 1024 * 1024
TEXT_BYTES = 160_000
MAX_PAGES = 120
MAX_SEGMENTS = 1500
TEXT_ENCODINGS = ("utf-8-sig", "cp950")


class ConversionError(Exception):
    pass


def decode_text(data):
    utf16 = data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE))
    for encoding in ("utf-16",) if utf16 else TEXT_ENCODINGS:
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ConversionError("encoding")


def _tidy(text):
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    joined = "\n".join(lines).strip("\n")
    return re.sub(r"\n{3,}", "\n\n", joined)


def pdf_pages(data, recognize, media=None):
    try:
        import pypdf
    except ImportError as error:
        raise ConversionError("pdf-unavailable") from error
    # A damaged file, or one that is not a PDF, is said to be one: pypdf can fail with any error here, a UnicodeError
    # included, which was reported as "save the source as UTF-8" (TP401555 field test of KB 1.2.17). OEP 1.0.64 shows
    # an issue it does not know as "invalid".
    try:
        reader = pypdf.PdfReader(io.BytesIO(data), strict=True)
        encrypted = reader.is_encrypted
        count = 0 if encrypted else len(reader.pages)
    except Exception as error:
        raise ConversionError("pdf-invalid") from error
    if encrypted:
        raise ConversionError("pdf-encrypted")
    if count > MAX_PAGES:
        raise ConversionError("limit")
    from raster import PdfRaster

    raster = None
    destinations = {page.indirect_reference.idnum: index for index, page in enumerate(reader.pages, 1)
                    if page.indirect_reference is not None} if media is not None else {}

    def render(number):
        nonlocal raster
        if raster is None:
            raster = PdfRaster(data)
        return raster.page(number, SOURCE_BYTES)

    try:
        for number, page in enumerate(reader.pages, start=1):
            try:
                if media is None:
                    body = _tidy(page.extract_text() or "")
                else:
                    from convert_media import pdf_text
                    body = _tidy(pdf_text(page))
            except Exception:
                body = ""
            extra = []
            if media is not None:
                from convert_media import pdf_media
                extra = pdf_media(page, number, media, lambda: render(number), destinations)
            if meaningful_layer(body):
                yield {"text": "\n\n".join([body, *extra]), "status": "text-layer"}
                continue
            if media is not None and not body and not extra:
                contents = page.get_contents()
                if contents is None or not contents.get_data().strip():
                    yield {"status": "blank"}
                    continue
            try:
                image = render(number)
            except Exception:
                yield {"status": "failed", "warning": "render-failed",
                       **({"text": "\n\n".join(extra), "unit": "unsupported"} if extra else {})}
                continue
            result = recognize(number, "image/png", image)
            if extra:
                if not result.get("text"):
                    result["unit"] = "unsupported"
                result["text"] = "\n\n".join([part for part in [result.get("text"), *extra] if part])
            yield result
    finally:
        if raster is not None:
            raster.close()


def meaningful_layer(body):
    if re.fullmatch(r"\s*(?:page|p\.)\s*\d+(?:\s*(?:of|/)\s*\d+)?\s*", body, re.IGNORECASE):
        return False
    letters = sum(character.isalpha() for character in body)
    readable = letters + sum(character.isdigit() for character in body)
    noise = sum(not character.isprintable() and not character.isspace() or character == "\ufffd" for character in body)
    return (letters >= 2 or readable >= 4) and noise * 4 <= readable


def image_kind(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    raise ConversionError("invalid")


def convert(kind, data, charset, recognize, remove_clutter=True, rich=False):
    title = ""
    pages = []
    images = []
    if kind in ("pdf", "image"):
        segments = []
        remaining = TEXT_BYTES
        from convert_media import Media
        media = Media() if rich else None
        results = pdf_pages(data, recognize, media) if kind == "pdf" else [recognize(1, image_kind(data), data)]
        for number, result in enumerate(results, start=1):
            locator = f"page:{number}"
            body = _tidy(result.get("text", ""))
            remaining -= len(body.encode("utf-8"))
            if remaining < 0:
                raise ConversionError("limit")
            page_status = {key: result[key] for key in ("status", "ocr", "warning") if key in result}
            if page_status["status"] == "blank":
                page_status = {"status": "text-layer", "unit": "blank"}
            pages.append({"locator": locator, **page_status})
            if body.strip():
                if kind == "image" and media is not None:
                    body += "\n\n" + media.image("Original image", data)
                segments.append({"locator": locator, "text": body, **{key: result[key] for key in
                    ("ocr", "lines", "width", "height", "unit") if key in result}})
            elif rich:
                segments.append({"locator": locator, "text": "", "unit": "blank" if result["status"] == "blank" else "unsupported"})
        if media:
            images = media.images
    elif kind == "html":
        title, segments, images, removed_blocks = html_markdown.read(data, charset, remove_clutter, rich)
    elif rich and kind in ("docx", "pptx", "xlsx"):
        from convert_office import read
        from office_reader import ConversionLimit
        try:
            segments, images = read(kind, data)
        except ConversionLimit as error:
            raise ConversionError("limit") from error
    elif kind == "text":
        body = _tidy(decode_text(data))
        segments = [
            {"locator": f"paragraph:{number}", "text": text}
            for number, text in enumerate(re.split(r"\n[ \t]*\n", body), 1) if text.strip()
        ]
    else:
        raise ConversionError("format")
    if not segments and not pages and not rich:
        raise ConversionError("empty")
    if len(segments) > MAX_SEGMENTS or sum(len(item["text"].encode("utf-8")) for item in segments) > TEXT_BYTES:
        raise ConversionError("limit")
    return {"sha256": source_digest(data), "title": title, "segments": segments, "pages": pages,
            **({"htmlVersion": "v6", "removedBlocks": removed_blocks} if kind == "html" else {}),
            **({"images": images} if images else {})}
