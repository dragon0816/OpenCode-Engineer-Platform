"""Office Open XML (docx, xlsx, pptx) to text, with the standard library only."""

import io
import posixpath
import re
import zipfile
import zlib
import xml.etree.ElementTree as ET

from ..reasons import Refusal
from .textual import tidy

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
# A guard against compressed "zip bombs": one XML part may expand to at most this many bytes.
PART_BYTES = 256 * 1024 * 1024


class _Package:
    def __init__(self, data):
        try:
            self.zip = zipfile.ZipFile(io.BytesIO(data))
        except (zipfile.BadZipFile, ValueError):
            raise Refusal("raw-unreadable", detail="not a valid Office file") from None
        self.names = {info.filename: info for info in self.zip.infolist()}

    def xml(self, name, required=True):
        info = self.names.get(name)
        if info is None:
            if required:
                raise Refusal("raw-unreadable", detail="not a valid Office file")
            return None
        if info.file_size > PART_BYTES:
            raise Refusal("raw-unreadable", detail="an Office part is too large")
        try:
            # The size in the zip header is not trusted: read at most one byte past the limit.
            with self.zip.open(info) as part:
                data = part.read(PART_BYTES + 1)
            if len(data) > PART_BYTES:
                raise Refusal("raw-unreadable", detail="an Office part is too large")
            return ET.fromstring(data)
        except (ET.ParseError, zipfile.BadZipFile, RuntimeError, ValueError, EOFError, OSError, zlib.error):
            raise Refusal("raw-unreadable", detail="damaged Office XML") from None

    def rels(self, part):
        folder, name = posixpath.split(part)
        root = self.xml(posixpath.join(folder, "_rels", name + ".rels"), required=False)
        result = {}
        if root is not None:
            for rel in root.iter(REL + "Relationship"):
                target = rel.get("Target", "")
                if rel.get("TargetMode") == "External":
                    continue
                result[rel.get("Id")] = posixpath.normpath(posixpath.join(folder, target)).lstrip("/")
        return result


def _paragraph_text(paragraph):
    parts = []
    for node in paragraph.iter():
        if node.tag == W + "t" and node.text:
            parts.append(node.text)
        elif node.tag == W + "tab":
            parts.append("\t")
        elif node.tag in (W + "br", W + "cr"):
            parts.append("\n")
    return "".join(parts)


def docx(data):
    package = _Package(data)
    body = package.xml("word/document.xml").find(W + "body")
    out = []
    if body is None:
        return ""
    for block in body:
        if block.tag == W + "p":
            text = _paragraph_text(block).strip()
            style = block.find(f"{W}pPr/{W}pStyle")
            level = re.match(r"(?i)heading(\d)", style.get(W + "val", "")) if style is not None else None
            if text:
                out.append(("#" * int(level.group(1)) + " " if level else "") + text)
        elif block.tag == W + "tbl":
            rows = []
            for row in block.iter(W + "tr"):
                cells = [" ".join(_paragraph_text(p).strip() for p in cell.iter(W + "p")).strip()
                         for cell in row.iter(W + "tc")]
                rows.append(" | ".join(cells))
            out.append("\n".join(rows))
    return tidy("\n\n".join(out))


def _column(reference):
    letters = re.match(r"[A-Z]+", reference or "")
    value = 0
    for char in letters.group(0) if letters else "":
        value = value * 26 + ord(char) - 64
    return value


def xlsx(data):
    package = _Package(data)
    shared = []
    strings = package.xml("xl/sharedStrings.xml", required=False)
    if strings is not None:
        for item in strings.iter(S + "si"):
            shared.append("".join(node.text or "" for node in item.iter(S + "t")))
    workbook = package.xml("xl/workbook.xml")
    rels = package.rels("xl/workbook.xml")
    out = []
    for sheet in workbook.iter(S + "sheet"):
        target = rels.get(sheet.get(R + "id"))
        if not target:
            continue
        root = package.xml(target, required=False)
        if root is None:
            continue
        rows = []
        for row in root.iter(S + "row"):
            cells = {}
            for cell in row.iter(S + "c"):
                kind = cell.get("t")
                value = cell.find(S + "v")
                if kind == "inlineStr":
                    text = "".join(node.text or "" for node in cell.iter(S + "t"))
                elif value is None or value.text is None:
                    continue
                elif kind == "s":
                    index = int(value.text) if value.text.isdigit() else -1
                    text = shared[index] if 0 <= index < len(shared) else ""
                elif kind == "b":
                    text = "TRUE" if value.text == "1" else "FALSE"
                else:
                    text = value.text
                if text.strip():
                    cells[_column(cell.get("r"))] = text.strip().replace("\n", " ")
            if cells:
                rows.append(" | ".join(cells[key] for key in sorted(cells)))
        if rows:
            out.append("## Sheet: " + sheet.get("name", "") + "\n" + "\n".join(rows))
    return tidy("\n\n".join(out))


def pptx(data):
    package = _Package(data)
    presentation = package.xml("ppt/presentation.xml")
    rels = package.rels("ppt/presentation.xml")
    out = []
    slide_ids = presentation.find(P + "sldIdLst")
    for number, slide in enumerate(slide_ids if slide_ids is not None else [], 1):
        target = rels.get(slide.get(R + "id"))
        root = package.xml(target, required=False) if target else None
        if root is None:
            continue
        paragraphs = []
        for paragraph in root.iter(A + "p"):
            text = "".join(node.text or "" for node in paragraph.iter(A + "t")).strip()
            if text:
                paragraphs.append(text)
        out.append(f"## Slide {number}\n" + "\n".join(paragraphs))
    return tidy("\n\n".join(out))
