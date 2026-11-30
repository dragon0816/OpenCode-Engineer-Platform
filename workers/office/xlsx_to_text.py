"""Project Office attachments to bounded text without opening Office."""

import csv
import io
import math
import posixpath
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MIB = 1024 * 1024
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


def validate_archive(archive, word=False):
    entries = archive.infolist()
    if len(entries) > 512 or sum(entry.file_size for entry in entries) > 100 * MIB:
        raise ValueError("archive expansion limit")
    names = {entry.filename for entry in entries}
    if len(names) != len(entries):
        raise ValueError("duplicate ZIP entry")
    for entry in entries:
        name = entry.filename
        if (entry.flag_bits & 1 or re.search(r"[\\:%?#\x00-\x1f]", name)
                or set(name.rstrip("/").split("/")) & {"", ".", ".."}
                or re.search(r"(^|/)(externalLinks|embeddings|activeX|vbaProject[^/]*)(/|$)", name, re.I)):
            raise ValueError("unsupported ZIP entry")
        if name.endswith(".rels"):
            for link in read_xml(archive, name):
                if (link.get("TargetMode", "Internal") != "Internal" and
                        not (word and link.get("Type") == DOC + "/hyperlink")):
                    raise ValueError("external relationships are unsupported")
    manifest = read_xml(archive, "[Content_Types].xml")
    main = "/word/document.xml" if word else "/xl/workbook.xml"
    kind = "wordprocessingml.document" if word else "spreadsheetml.sheet"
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
        sys.stdout.buffer.write(project_word(source) if sys.argv[1:] == ["--word"] else project(source))
    except Exception:
        sys.stderr.write("Unsupported Office file or conversion limit exceeded.\n")
        sys.exit(1)
