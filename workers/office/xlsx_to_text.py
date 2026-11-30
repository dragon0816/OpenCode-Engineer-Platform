"""Project Office files (workbooks, Word documents, PowerPoint decks) to bounded text without opening Office."""

import csv
import io
import math
import posixpath
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MIB = 1024 * 1024
NEWLINE = chr(10)
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


class NoDtd(ET.TreeBuilder):
    def doctype(self, *_):
        raise ValueError("DTD is unsupported")


def read_xml(archive, name):
    with archive.open(name) as stream:
        entry = archive.getinfo(name)
        data = stream.read(entry.file_size + 1)
    if len(data) != entry.file_size:
        raise ValueError("invalid ZIP entry")
    return ET.fromstring(data, parser=ET.XMLParser(target=NoDtd()))


PACKAGES = {
    "xlsx": ("/xl/workbook.xml", "spreadsheetml.sheet"),
    "docx": ("/word/document.xml", "wordprocessingml.document"),
    "pptx": ("/ppt/presentation.xml", "presentationml.presentation"),
}


def validate_archive(archive, word=False, package=None):
    package = package or ("docx" if word else "xlsx")
    links = package != "xlsx"
    # Decks carry many slide parts and embedded chart workbooks; the projection reads slide XML only.
    deck = package == "pptx"
    entries = archive.infolist()
    if len(entries) > (4096 if deck else 512) or sum(entry.file_size for entry in entries) > 100 * MIB:
        raise ValueError("archive expansion limit")
    names = {entry.filename for entry in entries}
    if len(names) != len(entries):
        raise ValueError("duplicate ZIP entry")
    for entry in entries:
        name = entry.filename
        if (entry.flag_bits & 1 or re.search(r"[\\:%?#\x00-\x1f]", name)
                or set(name.rstrip("/").split("/")) & {"", ".", ".."}
                or re.search(r"(^|/)(externalLinks|activeX|vbaProject[^/]*)(/|$)", name, re.I)
                or not deck and re.search(r"(^|/)embeddings(/|$)", name, re.I)):
            raise ValueError("unsupported ZIP entry")
        if name.endswith(".rels"):
            for link in read_xml(archive, name):
                if (link.get("TargetMode", "Internal") != "Internal" and
                        not (links and link.get("Type") == DOC + "/hyperlink")):
                    raise ValueError("external relationships are unsupported")
    manifest = read_xml(archive, "[Content_Types].xml")
    main, kind = PACKAGES[package]
    if not any(item.get("PartName") == main and item.get("ContentType") ==
               f"application/vnd.openxmlformats-officedocument.{kind}.main+xml" for item in manifest):
        raise ValueError("unsupported Office package type")
    return names


def project_word(source):
    word = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    drawing = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
    with ZipFile(io.BytesIO(source)) as archive:
        validate_archive(archive, word=True)
        document = read_xml(archive, "word/document.xml")
        body = document.find(word + "body")
        if document.tag != word + "document" or body is None:
            raise ValueError("invalid Word document")
        lines = []
        for paragraph in body.iter(word + "p"):
            parts = []
            for node in paragraph.iter():
                if node.tag == word + "t":
                    parts.append(node.text or "")
                elif node.tag == word + "tab":
                    parts.append("\t")
                elif node.tag in {word + "br", word + "cr"}:
                    parts.append("\n")
                elif node.tag == drawing + "docPr":
                    label = node.get("descr") or node.get("title")
                    parts.append(f" [Image: {label}]" if label else " [Image: no alternative text]")
            lines.append("".join(parts).strip())
        data = "\n".join(lines).strip().encode("utf-8")
        if not data or len(data) > MIB:
            raise ValueError("Word text projection limit")
        return data


def project_presentation(source):
    """One block per slide in show order: a "Slide N" line, its text and image descriptions, then its notes."""
    drawing = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    deck = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
    related = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

    def target(base, value):
        # Relationship targets are relative to the part's folder; they must stay inside ppt/.
        name = posixpath.normpath(value[1:] if value.startswith("/") else posixpath.join(posixpath.dirname(base), value))
        if not re.fullmatch(r"ppt/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*\.xml", name):
            raise ValueError("invalid slide target")
        return name

    def relationships(archive, part, names):
        rels = posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels")
        if rels not in names:
            return {}
        return {link.get("Id"): link for link in read_xml(archive, rels).findall(REL + "Relationship")
                if link.get("TargetMode", "Internal") == "Internal"}

    def lines(root):
        result = []
        for node in root.iter():
            if node.tag == drawing + "p":
                text = "".join(part.text or "" if part.tag == drawing + "t" else NEWLINE if part.tag == drawing + "br" else ""
                               for part in node.iter()).strip()
                result.extend(line.strip() for line in text.split(NEWLINE) if line.strip())
            elif node.tag == deck + "cNvPr" and node.get("descr"):
                result.append(f"[Image: {node.get('descr').strip()}]")
        return result

    with ZipFile(io.BytesIO(source)) as archive:
        names = validate_archive(archive, package="pptx")
        presentation = read_xml(archive, "ppt/presentation.xml")
        if presentation.tag != deck + "presentation":
            raise ValueError("invalid presentation")
        links = relationships(archive, "ppt/presentation.xml", names)
        order = presentation.findall(f"{deck}sldIdLst/{deck}sldId")
        if not 0 < len(order) <= 500:
            raise ValueError("slide count limit")
        blocks = []
        for number, slide in enumerate(order, 1):
            link = links.get(slide.get(related + "id"))
            if link is None or link.get("Type") != DOC + "/slide":
                raise ValueError("invalid slide relationship")
            part = target("ppt/presentation.xml", link.get("Target", ""))
            body = lines(read_xml(archive, part))
            for note in relationships(archive, part, names).values():
                if note.get("Type") == DOC + "/notesSlide":
                    notes = [line for line in lines(read_xml(archive, target(part, note.get("Target", ""))))
                             if not re.fullmatch(r"\d+", line)]
                    if notes:
                        body.append("Notes: " + " ".join(notes))
            blocks.append(NEWLINE.join([f"Slide {number}", *body]))
        # A blank line separates slides, so each slide becomes one cited passage.
        data = (NEWLINE * 2).join(blocks).encode("utf-8")
        if len(data) > MIB:
            raise ValueError("PowerPoint text projection limit")
        return data


def cell_value(cell, shared):
    if cell.find(NS + "f") is not None:
        return "[formula omitted]"
    kind = cell.get("t", "n")
    value = cell.findtext(NS + "v", "")
    if kind == "inlineStr":
        return "".join(node.text or "" for node in cell.findall(f".//{NS}t"))
    if kind == "s":
        index = int(value)
        if not 0 <= index < len(shared):
            raise ValueError("shared string index")
        return shared[index]
    if kind == "b":
        if value not in {"0", "1"}:
            raise ValueError("invalid boolean")
        return "TRUE" if value == "1" else "FALSE"
    if kind == "n" and value and not math.isfinite(float(value)):
        raise ValueError("invalid number")
    if kind not in {"n", "str", "e", "d"}:
        raise ValueError("unsupported cell type")
    return value


def project(content):
    return project_stream(io.BytesIO(content))


def project_stream(source):
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    with ZipFile(source) as archive:
        names = validate_archive(archive)
        shared = []
        if "xl/sharedStrings.xml" in names:
            shared = ["".join(node.text or "" for node in item.findall(f".//{NS}t"))
                      for item in read_xml(archive, "xl/sharedStrings.xml").findall(NS + "si")]
        book = read_xml(archive, "xl/workbook.xml")
        sheets = book.findall(f"{NS}sheets/{NS}sheet")
        if not 0 < len(sheets) <= 10:
            raise ValueError("worksheet count limit")
        links = {}
        for link in read_xml(archive, "xl/_rels/workbook.xml.rels").findall(REL + "Relationship"):
            if link.get("Type") != DOC + "/worksheet":
                continue
            target = link.attrib["Target"]
            if set(target.lstrip("/").split("/")) & {"", ".", ".."}:
                raise ValueError("invalid worksheet target")
            name = target[1:] if target.startswith("/") else posixpath.join("xl", target)
            if not re.fullmatch(r"xl/worksheets/[A-Za-z0-9_.-]+\.xml", name) or link.attrib["Id"] in links:
                raise ValueError("invalid worksheet relationship")
            links[link.attrib["Id"]] = name
        seen = set()
        for sheet in sheets:
            title = sheet.attrib["name"]
            target = links[sheet.attrib[f"{{{DOC}}}id"]]
            if not title or title in seen or target in seen:
                raise ValueError("duplicate worksheet")
            seen.update((title, target))
            worksheet = read_xml(archive, target)
            data = worksheet.findall(NS + "sheetData")
            if worksheet.tag != NS + "worksheet" or len(data) != 1:
                raise ValueError("invalid worksheet")
            writer.writerow(["Sheet", title])
            previous = 0
            for row in data[0]:
                index = int(row.attrib["r"])
                if row.tag != NS + "row" or not previous < index <= 500:
                    raise ValueError("row limit or ordering")
                previous = index
                values = []
                for cell in row:
                    coordinate = re.fullmatch(r"([A-Z]{1,2})([1-9][0-9]{0,2})", cell.get("r", ""))
                    if cell.tag != NS + "c" or coordinate is None or int(coordinate[2]) != index:
                        raise ValueError("invalid cell coordinate")
                    column = 0
                    for letter in coordinate[1]:
                        column = column * 26 + ord(letter) - ord("A") + 1
                    if not len(values) < column <= 50:
                        raise ValueError("column limit or ordering")
                    values.extend([""] * (column - len(values) - 1))
                    values.append(cell_value(cell, shared))
                writer.writerow([f"Row {index}", *values])
                if output.tell() > MIB:
                    raise ValueError("CSV projection limit")
            writer.writerow([])
    data = output.getvalue().encode("utf-8", errors="strict")
    if len(data) > MIB:
        raise ValueError("CSV projection limit")
    return data


if __name__ == "__main__":
    try:
        source = sys.stdin.buffer.read(20 * MIB + 1)
        if len(source) > 20 * MIB:
            raise ValueError("upload limit")
        mode = sys.argv[1:]
        sys.stdout.buffer.write(project_word(source) if mode == ["--word"] else
                                project_presentation(source) if mode == ["--pptx"] else project(source))
    except Exception:
        sys.stderr.write("Unsupported Office file or conversion limit exceeded.\n")
        sys.exit(1)
