"""Structure and media from Office Open XML without opening Office."""

import io
import posixpath
import re

from convert_media import Media, label, link
from html_media import markdown_table
from office_reader import DOC, NS, REL, ConversionLimit, OfficeArchive, cell_value, validate_archive

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
C = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
CX = "{http://schemas.microsoft.com/office/drawing/2014/chartex}"
XDR = "{http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing}"
VML = "{urn:schemas-microsoft-com:vml}"
R = "{" + DOC + "}"
SHEET = "xl/workbook.xml"
DECK = "ppt/presentation.xml"
WORD = "word/document.xml"


def relationships(archive, names, part):
    path = posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels")
    if path not in names:
        return {}
    return {item.attrib["Id"]: item.attrib for item in archive.xml(path).findall(REL + "Relationship")}


def target(part, relation, names):
    if relation.get("TargetMode", "Internal") != "Internal":
        return None
    address = relation.get("Target")
    if not address:
        return None
    path = posixpath.normpath(address[1:] if address.startswith("/") else posixpath.join(posixpath.dirname(part), address))
    return path if path in names and path.split("/")[0] == part.split("/")[0] else None


def text(node, namespace):
    return "".join(item.text or "" for item in node.iter(namespace + "t"))


def chart_description(archive, part, relation, names, location):
    description = f"chart on {location}"
    if not (path := target(part, relation, names)):
        return description
    try:
        root = archive.xml(path)
    except (ValueError, SyntaxError, OSError):
        # The relationship still identifies a chart and its source location.
        return description
    titles = [" ".join(item.text or "" for item in node.iter() if item.tag in (A + "t", C + "v", CX + "v"))
              for node in root.iter() if node.tag in (C + "title", CX + "title")]
    series = [" ".join(item.text or "" for item in node.iter() if item.tag in (A + "t", C + "v", CX + "v"))
              for node in root.iter() if node.tag in (C + "tx", CX + "tx")]
    metadata = list(dict.fromkeys(label(value[:300]) for value in [*titles, *series] if value.strip()))[:12]
    return description + (": " + "; ".join(metadata) if metadata else "")


def slide_visuals(archive, part, root, relations, names, number):
    location = f"slide {number}"
    result = []
    for node in root.iter():
        if node.tag in (C + "chart", CX + "chart"):
            result.append(chart_description(archive, part, relations.get(node.get(R + "id"), {}), names, location))
        elif node.tag in (P + "sp", P + "cxnSp") and not text(node, A).strip() and node.find(f".//{P}ph") is None:
            info = next(node.iter(P + "cNvPr"), None)
            name = visual_name(info, node.tag == P + "cxnSp")
            if node.tag == P + "cxnSp" and not name:
                continue
            result.append(f"shape on {location}" + (": " + label(name[:300]) if name else ""))
        elif node.tag == A + "graphicData" and not any(child.tag in (A + "tbl", C + "chart", CX + "chart") for child in node):
            result.append(f"drawing on {location}")
    return result


def visual_name(info, connector):
    if info is None:
        return ""
    description = info.get("descr", "").strip()
    name = info.get("name", "").strip()
    if connector and re.fullmatch(r"(?:straight |elbow |curved )?connector \d+", name, re.I):
        name = ""
    return description or name


def legacy_drawing_has_text(archive, part, drawing, relations, names):
    paths = [(drawing, VML + "textbox")]
    paths.extend((target(part, relation, names), NS + "comment") for relation in relations.values()
                 if relation.get("Type") == DOC + "/comments")
    for path, tag in paths:
        if not path:
            continue
        try:
            if any("".join(node.itertext()).strip() for node in archive.xml(path).iter(tag)):
                return True
        except (ValueError, SyntaxError, OSError):
            continue
    return False


def sheet_visuals(archive, part, root, relations, names, number):
    location = f"sheet {number}"
    result = []
    for item in root:
        if item.tag not in (NS + "drawing", NS + "legacyDrawing"):
            continue
        drawing = f"drawing on {location}"
        path = target(part, relations.get(item.get(R + "id"), {}), names)
        if item.tag == NS + "legacyDrawing":
            if legacy_drawing_has_text(archive, part, path, relations, names):
                result.append(drawing)
            continue
        result.append(drawing)
        if path is None:
            continue
        try:
            contents = archive.xml(path)
            links = relationships(archive, names, path)
        except (ValueError, SyntaxError, OSError):
            continue
        for node in contents.iter():
            if node.tag in (C + "chart", CX + "chart"):
                result.append(chart_description(archive, path, links.get(node.get(R + "id"), {}), names, location))
            elif node.tag in (XDR + "sp", XDR + "cxnSp", XDR + "pic"):
                info = next(node.iter(XDR + "cNvPr"), None)
                name = text(node, A).strip() or visual_name(info, node.tag == XDR + "cxnSp")
                if node.tag == XDR + "cxnSp" and not name:
                    continue
                kind = "image" if node.tag == XDR + "pic" else "shape"
                result.append(f"{kind} on {location}" + (": " + label(name[:300]) if name else ""))
    return result


def table(rows, row_limit=500):
    if not rows:
        return ""
    width = max(map(len, rows))
    if not width or width > 50 or len(rows) > row_limit:
        raise ConversionLimit("table size")
    grid = [row + [""] * (width - len(row)) for row in rows]
    return markdown_table(grid[0], grid[1:])


def read(kind, data):
    media = Media()
    with OfficeArchive(io.BytesIO(data)) as archive:
        names = validate_archive(archive, package=kind, rich=True)

        def picture(part, relation, caption):
            path = target(part, relation, names) if relation else None
            if path and archive.getinfo(path).file_size <= 8 * 1024 * 1024:
                return media.image(caption, archive.read(path))
            return media.unavailable(caption)

        if kind == "docx":
            body = archive.xml(WORD).find(W + "body")
            if body is None:
                raise ValueError("missing document body")
            relations = relationships(archive, names, WORD)

            def paragraph(node):
                parts = []
                for child in node:
                    if child.tag == W + "hyperlink":
                        relation = relations.get(child.get(R + "id"), {})
                        bookmark = child.get(W + "anchor")
                        address = relation.get("Target", "") or ("#" + bookmark if bookmark else "")
                        parts.append(link(text(child, W), address, relative=bool(bookmark)))
                    else:
                        parts.append(text(child, W))
                        for blip in child.iter(A + "blip"):
                            parts.append(picture(WORD, relations.get(blip.get(R + "embed")), "Image"))
                return "".join(parts).strip()

            segments = []
            for node in body:
                if node.tag == W + "p":
                    markdown = paragraph(node)
                elif node.tag == W + "tbl":
                    markdown = table([[" ".join(paragraph(p) for p in cell.iter(W + "p"))
                                       for cell in row.findall(W + "tc")] for row in node.findall(W + "tr")])
                else:
                    continue
                if markdown:
                    segment = {"locator": f"paragraph:{len(segments) + 1}", "text": markdown}
                    bookmark = next(node.iter(W + "bookmarkStart"), None)
                    if bookmark is not None and bookmark.get(W + "name"):
                        segment["anchor"] = bookmark.get(W + "name")
                    segments.append(segment)
            return segments, media.images

        if kind == "pptx":
            relations = relationships(archive, names, DECK)
            order = archive.xml(DECK).findall(f"{P}sldIdLst/{P}sldId")
            if not order or len(order) > 2000:
                raise ConversionLimit("slide count")
            segments = []
            for number, item in enumerate(order, 1):
                part = target(DECK, relations[item.attrib[R + "id"]], names)
                root = archive.xml(part)
                relations_on_slide = relationships(archive, names, part)

                def paragraph(node):
                    runs = []
                    for run in node:
                        value = text(run, A)
                        hyperlink = next(run.iter(A + "hlinkClick"), None)
                        relation = relations_on_slide.get(hyperlink.get(R + "id"), {}) if hyperlink is not None else {}
                        runs.append(link(value, relation["Target"]) if relation.get("TargetMode") == "External" else value)
                    return "".join(runs).strip()

                body = []
                table_paragraphs = {p for tbl in root.iter(A + "tbl") for p in tbl.iter(A + "p")}
                for node in root.iter():
                    if node.tag == A + "p" and node not in table_paragraphs:
                        if markdown := paragraph(node):
                            body.append(markdown)
                    elif node.tag == A + "tbl":
                        body.append(table([[" ".join(paragraph(p) for p in cell.iter(A + "p"))
                                            for cell in row.findall(A + "tc")] for row in node.findall(A + "tr")]))
                    elif node.tag == P + "pic":
                        info = next(node.iter(P + "cNvPr"), None)
                        caption = (info.get("descr") or info.get("name") or "Image") if info is not None else "Image"
                        blips = list(node.iter(A + "blip"))
                        for blip in blips:
                            body.append(picture(part, relations_on_slide.get(blip.get(R + "embed")), caption))
                        if not blips:
                            body.append(media.unavailable(caption))
                videos = set()
                for relation in relations_on_slide.values():
                    rel_kind = relation["Type"].rsplit("/", 1)[-1]
                    if rel_kind in ("video", "media"):
                        reference = (link("Video", relation["Target"]) if relation.get("TargetMode") == "External"
                                     else f"video at original slide {number}")
                        videos.add(reference)
                    if rel_kind == "notesSlide" and (note := target(part, relation, names)):
                        notes = [text(p, A) for p in archive.xml(note).iter(A + "p") if text(p, A).strip() and not text(p, A).isdigit()]
                        if notes:
                            body.append("Notes: " + " ".join(notes))
                body.extend(sorted(videos))
                visuals = slide_visuals(archive, part, root, relations_on_slide, names, number)
                body.extend(visuals)
                segments.append({"locator": f"slide:{number}", "text": "\n\n".join([f"Slide {number}", *body]),
                                 **({"visuals": visuals} if visuals else {}), **({"unit": "blank"} if not body else {})})
            return segments, media.images

        shared = []
        if "xl/sharedStrings.xml" in names:
            shared = [text(item, NS) for item in archive.xml("xl/sharedStrings.xml").findall(NS + "si")]
        sheets = archive.xml(SHEET).findall(f"{NS}sheets/{NS}sheet")
        if not 0 < len(sheets) <= 10:
            raise ConversionLimit("worksheet count")
        relations = relationships(archive, names, SHEET)
        segments = []
        for number, sheet in enumerate(sheets, 1):
            part = target(SHEET, relations[sheet.attrib[R + "id"]], names)
            root = archive.xml(part)
            sheet_links = relationships(archive, names, part)
            links = {node.get("ref"): sheet_links.get(node.get(R + "id"), {}).get("Target")
                     for node in root.findall(f"{NS}hyperlinks/{NS}hyperlink")}
            rows = []
            for row in root.findall(f"{NS}sheetData/{NS}row"):
                values = []
                for cell in row.findall(NS + "c"):
                    coordinate = cell.attrib["r"]
                    match = re.fullmatch(r"([A-Z]{1,2})([1-9][0-9]*)", coordinate)
                    if match is None:
                        raise ValueError("invalid worksheet cell")
                    column = 0
                    for character in match[1]:
                        column = column * 26 + ord(character) - ord("A") + 1
                    if not len(values) < column <= 50:
                        raise ConversionLimit("worksheet column")
                    values.extend([""] * (column - len(values) - 1))
                    value = cell_value(cell, shared)
                    values.append(link(value or coordinate, links[coordinate]) if links.get(coordinate) else value)
                if values:
                    rows.append(values)
            title = sheet.attrib["name"]
            visuals = sheet_visuals(archive, part, root, sheet_links, names, number)
            body = [value for value in [table(rows, row_limit=1000), *visuals] if value]
            segments.append({"locator": f"sheet:{number}", "title": title, **({"unit": "blank"} if not body else {}),
                             **({"visuals": visuals} if visuals else {}), "text": "\n\n".join([f"Sheet: {title}", *body])})
        return segments, media.images
