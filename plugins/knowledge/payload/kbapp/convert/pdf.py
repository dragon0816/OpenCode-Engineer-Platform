"""PDF pages: the text layer, and a small renderer for pages that need OCR (pypdfium2, a declared dependency).

This is the app's own renderer (design §2.4), not the legacy ``raster.py``: it renders a page in grayscale and encodes
it as PNG with the standard library.
"""

import struct
import zlib

from ..reasons import Refusal

OCR_IMAGE_BYTES = 10 * 1024 * 1024  # documents.ocr takes PNG or JPEG of at most 10 MB
USABLE_CHARACTERS = 16
RENDER_DPI = 300
LONGEST_SIDES = (2400, 1600)


def _chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def gray_png(width, height, stride, buffer):
    """Encode an 8-bit grayscale bitmap as PNG."""
    pixels = memoryview(buffer).cast("B")
    rows = bytearray((width + 1) * height)
    for row in range(height):
        start = row * stride
        offset = row * (width + 1)
        rows[offset + 1:offset + 1 + width] = pixels[start:start + width]
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header) + _chunk(b"IDAT", zlib.compress(bytes(rows), 6)) +
            _chunk(b"IEND", b""))


def usable(text):
    """A text layer is usable when it has at least 16 letters or digits."""
    return sum(1 for char in text if char.isalnum()) >= USABLE_CHARACTERS


class Pdf:
    def __init__(self, data):
        import pypdfium2

        self._pdfium = pypdfium2
        try:
            self.document = pypdfium2.PdfDocument(data)
        except Exception:  # pypdfium2 raises its own PdfiumError for damaged or encrypted files
            raise Refusal("raw-unreadable", detail="damaged or protected PDF") from None
        self.pages = len(self.document)

    def close(self):
        self.document.close()

    def _page(self, index):
        """The page, or Refusal raw-unreadable: a damaged page refuses this file, never the whole conversion job."""
        try:
            return self.document[index]
        except Exception:  # PdfiumError and anything else pypdfium2 raises for a damaged page
            raise Refusal("raw-unreadable", detail="damaged PDF page") from None

    def text(self, index):
        try:
            return self._text(index)
        except Refusal:
            raise
        except Exception:
            raise Refusal("raw-unreadable", detail="damaged PDF page") from None

    def render(self, index):
        """A grayscale PNG of the page small enough for OCR, or None."""
        try:
            return self._render(index)
        except Refusal:
            raise
        except Exception:
            raise Refusal("raw-unreadable", detail="damaged PDF page") from None

    def _text(self, index):
        page = self._page(index)
        try:
            textpage = page.get_textpage()
            try:
                return textpage.get_text_range().replace("\r\n", "\n").replace("\r", "\n")
            finally:
                textpage.close()
        finally:
            page.close()

    def has_images(self, index):
        page = self._page(index)
        try:
            kinds = (self._pdfium.raw.FPDF_PAGEOBJ_IMAGE,)
            return any(True for _ in page.get_objects(filter=kinds, max_depth=4))
        except Exception:
            return True
        finally:
            page.close()

    def _render(self, index):
        page = self._page(index)
        try:
            longest = max(page.get_size()) or 1
            for side in LONGEST_SIDES:
                scale = min(RENDER_DPI / 72, side / longest)
                bitmap = page.render(scale=scale, grayscale=True,
                                     force_bitmap_format=self._pdfium.raw.FPDFBitmap_Gray)
                try:
                    png = gray_png(bitmap.width, bitmap.height, bitmap.stride, bitmap.buffer)
                finally:
                    bitmap.close()
                if len(png) <= OCR_IMAGE_BYTES:
                    return png
            return None
        finally:
            page.close()
