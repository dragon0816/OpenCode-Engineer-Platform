"""Word template projection adapted from AEP src/capabilities/ncc_plan/document.py.

Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
"""

import copy
import io
import re
import xml.etree.ElementTree as xml
from pathlib import PurePosixPath
from zipfile import ZIP_DEFLATED, ZipFile


NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "pr": "http://schemas.openxmlformats.org/package/2006/relationships",
    "ct": "http://schemas.openxmlformats.org/package/2006/content-types",
}
for prefix, uri in NS.items():
    xml.register_namespace(prefix, uri)


def tag(name):
    prefix, local = name.split(":")
    return f"{{{NS[prefix]}}}{local}"


def add(node, element_name, **attributes):
    return xml.SubElement(node, tag(element_name), attributes)


def text(paragraph):
    return "".join(node.text or "" for node in paragraph.iter(tag("w:t"))).strip()


def set_text(paragraph, value):
    runs = paragraph.findall("w:r", NS)
    run = runs[0] if runs else add(paragraph, "w:r")
    for child in list(run):
        if child.tag != tag("w:rPr"):
            run.remove(child)
    for extra in runs[1:]:
        paragraph.remove(extra)
    for index, part in enumerate(str(value).split("\t")):
        if index:
            add(run, "w:tab")
        node = add(run, "w:t", **{"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
        node.text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", part)


def replace_prefixed(body, prefix, value, warnings):
    match = next((p for p in body.findall("w:p", NS) if text(p).startswith(prefix)), None)
    if match is None:
        warnings.append(f"Template section missing: {prefix}")
    else:
        set_text(match, value)


def replace_numbered_block(body, prefix, lines, warnings):
    paragraphs = body.findall("w:p", NS)
    anchor = next((index for index, node in enumerate(paragraphs) if text(node).startswith(prefix)), None)
    if anchor is None:
        warnings.append("Template numbered section missing")
        return
    victims = []
    for node in paragraphs[anchor + 1:]:
        value = text(node)
        if not value:
            continue
        if not re.match(r"^（.{1,2}）", value):
            break
        victims.append(node)
    if not victims:
        warnings.append("Template numbered items missing")
        return
    slot = list(body).index(paragraphs[anchor]) + 1
    for offset, value in enumerate(lines):
        node = copy.deepcopy(victims[0])
        set_text(node, value)
        body.insert(slot + offset, node)
    for node in victims:
        body.remove(node)


def width(table):
    return max((len(row.findall("w:tc", NS)) for row in table.findall("w:tr", NS)), default=0)


def fill_table(table, records):
    rows = table.findall("w:tr", NS)
    models = rows[1:] or rows
    for row in rows[1:]:
        table.remove(row)
    for index, values in enumerate(records):
        row = copy.deepcopy(models[min(index, len(models) - 1)])
        cells = row.findall("w:tc", NS)
        for value, cell in zip(values, cells):
            paragraphs = cell.findall("w:p", NS)
            set_text(paragraphs[0] if paragraphs else add(cell, "w:p"), value)
            for node in paragraphs[1:]:
                cell.remove(node)
        table.append(row)


def prepare_photo_blocks(body, captions, warnings):
    blocks = [table for table in body.findall("w:tbl", NS) if width(table) == 1]
    for block in blocks:
        for element in block.iter():
            for child in list(element):
                if child.tag in (tag("w:drawing"), tag("w:pict")):
                    element.remove(child)
    if not captions:
        return
    if not blocks:
        warnings.append("Template photo blocks missing")
        return
    while len(blocks) < len(captions):
        clone = copy.deepcopy(blocks[0])
        body.insert(list(body).index(blocks[-1]) + 1, clone)
        blocks.append(clone)
    for block in blocks[len(captions):]:
        body.remove(block)
    for table, caption in zip(blocks, captions):
        last = table.findall("w:tr", NS)[-1].find("w:tc", NS)
        paragraph = last.find("w:p", NS)
        set_text(paragraph if paragraph is not None else add(last, "w:p"), caption)


def root_xml(data):
    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
        raise ValueError("Unsupported document markup")
    parser = xml.iterparse(io.BytesIO(data), ("start-ns", "start"))
    namespaces = {}
    for event, value in parser:
        if event == "start-ns":
            prefix, uri = value
            if prefix and prefix not in NS and not re.fullmatch(r"ns\d+", prefix):
                namespaces[prefix] = uri
                xml.register_namespace(prefix, uri)
    return parser.root, namespaces


def serialize(root, namespaces):
    attributes = {}
    for node in root.iter():
        for key in node.attrib:
            if key.endswith("}Ignorable"):
                attributes.update({prefix: namespaces[prefix] for prefix in node.get(key).split() if prefix in namespaces})
    body = xml.tostring(root, encoding="utf-8", xml_declaration=True)
    pending = {prefix: uri for prefix, uri in attributes.items() if f'xmlns:{prefix}="'.encode() not in body}
    if not pending:
        return body
    for prefix, uri in pending.items():
        root.set("xmlns:" + prefix, uri)
    return xml.tostring(root, encoding="utf-8", xml_declaration=True)


def image_paragraph(relation, name, drawing_id, width, height):
    paragraph = xml.Element(tag("w:p"))
    drawing = add(add(paragraph, "w:r"), "w:drawing")
    inline = add(drawing, "wp:inline")
    add(inline, "wp:extent", cx=str(width), cy=str(height))
    add(inline, "wp:docPr", id=str(drawing_id), name=name)
    graphic = add(add(inline, "a:graphic"), "a:graphicData", uri=NS["pic"])
    picture = add(graphic, "pic:pic")
    props = add(picture, "pic:nvPicPr")
    add(props, "pic:cNvPr", id="0", name=name)
    add(props, "pic:cNvPicPr")
    fill = add(picture, "pic:blipFill")
    add(fill, "a:blip", **{tag("r:embed"): relation})
    add(add(fill, "a:stretch"), "a:fillRect")
    shape = add(picture, "pic:spPr")
    transform = add(shape, "a:xfrm")
    add(transform, "a:off", x="0", y="0")
    add(transform, "a:ext", cx=str(width), cy=str(height))
    add(add(shape, "a:prstGeom", prst="rect"), "a:avLst")
    return paragraph


def render(root, plan, photos, output):
    doc_path = "word/document.xml"
    rel_path = "word/_rels/document.xml.rels"
    ct_path = "[Content_Types].xml"
    warnings = []
    with ZipFile(root / "template.docx") as source:
        entries = source.infolist()
        names = {entry.filename for entry in entries}
        if (len(entries) > 512 or len(entries) != len(names) or sum(entry.file_size for entry in entries) > 60 * 1024 * 1024 or
                any(name.startswith("/") or "\\" in name or ".." in PurePosixPath(name).parts for name in names)):
            raise ValueError("Invalid DOCX package")
        document, namespaces = root_xml(source.read(doc_path))
        body = document.find("w:body", NS)
        if body is None:
            raise ValueError("Invalid DOCX document")
        prefixes = {
            "標的區域所在機關": "authority_line", "標的區域": "title_line", "履約廠商": "contractor_line",
            "（一）數位無線電視為民眾提供": "channel_sentence", "1、數位無線電視服務提供起始年度": "start_year_line",
            "2、服務區域": "area_line", "（一）標的區域仍有機關": "confirm_line",
        }
        # Distinguish the title from the adjacent authority paragraph.
        title = next((p for p in body.findall("w:p", NS)
                      if text(p).startswith("標的區域") and not text(p).startswith("標的區域所在機關")), None)
        if title is not None:
            set_text(title, plan["title_line"])
        for prefix, field in prefixes.items():
            if field != "title_line" and plan[field]:
                replace_prefixed(body, prefix, plan[field], warnings)
        wide = [table for table in body.findall("w:tbl", NS) if width(table) >= 3]
        if len(wide) < 2:
            raise ValueError("Template requires system and service tables")
        fill_table(wide[0], plan["system_rows"])
        fill_table(wide[-1], plan["service_rows"])
        if plan["plan_lines"]:
            replace_numbered_block(body, "（一）標的區域仍有機關", plan["plan_lines"], warnings)
        if plan["fault_intro"]:
            intro = next((p for p in body.findall("w:p", NS) if text(p).startswith(("（一）5W", "（一）25W"))), None)
            if intro is not None:
                set_text(intro, plan["fault_intro"])
        prepare_photo_blocks(body, plan["fault_captions"], warnings)
        parts = {}
        if photos:
            rels = root_xml(source.read(rel_path))[0] if rel_path in names else xml.Element(tag("pr:Relationships"))
            types, _unused = root_xml(source.read(ct_path))
            add_photos(root, names, photos, body, rels, types, parts)
            parts[rel_path] = serialize(rels, {})
            parts[ct_path] = serialize(types, {})
        parts[doc_path] = serialize(document, namespaces)
        with ZipFile(output, "w", ZIP_DEFLATED) as target:
            for entry in entries:
                if entry.filename not in parts:
                    target.writestr(entry, source.read(entry))
            for name, data in parts.items():
                target.writestr(name, data)
    return warnings


def add_photos(root, names, photos, body, rels, types, parts):
    occupied = {item.get("Id") for item in rels}
    media_types = {item.get("Extension", "").lower() for item in types}
    last_id = max((int(node.get("id", "0")) for node in body.iter(tag("wp:docPr")) if node.get("id", "0").isdigit()), default=0)
    insert_at = len(body) - int(len(body) > 0 and body[-1].tag == tag("w:sectPr"))
    heading = xml.Element(tag("w:p"))
    set_text(heading, "站台照片")
    body.insert(insert_at, heading)
    insert_at += 1
    for index, photo in enumerate(photos, 1):
        data = (root / photo["file"]).read_bytes()
        extension = PurePosixPath(photo["file"]).suffix[1:]
        if extension == "png":
            if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) < 24:
                raise ValueError("Invalid station photo")
            width, height = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
            if not width or not height:
                raise ValueError("Invalid station photo size")
        else:
            if not data.startswith(b"\xff\xd8\xff"):
                raise ValueError("Invalid station photo")
            width, height = 4, 3
        relative = f"media/oep-ncc-photo-{index}.{extension}"
        relation = f"rIdOepNcc{index}"
        if "word/" + relative in names or relation in occupied:
            raise ValueError("Template already contains a plan photo")
        add(rels, "pr:Relationship", Id=relation, Target=relative, Type=NS["r"] + "/image")
        if extension not in media_types:
            add(types, "ct:Default", Extension=extension, ContentType="image/png" if extension == "png" else "image/jpeg")
            media_types.add(extension)
        parts["word/" + relative] = data
        caption = xml.Element(tag("w:p"))
        set_text(caption, photo["name"])
        body.insert(insert_at, caption)
        scale = min(4_572_000 / width, 3_429_000 / height)
        body.insert(insert_at + 1, image_paragraph(relation, photo["name"], last_id + index, int(scale * width), int(scale * height)))
        insert_at += 2
