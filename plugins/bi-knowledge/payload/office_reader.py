"""Project Office files (workbooks, Word documents, PowerPoint decks) to bounded text without opening Office."""

import csv
import io
import math
import os
import posixpath
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MIB = 1024 * 1024
ARCHIVE_LIMIT = 500 * MIB
XML_PART_LIMIT = 16 * MIB
XML_TOTAL_LIMIT = 100 * MIB
NEWLINE = chr(10)
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


class NoDtd(ET.TreeBuilder):
    def doctype(self, *_):
        raise ValueError("DTD is unsupported")


class ConversionLimit(ValueError):
    pass


class OfficeArchive(ZipFile):
    def __init__(self, source):
        super().__init__(source)
        self.xml_left = XML_TOTAL_LIMIT

    def xml(self, name):
        entry = self.getinfo(name)
        if entry.file_size > min(XML_PART_LIMIT, self.xml_left):
            raise ConversionLimit("XML expansion limit")
        self.xml_left -= entry.file_size
        with self.open(entry) as stream:
            data = stream.read(entry.file_size + 1)
        if len(data) != entry.file_size:
            raise ValueError("invalid ZIP entry")
        return ET.fromstring(data, parser=ET.XMLParser(target=NoDtd()))


PACKAGES = {
    "xlsx": ("/xl/workbook.xml", "spreadsheetml.sheet"),
    "docx": ("/word/document.xml", "wordprocessingml.document"),
    "pptx": ("/ppt/presentation.xml", "presentationml.presentation"),
}


def validate_archive(archive, word=False, package=None, rich=False):
    package = package or ("docx" if word else "xlsx")
    links = package != "xlsx"
    entries = archive.infolist()
    if len(entries) > 20_000:
        raise ConversionLimit("ZIP entry count limit")
    names = {entry.filename for entry in entries}
    if len(names) != len(entries):
        raise ValueError("duplicate ZIP entry")
    for entry in entries:
        name = entry.filename
        if (entry.flag_bits & 1 or re.search(r"[\\:%?#\x00-\x1f]", name)
                or set(name.rstrip("/").split("/")) & {"", ".", ".."}
                or re.search(r"(^|/)(externalLinks|activeX|vbaProject[^/]*)(/|$)", name, re.I)):
            raise ValueError("unsupported ZIP entry")
        # Never inflate embedded media or objects. Only relationship and document XML count toward the XML budget.
        if name.endswith(".rels") and not re.search(r"(^|/)(media|embeddings)(/|$)", name, re.I):
            for link in archive.xml(name):
                if (not rich and link.get("TargetMode", "Internal") != "Internal" and
                        not (links and link.get("Type") == DOC + "/hyperlink")):
                    raise ValueError("external relationships are unsupported")
    manifest = archive.xml("[Content_Types].xml")
    main, kind = PACKAGES[package]
    if not any(item.get("PartName") == main and item.get("ContentType") ==
               f"application/vnd.openxmlformats-officedocument.{kind}.main+xml" for item in manifest):
        raise ValueError("unsupported Office package type")
    return names


def project_word(source):
    word = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    drawing = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
    with OfficeArchive(source) as archive:
        validate_archive(archive, word=True)
        document = archive.xml("word/document.xml")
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
        if not data:
            raise ValueError("empty Word document")
        if len(data) > MIB:
            raise ConversionLimit("Word text projection limit")
        return data


def project_presentation(source, bi_visuals=False):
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
        return {link.get("Id"): link for link in archive.xml(rels).findall(REL + "Relationship")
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

    with OfficeArchive(source) as archive:
        names = validate_archive(archive, package="pptx")
        presentation = archive.xml("ppt/presentation.xml")
        if presentation.tag != deck + "presentation":
            raise ValueError("invalid presentation")
        links = relationships(archive, "ppt/presentation.xml", names)
        order = presentation.findall(f"{deck}sldIdLst/{deck}sldId")
        if not order:
            raise ValueError("empty presentation")
        if len(order) > 2000:
            raise ConversionLimit("slide count limit")
        blocks = []
        remaining = MIB
        for number, slide in enumerate(order, 1):
            link = links.get(slide.get(related + "id"))
            if link is None or link.get("Type") != DOC + "/slide":
                raise ValueError("invalid slide relationship")
            part = target("ppt/presentation.xml", link.get("Target", ""))
            root = archive.xml(part)
            body = lines(root)
            slide_links = relationships(archive, part, names)
            if bi_visuals:
                from convert_office import slide_visuals
                body.extend(slide_visuals(archive, part, root, {key: node.attrib for key, node in slide_links.items()}, names, number))
                if any(node.get("Type", "").rsplit("/", 1)[-1] in ("video", "media") for node in slide_links.values()):
                    body.append(f"video at original slide {number}")
            for note in slide_links.values():
                if note.get("Type") == DOC + "/notesSlide":
                    notes = [line for line in lines(archive.xml(target(part, note.get("Target", ""))))
                             if not re.fullmatch(r"\d+", line)]
                    if notes:
                        body.append("Notes: " + " ".join(notes))
            block = NEWLINE.join([f"Slide {number}", *body]).encode("utf-8")
            remaining -= len(block) + (2 if blocks else 0)
            if remaining < 0:
                raise ConversionLimit("PowerPoint text projection limit")
            blocks.append(block)
        # A blank line separates slides, so each slide becomes one cited passage.
        return b"\n\n".join(blocks)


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


def project_stream(source, bi_visuals=False):
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    with OfficeArchive(source) as archive:
        names = validate_archive(archive)
        shared = []
        if "xl/sharedStrings.xml" in names:
            shared = ["".join(node.text or "" for node in item.findall(f".//{NS}t"))
                      for item in archive.xml("xl/sharedStrings.xml").findall(NS + "si")]
        book = archive.xml("xl/workbook.xml")
        sheets = book.findall(f"{NS}sheets/{NS}sheet")
        if not 0 < len(sheets) <= 10:
            raise ValueError("worksheet count limit")
        links = {}
        for link in archive.xml("xl/_rels/workbook.xml.rels").findall(REL + "Relationship"):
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
        for number, sheet in enumerate(sheets, 1):
            title = sheet.attrib["name"]
            target = links[sheet.attrib[f"{{{DOC}}}id"]]
            if not title or title in seen or target in seen:
                raise ValueError("duplicate worksheet")
            seen.update((title, target))
            worksheet = archive.xml(target)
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
                    raise ConversionLimit("CSV projection limit")
            if bi_visuals:
                from convert_office import relationships, sheet_visuals
                for visual in sheet_visuals(archive, target, worksheet, relationships(archive, names, target), names, number):
                    writer.writerow([visual])
            writer.writerow([])
    data = output.getvalue().encode("utf-8", errors="strict")
    if len(data) > MIB:
        raise ConversionLimit("CSV projection limit")
    return data


if __name__ == "__main__":
    try:
        mode = sys.argv[1:]
        if "--file-stdin" in mode:
            mode.remove("--file-stdin")
            source = sys.stdin.buffer
            if os.fstat(source.fileno()).st_size > ARCHIVE_LIMIT:
                raise ConversionLimit("Office file size limit")
        else:
            data = sys.stdin.buffer.read(ARCHIVE_LIMIT + 1)
            if len(data) > ARCHIVE_LIMIT:
                raise ConversionLimit("Office file size limit")
            source = io.BytesIO(data)
        bi_visuals = "--bi-visuals" in mode
        if bi_visuals:
            mode.remove("--bi-visuals")
        sys.stdout.buffer.write(project_word(source) if mode == ["--word"] else
                                project_presentation(source, bi_visuals) if mode == ["--pptx"] else project_stream(source, bi_visuals))
    except ConversionLimit:
        sys.stderr.write("Office conversion limit exceeded.\n")
        sys.exit(2)
    except Exception:
        sys.stderr.write("Invalid or unsupported Office file.\n")
        sys.exit(1)
