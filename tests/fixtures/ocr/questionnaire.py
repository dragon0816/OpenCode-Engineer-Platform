"""Rasterize a synthetic questionnaire PDF into a PNG and an image-only PDF. All text is invented test data."""

import struct
import sys
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, EncodedStreamObject, NameObject, NumberObject

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "plugins/bi-knowledge/payload"))
from raster import PdfRaster


def scanned_pdf(png, target):
    width, height = struct.unpack_from(">II", png, 16)
    data = bytearray()
    offset = 8
    while offset < len(png):
        size, kind = struct.unpack_from(">I4s", png, offset)
        if kind == b"IDAT":
            data.extend(png[offset + 8:offset + 8 + size])
        offset += size + 12
    image = EncodedStreamObject()
    image._data = bytes(data)
    for key, value in {"Type": "/XObject", "Subtype": "/Image", "ColorSpace": "/DeviceRGB", "Width": width, "Height": height,
                       "Filter": "/FlateDecode", "BitsPerComponent": 8}.items():
        image[NameObject("/" + key)] = NameObject(value) if isinstance(value, str) else NumberObject(value)
    image[NameObject("/DecodeParms")] = DictionaryObject({NameObject("/" + key): NumberObject(value)
        for key, value in {"Predictor": 15, "Columns": width, "Colors": 3, "BitsPerComponent": 8}.items()})
    writer = PdfWriter()
    page = writer.add_blank_page(612, 792)
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): DictionaryObject({NameObject("/Scan"): writer._add_object(image)})})
    contents = DecodedStreamObject()
    contents.set_data(b"q 612 0 0 792 0 0 cm /Scan Do Q")
    page[NameObject("/Contents")] = writer._add_object(contents)
    writer.write(target)
    assert PdfReader(target).pages[0].extract_text() == ""


root = Path(sys.argv[1])
raster = PdfRaster((root / "questionnaire-source.pdf").read_bytes())
try:
    png = raster.page(1, 10 * 1024 * 1024)
finally:
    raster.close()
(root / "questionnaire.png").write_bytes(png)
scanned_pdf(png, root / "questionnaire-scanned.pdf")
