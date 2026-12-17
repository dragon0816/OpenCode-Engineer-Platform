"""Synthetic documents built in memory: PDFs (text pages, image-only "scanned" pages, blank pages), Office files and
images. No real documents, names or data."""

import io
import zipfile

import support  # noqa: F401
from kbapp.convert.pdf import gray_png


def _escape(text):
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def pdf(pages, size=100):
    """A PDF whose pages are ("text", "line 1\\nline 2"), ("image", None) or ("blank", None)."""
    objects = {1: b"<< /Type /Catalog /Pages 2 0 R >>", 3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
               4: (b"<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray "
                   b"/BitsPerComponent 8 /Length 64 >>\nstream\n" + bytes(range(0, 256, 4)) + b"\nendstream")}
    kids = []
    number = 5
    for kind, text in pages:
        page, content = number, number + 1
        number += 2
        kids.append(page)
        if kind == "text":
            lines = text.split("\n")
            ops = ["BT", "/F1 6 Tf", f"4 {size - 10} Td"]
            for index, line in enumerate(lines):
                if index:
                    ops.append("0 -8 Td")
                ops.append(f"({_escape(line)}) Tj")
            ops.append("ET")
            stream = "\n".join(ops).encode("latin-1")
        elif kind == "image":
            stream = f"q {size - 20} 0 0 {size - 20} 10 10 cm /Im0 Do Q".encode("ascii")
        else:
            stream = b""
        objects[content] = b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"
        objects[page] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Contents %d 0 R "
                         b"/Resources << /Font << /F1 3 0 R >> /XObject << /Im0 4 0 R >> >> >>" % (size, size, content))
    objects[2] = b"<< /Type /Pages /Kids [" + b" ".join(b"%d 0 R" % kid for kid in kids) + b"] /Count %d >>" % len(kids)
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = {}
    for key in sorted(objects):
        offsets[key] = out.tell()
        out.write(b"%d 0 obj\n" % key + objects[key] + b"\nendobj\n")
    start = out.tell()
    count = max(objects) + 1
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % count)
    for key in range(1, count):
        out.write(b"%010d 00000 n \n" % offsets[key])
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (count, start))
    return out.getvalue()


def png(width=4, height=4):
    return gray_png(width, height, width, bytes(range(width * height)))


def jpeg():
    # Only the signature matters to the fake OCR call; the app never decodes images.
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


def _zip(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, text in files.items():
            archive.writestr(name, text)
    return out.getvalue()


W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def docx():
    body = (f'<w:document {W}><w:body>'
            '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>X100 overview</w:t></w:r></w:p>'
            '<w:p><w:r><w:t xml:space="preserve">Calibration interval: </w:t></w:r><w:r><w:t>18 months.</w:t></w:r></w:p>'
            '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Property</w:t></w:r></w:p></w:tc>'
            '<w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr>'
            '<w:tr><w:tc><w:p><w:r><w:t>Weight</w:t></w:r></w:p></w:tc>'
            '<w:tc><w:p><w:r><w:t>2 kg</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            '</w:body></w:document>')
    return _zip({"word/document.xml": body})


def xlsx():
    main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    rel = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    return _zip({
        "xl/workbook.xml": (f'<workbook {main} {rel}><sheets><sheet name="Specs" sheetId="1" r:id="rId1"/>'
                            '<sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>'),
        "xl/_rels/workbook.xml.rels": (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="x"/>'
            '<Relationship Id="rId2" Target="worksheets/sheet2.xml" Type="x"/></Relationships>'),
        "xl/sharedStrings.xml": f'<sst {main}><si><t>Model</t></si><si><t>X100</t></si></sst>',
        "xl/worksheets/sheet1.xml": (
            f'<worksheet {main}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr">'
            '<is><t>Interval</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2"><v>18</v></c>'
            '<c r="D2" t="b"><v>1</v></c></row></sheetData></worksheet>'),
        "xl/worksheets/sheet2.xml": f'<worksheet {main}><sheetData/></worksheet>',
    })


def pptx():
    p = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
    a = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    r = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

    def slide(text):
        return f'<p:sld {p} {a}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p>' \
               '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>'

    return _zip({
        "ppt/presentation.xml": (f'<p:presentation {p} {r}><p:sldIdLst><p:sldId id="256" r:id="rId2"/>'
                                 '<p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>'),
        "ppt/_rels/presentation.xml.rels": (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="slides/slide2.xml" Type="x"/>'
            '<Relationship Id="rId2" Target="slides/slide1.xml" Type="x"/></Relationships>'),
        "ppt/slides/slide1.xml": slide("First slide"),
        "ppt/slides/slide2.xml": slide("Second slide"),
    })


def ocr_reply(page, text=None, engine="Windows.Media.Ocr (en-US)", warning=None):
    if text is None:
        text = f"Synthetic scanned text for reading {page}."
    if not text:
        return {"status": "failed", "warning": warning or "local-unavailable"}
    reply = {"status": "local", "text": text, "lines": [], "ocr": {"provenance": "OCR", "engine": engine}}
    if warning:
        reply["warning"] = warning
    return reply


def default_ocr(page, mime, data):
    """The fake documents.ocr reply used unless a test scripts another one."""
    return ocr_reply(page)
