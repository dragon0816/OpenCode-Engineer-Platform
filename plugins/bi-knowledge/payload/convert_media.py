"""Markdown media helpers for the built-in conversion skill."""

import base64
import hashlib
import re
import struct
import zlib
from urllib.parse import quote, urlsplit

from html_media import markdown_table


def label(text):
    return re.sub(r"([\\\[\]])", r"\\\1", " ".join(str(text).split()))


def link(text, destination, relative=False):
    try:
        url = urlsplit(destination)
    except ValueError:
        return label(text)
    if not destination or len(destination) > 2048 or re.search(r"[\x00-\x20\\]", destination):
        return label(text)
    if url.scheme and url.scheme not in ("https", "http", "mailto") or not url.scheme and not relative:
        return label(text)
    if url.scheme in ("https", "http") and (not url.netloc or url.username or url.password):
        return label(text)
    return f"[{label(text)}]({quote(destination, safe=':/?#[]@!$&*+,;=%')})"


class Media:
    def __init__(self):
        self.images = []
        self.remaining = 32 * 1024 * 1024
        self.by_digest = {}

    @staticmethod
    def unavailable(alt):
        return f"![{label(alt)}](assets/unsupported)"

    def image(self, alt, data):
        mime = next((kind for signature, kind in (
            (b"\x89PNG\r\n\x1a\n", "image/png"),
            (b"\xff\xd8\xff", "image/jpeg"),
            (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"),
        ) if data.startswith(signature)), None)
        if not mime and data.startswith(b"RIFF") and data[8:12] == b"WEBP":
            mime = "image/webp"
        if not mime or len(data) > 8 * 1024 * 1024:
            return self.unavailable(alt)
        digest = hashlib.sha256(data).digest()
        if asset := self.by_digest.get(digest):
            return f"![{label(alt)}](bi-asset:{asset})"
        if len(data) > self.remaining or len(self.images) == 100:
            return self.unavailable(alt)
        self.remaining -= len(data)
        asset = f"image:{len(self.images) + 1}"
        self.by_digest[digest] = asset
        self.images.append({"asset": asset, "urls": [], "chart": False, "embedded": {
            "mime": mime, "base64": base64.b64encode(data).decode("ascii"),
        }})
        return f"![{label(alt)}](bi-asset:{asset})"


def pdf_text(page):
    """Recognize consecutive rows of text cells with matching PDF x coordinates."""
    aligned = {}

    def collect(text, cm, tm, _font, size):
        text = text.strip()
        if not text or "\n" in text or cm[1] or cm[2] or tm[1] or tm[2]:
            return
        x, y = tm[4] * cm[0] + cm[4], tm[5] * cm[3] + cm[5]
        row = round(y / 3) * 3
        aligned.setdefault(row, []).append((x, text, size))

    original = page.extract_text(visitor_text=collect) or ""
    groups = []
    previous = ()
    previous_y = None
    for y, entries in sorted(aligned.items(), reverse=True):
        entries.sort()
        if len(entries) < 2 or any(right[0] - left[0] < 12 for left, right in zip(entries, entries[1:])):
            previous = ()
            continue
        columns = tuple(round(x / 5) for x, _, _ in entries)
        row = [text for _, text, _ in entries]
        if columns == previous and previous_y is not None and 2 < previous_y - y <= 42:
            groups[-1].append(row)
        else:
            groups.append([row])
        previous, previous_y = columns, y
    # Keep text for which coordinates cannot be interpreted (rotated or multiline runs).
    for rows in groups:
        if len(rows) < 2:
            continue
        pattern = r"\s+".join(re.escape(cell) for row in rows for cell in row)
        original = re.sub(pattern, lambda _: "\n\n" + markdown_table(rows[0], rows[1:]) + "\n\n", original, count=1)
    return original


def _png(width, height, channels, data):
    def chunk(kind, value):
        return struct.pack(">I", len(value)) + kind + value + struct.pack(">I", zlib.crc32(kind + value))

    stride = width * channels
    rows = b"".join(b"\0" + data[start:start + stride] for start in range(0, len(data), stride))
    header = struct.pack(">IIBBBBB", width, height, 8, 0 if channels == 1 else 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def _pdf_images(resources, seen, depth=0):
    if depth > 8 or len(seen) >= 100:
        return
    xobjects = resources.get("/XObject")
    if not xobjects:
        return
    for source in xobjects.get_object().values():
        value = source.get_object()
        if id(value) in seen:
            continue
        seen.add(id(value))
        kind = value.get("/Subtype")
        if kind == "/Form":
            yield from _pdf_images(value.get("/Resources") or {}, seen, depth + 1)
        elif kind == "/Image":
            yield value
        if len(seen) >= 100:
            break


def pdf_media(page, number, media, render, destinations):
    results = []
    annotations = page.get("/Annots")
    for reference in annotations.get_object() if annotations is not None else []:
        annotation = reference.get_object()
        action = annotation.get("/A") or {}
        address = action.get("/URI")
        if isinstance(address, str):
            results.append(link(annotation.get("/Contents") or address, address))
        elif annotation.get("/Subtype") in ("/Movie", "/RichMedia", "/Screen"):
            results.append(f"video at original page {number}")
        else:
            destination = annotation.get("/Dest") or action.get("/D")
            if isinstance(destination, list) and destination and (page_number := destinations.get(getattr(destination[0], "idnum", None))):
                results.append(link(annotation.get("/Contents") or f"Page {page_number}", f"#page-{page_number}", relative=True))
    fallback = False
    for image in _pdf_images(page.get("/Resources") or {}, set()):
        try:
            width, height = image.get("/Width"), image.get("/Height")
            if not isinstance(width, int) or not isinstance(height, int) or not 0 < width * height <= 4_000_000:
                fallback = True
                continue
            raw = image.get_data()
            channels = {"/DeviceGray": 1, "/DeviceRGB": 3}.get(str(image.get("/ColorSpace")))
            if raw.startswith(b"\xff\xd8\xff"):
                results.append(media.image(f"Image on page {number}", raw))
            elif channels and image.get("/BitsPerComponent") == 8 and width * height * channels == len(raw) <= 4_000_000:
                results.append(media.image(f"Image on page {number}", _png(width, height, channels, raw)))
            else:
                fallback = True
        except Exception:
            fallback = True
    if fallback:
        try:
            results.append(media.image(f"Original page {number} with images", render()))
        except Exception:
            results.append(media.unavailable(f"Image on page {number}"))
    return results
