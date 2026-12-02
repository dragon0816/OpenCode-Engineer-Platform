"""Lay out PowerPoint slides for the built-in slide view when PowerPoint itself is not installed.

Reads a .pptx from a file path and writes layout.json plus the slide pictures (PNG, JPEG, GIF, BMP) into an output
folder. The layout is an approximation: positioned text boxes, pictures, simple shapes, connectors and tables with
the theme colours and the master text styles. Charts, SmartArt and embedded objects become labelled placeholders.
Nothing in the package is executed and external relationships are refused by the shared archive checks.
"""

import colorsys
import json
import os
import posixpath
import re
import sys
from xml.etree import ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from xlsx_to_text import MIB, REL, DOC, ConversionLimit, OfficeArchive, validate_archive  # noqa: E402

A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
TABLE = "http://schemas.openxmlformats.org/drawingml/2006/table"
CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart"
SLIDE_LIMIT = 2000
ITEM_LIMIT = 400
TEXT_LIMIT = 4 * MIB
MEDIA_FILE_LIMIT = 20 * MIB
MEDIA_TOTAL_LIMIT = 80 * MIB
MEDIA_COUNT_LIMIT = 500
SIGNATURES = (
    (b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpg"), (b"GIF87a", "gif"), (b"GIF89a", "gif"), (b"BM", "bmp"),
)
MASTER_TYPES = {"ctrTitle": "title", "subTitle": "body", "obj": "body", "tbl": "body", "chart": "body",
                "dgm": "body", "media": "body", "clipArt": "body", "pic": "body"}
PRESET_COLOURS = {"black": "000000", "white": "FFFFFF", "red": "FF0000", "green": "008000", "blue": "0000FF",
                  "yellow": "FFFF00", "gray": "808080", "grey": "808080", "orange": "FFA500", "darkBlue": "00008B"}
SYSTEM_COLOURS = {"windowText": "000000", "window": "FFFFFF"}


def target(base, value):
    """A relationship target relative to its part; it must stay inside ppt/."""
    name = posixpath.normpath(value[1:] if value.startswith("/") else posixpath.join(posixpath.dirname(base), value))
    if not re.fullmatch(r"ppt/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*", name) or ".." in name.split("/"):
        raise ValueError("invalid part target")
    return name


class Deck:
    def __init__(self, archive, names, output):
        self.archive = archive
        self.names = names
        self.output = output
        self.parts = {}
        self.media = {}
        self.media_files = []
        self.media_left = MEDIA_TOTAL_LIMIT

    def xml(self, name):
        if name not in self.parts:
            if name not in self.names:
                raise ValueError("missing part")
            self.parts[name] = self.archive.xml(name)
        return self.parts[name]

    def links(self, part):
        rels = posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels")
        if rels not in self.names:
            return {}
        return {link.get("Id"): link for link in self.xml(rels).findall(REL + "Relationship")
                if link.get("TargetMode", "Internal") == "Internal"}

    def related(self, part, kind):
        for link in self.links(part).values():
            if link.get("Type") == DOC + "/" + kind:
                return target(part, link.get("Target", ""))
        return None

    def picture(self, part, rid):
        """The index of a slide picture in the output, or None for formats a browser cannot show (EMF, WMF, TIFF)."""
        link = self.links(part).get(rid)
        if link is None:
            return None
        name = target(part, link.get("Target", ""))
        if name in self.media:
            return self.media[name]
        self.media[name] = None
        if name not in self.names or len(self.media_files) >= MEDIA_COUNT_LIMIT:
            return None
        entry = self.archive.getinfo(name)
        if entry.file_size > min(MEDIA_FILE_LIMIT, self.media_left):
            return None
        with self.archive.open(entry) as stream:
            data = stream.read(entry.file_size + 1)
        if len(data) != entry.file_size:
            raise ValueError("invalid ZIP entry")
        extension = next((kind for signature, kind in SIGNATURES if data.startswith(signature)), None)
        if extension is None:
            return None
        self.media_left -= len(data)
        file = f"media-{len(self.media_files)}.{extension}"
        with open(os.path.join(self.output, file), "xb") as handle:
            handle.write(data)
        self.media_files.append(file)
        self.media[name] = len(self.media_files) - 1
        return self.media[name]


def number(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def hex_colour(value):
    return value.upper() if isinstance(value, str) and re.fullmatch(r"[0-9A-Fa-f]{6}", value) else None


def adjust(colour, node):
    red, green, blue = (int(colour[index:index + 2], 16) / 255 for index in (0, 2, 4))
    alpha = None
    for change in node:
        name, value = change.tag.replace(A, ""), number(change.get("val"), 100000) / 100000
        if name in {"lumMod", "lumOff"}:
            hue, light, saturation = colorsys.rgb_to_hls(red, green, blue)
            light = light * value if name == "lumMod" else light + value
            red, green, blue = colorsys.hls_to_rgb(hue, max(0, min(1, light)), saturation)
        elif name == "tint":
            red, green, blue = (channel + (1 - channel) * (1 - value) for channel in (red, green, blue))
        elif name == "shade":
            red, green, blue = (channel * value for channel in (red, green, blue))
        elif name == "alpha":
            alpha = value
    result = "".join(f"{round(max(0, min(1, channel)) * 255):02X}" for channel in (red, green, blue))
    return result if alpha is None or alpha >= 0.99 else result + f"{round(max(0, alpha) * 255):02X}"


class Theme:
    def __init__(self, theme, master):
        self.scheme = {}
        self.fonts = {}
        if theme is not None:
            scheme = theme.find(f"{A}themeElements/{A}clrScheme")
            for item in scheme if scheme is not None else []:
                name = item.tag.replace(A, "")
                srgb, system = item.find(A + "srgbClr"), item.find(A + "sysClr")
                value = hex_colour(srgb.get("val")) if srgb is not None else hex_colour(system.get("lastClr")) if system is not None else None
                if value:
                    self.scheme[name] = value
            for kind, key in (("majorFont", "mj"), ("minorFont", "mn")):
                latin = theme.find(f"{A}themeElements/{A}fontScheme/{A}{kind}/{A}latin")
                if latin is not None:
                    self.fonts[key] = latin.get("typeface", "")
        mapping = master.find(P + "clrMap") if master is not None else None
        self.map = dict(mapping.attrib) if mapping is not None else {}

    def colour(self, holder, placeholder=None):
        """The colour of the first colour element inside holder (a fill or a colour reference), as RRGGBB[AA]."""
        if holder is None:
            return None
        for node in holder:
            name = node.tag.replace(A, "")
            value = None
            if name == "srgbClr":
                value = hex_colour(node.get("val"))
            elif name == "sysClr":
                value = hex_colour(node.get("lastClr")) or SYSTEM_COLOURS.get(node.get("val"))
            elif name == "prstClr":
                value = PRESET_COLOURS.get(node.get("val"))
            elif name == "scrgbClr":
                value = "".join(f"{round(max(0, min(100000, number(node.get(part)))) / 100000 * 255):02X}" for part in "rgb")
            elif name == "schemeClr":
                key = node.get("val")
                if key == "phClr":
                    return placeholder
                key = self.map.get(key, key) if key in {"bg1", "tx1", "bg2", "tx2"} else key
                value = self.scheme.get(key)
            if value:
                return adjust(value, node)
        return None

    def font(self, typeface):
        if not typeface:
            return None
        if typeface.startswith("+mj"):
            typeface = self.fonts.get("mj", "")
        elif typeface.startswith("+mn"):
            typeface = self.fonts.get("mn", "")
        typeface = re.sub(r"[^\w \-]", "", typeface)[:64].strip()
        return typeface or None


def fill(theme, properties, style=None):
    """Returns (colour, picture holder): None means unspecified, '' means no fill."""
    if properties is not None:
        if properties.find(A + "noFill") is not None:
            return "", None
        solid = properties.find(A + "solidFill")
        if solid is not None:
            return theme.colour(solid) or "", None
        gradient = properties.find(f"{A}gradFill/{A}gsLst")
        if gradient is not None and len(gradient):
            return theme.colour(gradient[0]) or "", None
        picture = properties.find(A + "blipFill")
        if picture is not None:
            return "", picture
    if style is not None:
        reference = style.find(A + "fillRef")
        if reference is not None and number(reference.get("idx")) > 0:
            return theme.colour(reference) or "", None
    return None, None


def outline(theme, properties, style=None):
    line = properties.find(A + "ln") if properties is not None else None
    width = number(line.get("w"), 12700) if line is not None else 12700
    if line is not None:
        if line.find(A + "noFill") is not None:
            return None, 0
        solid = line.find(A + "solidFill")
        if solid is not None:
            return theme.colour(solid), width
    if style is not None:
        reference = style.find(A + "lnRef")
        if reference is not None and number(reference.get("idx")) > 0:
            return theme.colour(reference), width
    return None, 0


class Transform:
    """Maps child coordinates of nested groups to slide coordinates."""

    def __init__(self, scale_x=1.0, scale_y=1.0, offset_x=0.0, offset_y=0.0):
        self.scale_x, self.scale_y, self.offset_x, self.offset_y = scale_x, scale_y, offset_x, offset_y

    def box(self, x, y, width, height):
        return (self.offset_x + x * self.scale_x, self.offset_y + y * self.scale_y,
                width * self.scale_x, height * self.scale_y)

    def group(self, xfrm):
        offset, extent = xfrm.find(A + "off"), xfrm.find(A + "ext")
        child_offset, child_extent = xfrm.find(A + "chOff"), xfrm.find(A + "chExt")
        if None in (offset, extent, child_offset, child_extent):
            return self
        x, y, width, height = self.box(number(offset.get("x")), number(offset.get("y")),
                                       number(extent.get("cx")), number(extent.get("cy")))
        child_width, child_height = number(child_extent.get("cx")), number(child_extent.get("cy"))
        scale_x = width / child_width if child_width else 1
        scale_y = height / child_height if child_height else 1
        return Transform(scale_x, scale_y, x - number(child_offset.get("x")) * scale_x,
                         y - number(child_offset.get("y")) * scale_y)


def geometry(xfrm):
    if xfrm is None:
        return None
    offset, extent = xfrm.find(A + "off"), xfrm.find(A + "ext")
    if offset is None or extent is None:
        return None
    return number(offset.get("x")), number(offset.get("y")), number(extent.get("cx")), number(extent.get("cy"))


def placeholder_of(shape):
    for path in (f"{P}nvSpPr/{P}nvPr/{P}ph", f"{P}nvPicPr/{P}nvPr/{P}ph", f"{P}nvGraphicFramePr/{P}nvPr/{P}ph"):
        node = shape.find(path)
        if node is not None:
            return node.get("type", "obj"), node.get("idx")
    return None


def find_placeholder(tree, kind, index, master=False):
    if tree is None:
        return None
    wanted = MASTER_TYPES.get(kind, kind) if master else kind
    by_type = None
    for shape in tree.iter(P + "sp"):
        found = placeholder_of(shape)
        if found is None:
            continue
        other_kind, other_index = found
        if not master and index is not None and other_index == index:
            return shape
        compare = MASTER_TYPES.get(other_kind, other_kind) if master else other_kind
        if by_type is None and compare == wanted:
            by_type = shape
    return by_type


class TextStyle:
    """Resolves paragraph and run properties along the PowerPoint inheritance chain."""

    def __init__(self, theme, lists, fallback_colour):
        self.theme = theme
        self.lists = [item for item in lists if item is not None]
        self.fallback_colour = fallback_colour

    def level(self, level):
        tag = f"{A}lvl{level + 1}pPr"
        return [item.find(tag) for item in self.lists if item.find(tag) is not None]

    def paragraph(self, own, level, attribute):
        for properties in ([own] if own is not None else []) + self.level(level):
            if properties.get(attribute) is not None:
                return properties.get(attribute)
        return None

    def bullet(self, own, level):
        for properties in ([own] if own is not None else []) + self.level(level):
            if properties.find(A + "buNone") is not None:
                return None
            character = properties.find(A + "buChar")
            if character is not None:
                return character.get("char", "•")[:2]
            if properties.find(A + "buAutoNum") is not None:
                return "#"
        return None

    def run(self, own, paragraph, level, scale):
        chain = [node for node in (own, paragraph.find(A + "defRPr") if paragraph is not None else None) if node is not None]
        chain += [properties.find(A + "defRPr") for properties in self.level(level) if properties.find(A + "defRPr") is not None]

        def first(attribute):
            return next((node.get(attribute) for node in chain if node.get(attribute) is not None), None)

        colour = next((self.theme.colour(node.find(A + "solidFill")) for node in chain if node.find(A + "solidFill") is not None), None)
        typeface = next((node.find(A + "latin").get("typeface") for node in chain if node.find(A + "latin") is not None), None)
        size = number(first("sz"), 1800) * scale
        result = {"size": round(size)}
        if first("b") in {"1", "true"}:
            result["b"] = 1
        if first("i") in {"1", "true"}:
            result["i"] = 1
        if first("u") not in {None, "none"}:
            result["u"] = 1
        if colour or self.fallback_colour:
            result["color"] = colour or self.fallback_colour
        font = self.theme.font(typeface)
        if font:
            result["font"] = font
        return result


class Slides:
    def __init__(self, deck, presentation):
        self.deck = deck
        size = presentation.find(P + "sldSz")
        self.width = number(size.get("cx"), 9144000) if size is not None else 9144000
        self.height = number(size.get("cy"), 6858000) if size is not None else 6858000
        if not 0 < self.width <= 51206400 or not 0 < self.height <= 51206400:
            raise ValueError("invalid slide size")
        self.default_text = presentation.find(P + "defaultTextStyle")
        self.text_left = TEXT_LIMIT

    def slide(self, part):
        deck = self.deck
        slide = deck.xml(part)
        if slide.tag != P + "sld":
            raise ValueError("invalid slide")
        layout_part = deck.related(part, "slideLayout")
        layout = deck.xml(layout_part) if layout_part else None
        master_part = deck.related(layout_part, "slideMaster") if layout_part else None
        master = deck.xml(master_part) if master_part else None
        theme_part = deck.related(master_part, "theme") if master_part else None
        theme = Theme(deck.xml(theme_part) if theme_part else None, master)
        context = {"part": part, "slide": slide, "layout": layout, "master": master, "theme": theme,
                   "layout_part": layout_part, "master_part": master_part, "items": []}
        result = {}
        if slide.get("show") == "0":
            result["hidden"] = 1
        background = self.background(context)
        result.update(background)
        show_master = slide.get("showMasterSp") != "0"
        if show_master and master is not None and (layout is None or layout.get("showMasterSp") != "0"):
            self.tree(context, master.find(f"{P}cSld/{P}spTree"), master_part, Transform(), template=True)
        if show_master and layout is not None:
            self.tree(context, layout.find(f"{P}cSld/{P}spTree"), layout_part, Transform(), template=True)
        self.tree(context, slide.find(f"{P}cSld/{P}spTree"), part, Transform())
        result["items"] = context["items"]
        return result

    def background(self, context):
        theme = context["theme"]
        for tree, part in ((context["slide"], context["part"]), (context["layout"], context["layout_part"]),
                           (context["master"], context["master_part"])):
            if tree is None:
                continue
            node = tree.find(f"{P}cSld/{P}bg")
            if node is None:
                continue
            properties = node.find(P + "bgPr")
            if properties is not None:
                colour, picture = fill(theme, properties)
                if picture is not None:
                    blip = picture.find(A + "blip")
                    media = self.deck.picture(part, blip.get(R + "embed")) if blip is not None else None
                    return {"backgroundImage": media} if media is not None else {}
                return {"background": colour} if colour else {}
            reference = node.find(P + "bgRef")
            if reference is not None:
                colour = theme.colour(reference)
                return {"background": colour} if colour else {}
        return {}

    def add(self, context, item):
        if len(context["items"]) >= ITEM_LIMIT:
            return
        context["items"].append(item)

    def tree(self, context, tree, part, transform, template=False):
        if tree is None:
            return
        for shape in tree:
            name = shape.tag.replace(P, "")
            if name == "grpSp":
                xfrm = shape.find(f"{P}grpSpPr/{A}xfrm")
                self.tree(context, shape, part, transform.group(xfrm) if xfrm is not None else transform, template)
            elif name in {"sp", "cxnSp"}:
                if template and placeholder_of(shape) is not None:
                    continue
                self.shape(context, shape, part, transform, name == "cxnSp")
            elif name == "pic":
                if template and placeholder_of(shape) is not None:
                    continue
                self.pic(context, shape, part, transform)
            elif name == "graphicFrame":
                self.frame(context, shape, part, transform)
            elif name == "AlternateContent" or shape.tag.endswith("}AlternateContent"):
                fallback = next((child for child in shape if child.tag.endswith("}Fallback")), None)
                if fallback is not None:
                    self.tree(context, fallback, part, transform, template)

    def inherited(self, context, shape):
        found = placeholder_of(shape)
        if found is None:
            return None, None, None
        kind, index = found
        layout_shape = find_placeholder(context["layout"], kind, index)
        master_shape = find_placeholder(context["master"], kind, index, master=True)
        return kind, layout_shape, master_shape

    def position(self, shape, properties_path, inherited, transform):
        for candidate in [shape, *inherited]:
            if candidate is None:
                continue
            box = geometry(candidate.find(properties_path + f"/{A}xfrm"))
            if box is not None:
                xfrm = candidate.find(properties_path + f"/{A}xfrm")
                x, y, width, height = transform.box(*box)
                result = {"x": round(x), "y": round(y), "w": round(width), "h": round(height)}
                rotation = number(xfrm.get("rot")) / 60000
                if rotation:
                    result["rot"] = round(rotation, 2)
                if xfrm.get("flipH") in {"1", "true"}:
                    result["flipH"] = 1
                if xfrm.get("flipV") in {"1", "true"}:
                    result["flipV"] = 1
                return result
        return None

    def shape(self, context, shape, part, transform, connector):
        theme = context["theme"]
        kind, layout_shape, master_shape = self.inherited(context, shape)
        box = self.position(shape, P + "spPr", [layout_shape, master_shape], transform)
        if box is None:
            if shape.find(P + "txBody") is None:
                return
            # A text shape without any position in the slide, layout or master: show its text in the content area.
            box = {"x": self.width // 20, "y": self.height // 20, "w": self.width * 9 // 10, "h": self.height * 9 // 10}
        properties = shape.find(P + "spPr")
        style = shape.find(P + "style")
        colour, picture = fill(theme, properties, style)
        if colour is None:
            for other in (layout_shape, master_shape):
                if other is not None:
                    colour, picture = fill(theme, other.find(P + "spPr"), other.find(P + "style"))
                    if colour is not None:
                        break
        line, line_width = outline(theme, properties, style)
        preset = properties.find(A + "prstGeom") if properties is not None else None
        item = {"t": "line" if connector or (preset is not None and preset.get("prst") in {"line", "straightConnector1"}) else "box", **box}
        if item["t"] == "box" and preset is not None and preset.get("prst") in {"ellipse", "roundRect", "triangle", "rect"}:
            item["geom"] = preset.get("prst")
        if colour:
            item["fill"] = colour
        if line:
            item["line"] = line
            item["lineWidth"] = line_width
        if picture is not None:
            blip = picture.find(A + "blip")
            media = self.deck.picture(part, blip.get(R + "embed")) if blip is not None else None
            if media is not None:
                item["image"] = media
        if item["t"] == "box":
            body = shape.find(P + "txBody")
            if body is not None:
                font_colour = None
                if style is not None and style.find(A + "fontRef") is not None:
                    font_colour = theme.colour(style.find(A + "fontRef"))
                master_styles = context["master"].find(P + "txStyles") if context["master"] is not None else None
                style_name = "titleStyle" if kind in {"title", "ctrTitle"} else "bodyStyle" if kind else "otherStyle"
                lists = [body.find(A + "lstStyle")]
                for other in (layout_shape, master_shape):
                    if other is not None and other.find(f"{P}txBody/{A}lstStyle") is not None:
                        lists.append(other.find(f"{P}txBody/{A}lstStyle"))
                if master_styles is not None:
                    lists.append(master_styles.find(P + style_name))
                lists.append(self.default_text)
                default_colour = font_colour or (theme.colour(_scheme("tx1")) if style_name == "otherStyle" else None)
                text_style = TextStyle(theme, lists, default_colour)
                bodies = [body] + [other.find(f"{P}txBody") for other in (layout_shape, master_shape) if other is not None]
                self.text(item, body, bodies, text_style)
        if item["t"] == "line" and not item.get("line"):
            item["line"] = theme.colour(_scheme("tx1")) or "000000"
            item["lineWidth"] = item.get("lineWidth") or 12700
        if item["t"] == "box" and not (item.get("fill") or item.get("line") or item.get("paras") or "image" in item):
            return
        self.add(context, item)

    def text(self, item, body, bodies, style):
        properties = [node.find(A + "bodyPr") for node in bodies if node is not None and node.find(A + "bodyPr") is not None]

        def body_value(attribute, default=None):
            return next((node.get(attribute) for node in properties if node.get(attribute) is not None), default)

        scale = 1.0
        autofit = body.find(f"{A}bodyPr/{A}normAutofit")
        if autofit is not None and autofit.get("fontScale"):
            scale = max(0.1, min(1.0, number(autofit.get("fontScale"), 100000) / 100000))
        item["anchor"] = body_value("anchor", "t")
        item["inset"] = [number(body_value("lIns"), 91440), number(body_value("tIns"), 45720),
                         number(body_value("rIns"), 91440), number(body_value("bIns"), 45720)]
        if body_value("vert") in {"vert", "eaVert", "vert270", "wordArtVert"}:
            item["vertical"] = 1
        paragraphs = []
        counter = 0
        for paragraph in body.findall(A + "p"):
            own = paragraph.find(A + "pPr")
            level = max(0, min(8, number(own.get("lvl")) if own is not None else 0))
            runs = []
            for node in paragraph:
                tag = node.tag.replace(A, "")
                if tag in {"r", "fld"}:
                    text = node.findtext(A + "t") or ""
                    self.text_left -= len(text.encode("utf-8"))
                    if self.text_left < 0:
                        raise ConversionLimit("slide text limit")
                    if text:
                        runs.append({"text": text, **style.run(node.find(A + "rPr"), own, level, scale)})
                elif tag == "br":
                    runs.append({"text": "\n", **style.run(node.find(A + "rPr"), own, level, scale)})
            entry = {}
            align = style.paragraph(own, level, "algn")
            if align and align != "l":
                entry["align"] = align
            margin = number(style.paragraph(own, level, "marL"))
            indent = number(style.paragraph(own, level, "indent"))
            if margin:
                entry["marL"] = margin
            if indent:
                entry["indent"] = indent
            bullet = style.bullet(own, level) if runs else None
            if bullet == "#":
                counter += 1
                bullet = f"{counter}."
            if bullet:
                entry["bullet"] = bullet
            if runs:
                entry["runs"] = runs
            else:
                end = paragraph.find(A + "endParaRPr")
                entry["size"] = style.run(end, own, level, scale)["size"]
            paragraphs.append(entry)
        while paragraphs and "runs" not in paragraphs[-1]:
            paragraphs.pop()
        if paragraphs:
            item["paras"] = paragraphs

    def pic(self, context, shape, part, transform):
        _, layout_shape, master_shape = self.inherited(context, shape)
        box = self.position(shape, P + "spPr", [layout_shape, master_shape], transform)
        blip = shape.find(f"{P}blipFill/{A}blip")
        if box is None or blip is None:
            return
        media = self.deck.picture(part, blip.get(R + "embed") or "")
        item = {"t": "img", **box}
        if media is None:
            item["missing"] = 1
        else:
            item["media"] = media
        crop = shape.find(f"{P}blipFill/{A}srcRect")
        if crop is not None:
            values = [max(-100000, min(100000, number(crop.get(side)))) for side in ("l", "t", "r", "b")]
            if any(values):
                item["crop"] = values
        self.add(context, item)

    def frame(self, context, shape, part, transform):
        theme = context["theme"]
        values = geometry(shape.find(P + "xfrm"))
        if values is None:
            return
        x, y, width, height = transform.box(*values)
        box = {"x": round(x), "y": round(y), "w": round(width), "h": round(height)}
        data = shape.find(f"{A}graphic/{A}graphicData")
        if data is None:
            return
        uri = data.get("uri", "")
        if uri == TABLE:
            table = data.find(A + "tbl")
            if table is None:
                return
            columns = [number(column.get("w")) for column in table.findall(f"{A}tblGrid/{A}gridCol")][:50]
            rows = []
            for row in table.findall(A + "tr")[:200]:
                cells = []
                for cell in row.findall(A + "tc")[:50]:
                    if cell.get("hMerge") in {"1", "true"} or cell.get("vMerge") in {"1", "true"}:
                        cells.append({"merged": 1})
                        continue
                    entry = {}
                    span = number(cell.get("gridSpan"), 1)
                    if span > 1:
                        entry["span"] = span
                    rows_span = number(cell.get("rowSpan"), 1)
                    if rows_span > 1:
                        entry["rowSpan"] = rows_span
                    colour, _ = fill(theme, cell.find(A + "tcPr"))
                    if colour:
                        entry["fill"] = colour
                    body = cell.find(A + "txBody")
                    if body is not None:
                        holder = {}
                        self.text(holder, body, [body], TextStyle(theme, [body.find(A + "lstStyle"), self.default_text],
                                                                  theme.colour(_scheme("tx1"))))
                        if "paras" in holder:
                            entry["paras"] = holder["paras"]
                    cells.append(entry)
                rows.append({"h": number(row.get("h")), "cells": cells})
            self.add(context, {"t": "table", **box, "cols": columns, "rows": rows,
                               "line": theme.colour(_scheme("tx1")) or "000000"})
        else:
            self.add(context, {"t": "object", **box, "label": "chart" if uri == CHART else "object"})


def _scheme(name):
    holder = ET.Element(A + "solidFill")
    ET.SubElement(holder, A + "schemeClr", val=name)
    return holder


def layout(path, output):
    with open(path, "rb") as source:
        with OfficeArchive(source) as archive:
            names = validate_archive(archive, package="pptx")
            deck = Deck(archive, names, output)
            presentation = deck.xml("ppt/presentation.xml")
            if presentation.tag != P + "presentation":
                raise ValueError("invalid presentation")
            links = deck.links("ppt/presentation.xml")
            order = presentation.findall(f"{P}sldIdLst/{P}sldId")
            if not order:
                raise ValueError("empty presentation")
            if len(order) > SLIDE_LIMIT:
                raise ConversionLimit("slide count limit")
            slides = Slides(deck, presentation)
            result = []
            for slide in order:
                link = links.get(slide.get(R + "id"))
                if link is None or link.get("Type") != DOC + "/slide":
                    raise ValueError("invalid slide relationship")
                result.append(slides.slide(target("ppt/presentation.xml", link.get("Target", ""))))
            document = {"width": slides.width, "height": slides.height, "slides": result, "media": deck.media_files}
            data = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            if len(data) > 2 * TEXT_LIMIT:
                raise ConversionLimit("layout size limit")
            with open(os.path.join(output, "layout.json"), "xb") as handle:
                handle.write(data)
            return len(result)


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3 or not os.path.isdir(sys.argv[2]):
            raise ValueError("usage: pptx_layout.py <deck.pptx> <output folder>")
        count = layout(sys.argv[1], sys.argv[2])
        sys.stdout.write(json.dumps({"slides": count}))
    except ConversionLimit:
        sys.stderr.write("Slide layout limit exceeded.\n")
        sys.exit(2)
    except Exception:
        sys.stderr.write("Invalid or unsupported PowerPoint file.\n")
        sys.exit(1)
